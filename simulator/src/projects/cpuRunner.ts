import { FileSystem, SEP } from "@davidsouther/jiffies/fs.ts";
import { Err, isErr, Ok } from "@davidsouther/jiffies/result.ts";
import { compare } from "../compare.js";
import { ROM } from "../cpu/memory.js";
import { CMP } from "../languages/cmp.js";
import { TST, Tst, TstCommand } from "../languages/tst.js";
import { CPUTest } from "../test/cputst.js";

/**
 * Default upper bound on executed test micro-steps in non-interactive CPU runs.
 * Accommodates `FillAutomatic.tst` (~6M steps) while bounding infinite `while` loops.
 */
export const DEFAULT_MAX_CPU_STEPS = 10_000_000;

export interface CpuAssignmentFiles {
  name: string;
  tst: string;
  cmp?: string;
  /**
   * Explicit .asm or .hack file requested by the caller (e.g. `run Mult.hack`).
   * Replaces matching `load` commands for the same program stem while leaving
   * loads of other helper programs (e.g. `load Second.asm`) untouched.
   */
  targetFile?: string;
  /** Built-in fixture map used when the compare file is not present on disk. */
  fallbackFiles?: Record<string, string>;
  /** Optional step budget override for non-interactive execution. */
  maxSteps?: number;
}

export interface CpuAssignmentRun {
  name: string;
  pass: boolean;
  out: string;
  cmp?: string;
  error?: string;
}

/**
 * Normalize relative paths across NodeFileSystemAdapter and ObjectFileSystemAdapter.
 * CPUTest resolves `dir: "./Mult.tst"` into `"./Mult.asm"`, whereas in-memory
 * adapters index root files without a leading `"./"`.
 */
export function normalizeFsPath(filePath: string): string {
  let normalized = filePath.replaceAll("\\", "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return SEP === "/" ? normalized : normalized.replaceAll("/", SEP);
}

function programStem(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const base = normalized.split("/").at(-1) ?? normalized;
  return base.replace(/\.(asm|hack)$/i, "");
}

function shouldOverrideLoad(loadedPath: string, targetFile: string): boolean {
  const normalizedLoaded = loadedPath.replaceAll("\\", "/");
  // Bare `load;` resolves to `"."` (the parent directory of `./<name>.tst`)
  if (
    normalizedLoaded === "" ||
    normalizedLoaded === "." ||
    normalizedLoaded.endsWith(".tst")
  ) {
    return true;
  }
  return programStem(normalizedLoaded) === programStem(targetFile);
}

function* iterTstCommands(tst: Tst): Generator<TstCommand> {
  for (const line of tst.lines) {
    if ("op" in line) {
      yield line;
    } else {
      for (const cmd of line.statements) {
        yield cmd;
      }
    }
  }
}

/**
 * Return the filename from the first `load <file>` operation in a parsed .tst
 * (including inside `repeat` / `while` blocks), ignoring chip-internal
 * `ROM32K load <file>` (`op: "loadRom"`) commands.
 */
export function tstLoadTarget(tst: Tst): string | undefined {
  for (const cmd of iterTstCommands(tst)) {
    if (cmd.op.op === "load") {
      return cmd.op.file;
    }
  }
  return undefined;
}

export function scriptHasLoadCommand(tst: Tst): boolean {
  for (const cmd of iterTstCommands(tst)) {
    if (cmd.op.op === "load") {
      return true;
    }
  }
  return false;
}

/**
 * Detect reachable unbounded `repeat { ... }` blocks (`count === -1` without an
 * internal `!` break instruction), regardless of whether `compare-to` is present.
 * Such scripts never terminate in non-interactive CLI `test.run()` execution.
 */
export function hasUnboundedRepeat(tst: Tst): boolean {
  for (const line of tst.lines) {
    if ("op" in line) {
      if (line.separator === "!") {
        return false;
      }
      continue;
    }
    if ("count" in line) {
      const hasBreak = line.statements.some((cmd) => cmd.separator === "!");
      if (line.count === -1 && !hasBreak) {
        return true;
      }
      if (line.count > 0 && hasBreak) {
        return false;
      }
    }
  }
  return false;
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.message;
  }
  if (
    typeof cause === "object" &&
    cause !== null &&
    "message" in cause &&
    typeof (cause as { message: unknown }).message === "string"
  ) {
    return (cause as { message: string }).message;
  }
  return String(cause);
}

function matchesCompareTable(expectedCmp: string, actualOut: string): boolean {
  const normalizedExpected = expectedCmp.replaceAll("\r\n", "\n").trim();
  const normalizedActual = actualOut.replaceAll("\r\n", "\n").trim();
  const parsedExpected = CMP.parse(normalizedExpected);
  const parsedActual = CMP.parse(normalizedActual);
  if (isErr(parsedExpected) || isErr(parsedActual)) {
    return false;
  }
  const expectedRows = Ok(parsedExpected);
  const actualRows = Ok(parsedActual);
  if (expectedRows.length !== actualRows.length) {
    return false;
  }
  for (let row = 0; row < expectedRows.length; row++) {
    if ((expectedRows[row]?.length ?? 0) !== (actualRows[row]?.length ?? 0)) {
      return false;
    }
  }
  return compare(expectedRows, actualRows).length === 0;
}

/**
 * Parse and execute a Hack CPU test (.tst loading .asm or .hack) and compare
 * its output table against the expected .cmp content (supporting `*` wildcards).
 */
export async function runCpuTest(
  fs: FileSystem,
  assignment: CpuAssignmentFiles,
): Promise<CpuAssignmentRun> {
  const maybeParsedTst = TST.parse(assignment.tst);
  if (isErr(maybeParsedTst)) {
    const message = Err(maybeParsedTst).message;
    return {
      name: assignment.name,
      pass: false,
      out: message,
      error: message,
    };
  }

  const parsedTst = Ok(maybeParsedTst);
  if (hasUnboundedRepeat(parsedTst)) {
    const message = `Test script ${assignment.name}.tst contains an unbounded repeat loop and cannot run non-interactively`;
    return {
      name: assignment.name,
      pass: false,
      out: "",
      error: message,
    };
  }

  const rom = new ROM();
  let compareFileName: string | undefined;
  let targetLoadedOnce = false;
  let targetCurrentlyInRom = false;
  let targetExecuted = false;

  const hasScriptLoad = scriptHasLoadCommand(parsedTst);
  if (!hasScriptLoad && assignment.targetFile) {
    try {
      await rom.load(fs, normalizeFsPath(assignment.targetFile));
      targetLoadedOnce = true;
      targetCurrentlyInRom = true;
    } catch (cause) {
      const message = errorMessage(cause);
      return {
        name: assignment.name,
        pass: false,
        out: message,
        error: message,
      };
    }
  }

  const maybeTest = CPUTest.from(parsedTst, {
    dir: `./${assignment.name}.tst`,
    rom,
    romPreloaded: targetLoadedOnce,
    doLoad: async (loadedPath) => {
      if (
        assignment.targetFile &&
        shouldOverrideLoad(loadedPath, assignment.targetFile)
      ) {
        await rom.load(fs, normalizeFsPath(assignment.targetFile));
        targetLoadedOnce = true;
        targetCurrentlyInRom = true;
        return;
      }
      await rom.load(fs, normalizeFsPath(loadedPath));
      targetCurrentlyInRom = false;
    },
    compareTo: (file) => {
      compareFileName = file;
    },
    requireLoad: false,
  });

  if (isErr(maybeTest)) {
    const message = Err(maybeTest).message;
    return {
      name: assignment.name,
      pass: false,
      out: message,
      error: message,
    };
  }

  const test = Ok(maybeTest).setFileSystem(fs);
  const baseTicktock = test.ticktock.bind(test);
  test.ticktock = () => {
    if (targetCurrentlyInRom) {
      targetExecuted = true;
    }
    baseTicktock();
  };
  const baseLoadRom = test.loadROM.bind(test);
  test.loadROM = async (filename: string) => {
    if (
      assignment.targetFile &&
      shouldOverrideLoad(filename, assignment.targetFile)
    ) {
      await baseLoadRom(normalizeFsPath(assignment.targetFile));
      targetLoadedOnce = true;
      targetCurrentlyInRom = true;
      return;
    }
    await baseLoadRom(normalizeFsPath(filename));
    targetCurrentlyInRom = false;
  };

  const maxSteps = assignment.maxSteps ?? DEFAULT_MAX_CPU_STEPS;
  try {
    await test.run({ maxSteps });
  } catch (cause) {
    const message = errorMessage(cause);
    return {
      name: assignment.name,
      pass: false,
      out: message,
      error: message,
    };
  }

  if (assignment.targetFile && !targetExecuted) {
    const message = targetLoadedOnce
      ? `Test script ${assignment.name}.tst overwrote or never stepped requested target ${assignment.targetFile}`
      : `Test script ${assignment.name}.tst did not load requested target ${assignment.targetFile}`;
    return {
      name: assignment.name,
      pass: false,
      out: "",
      error: message,
    };
  }

  const out = test.log();
  let cmp = assignment.cmp;
  if (cmp === undefined) {
    const cmpPath = normalizeFsPath(
      compareFileName ?? `${assignment.name}.cmp`,
    );
    cmp = await fs
      .readFile(cmpPath)
      .catch(() => assignment.fallbackFiles?.[cmpPath]);
    if (cmp === undefined) {
      const message = `Cannot find compare file ${cmpPath}`;
      return {
        name: assignment.name,
        pass: false,
        out,
        error: message,
      };
    }
  }

  const pass = matchesCompareTable(cmp, out);
  return {
    name: assignment.name,
    pass,
    out,
    cmp,
  };
}
