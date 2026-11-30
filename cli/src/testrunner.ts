import { FileSystem } from "@davidsouther/jiffies/fs.ts";
import { NodeFileSystemAdapter } from "@davidsouther/jiffies/fs_node.ts";
import { Err, isErr, Ok } from "@davidsouther/jiffies/result.ts";
import type { Assignment } from "@nand2tetris/projects/base.js";
import { Assignments, Projects } from "@nand2tetris/projects/full.js";
import { TST } from "@nand2tetris/simulator/languages/tst.js";
import {
  hasUnboundedRepeat,
  runCpuTest,
  tstLoadTarget,
} from "@nand2tetris/simulator/projects/cpuRunner.js";
import { runner } from "@nand2tetris/simulator/projects/runner.js";
import { extname, parse } from "path";

export interface CliTestResult {
  name: string;
  pass: boolean;
  out: string;
  cmp?: string;
  error?: string;
}

const PROJECT_04_TESTS = Projects["4"].TESTS as Record<
  string,
  Record<string, string>
>;

function builtInCpuFixture(name: string): Record<string, string> | undefined {
  if (PROJECT_04_TESTS[name]) {
    return PROJECT_04_TESTS[name];
  }
  for (const fixture of Object.values(PROJECT_04_TESTS)) {
    if (`${name}.tst` in fixture) {
      return fixture;
    }
  }
  return undefined;
}

function builtInAssignmentFile(fileName: string): string | undefined {
  const table = Assignments as Record<string, unknown>;
  if (typeof table[fileName] === "string") {
    return table[fileName] as string;
  }
  for (const entry of Object.values(table)) {
    if (
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as Record<string, unknown>)[fileName] === "string"
    ) {
      return (entry as Record<string, string>)[fileName];
    }
  }
  return undefined;
}

async function tryReadFile(
  fs: FileSystem,
  fileName: string,
): Promise<string | undefined> {
  try {
    return await fs.readFile(fileName);
  } catch {
    return undefined;
  }
}

function isBoundedOrUnparseable(tstSource: string): boolean {
  const parsed = TST.parse(tstSource);
  return isErr(parsed) || !hasUnboundedRepeat(Ok(parsed));
}

async function resolveTestForProgram(
  fs: FileSystem,
  programName: string,
): Promise<
  | { tstName: string; tst: string; fallbackFiles?: Record<string, string> }
  | undefined
> {
  const fallbackFiles = builtInCpuFixture(programName);
  const autoName = `${programName}Automatic`;
  let unboundedFallback:
    | { tstName: string; tst: string; fallbackFiles?: Record<string, string> }
    | undefined;

  const candidates: Array<{
    tstName: string;
    tst: string | undefined;
  }> = [
    { tstName: autoName, tst: await tryReadFile(fs, `${autoName}.tst`) },
    { tstName: programName, tst: await tryReadFile(fs, `${programName}.tst`) },
    { tstName: autoName, tst: fallbackFiles?.[`${autoName}.tst`] },
    { tstName: programName, tst: fallbackFiles?.[`${programName}.tst`] },
  ];

  for (const candidate of candidates) {
    if (candidate.tst === undefined) {
      continue;
    }
    if (isBoundedOrUnparseable(candidate.tst)) {
      return {
        tstName: candidate.tstName,
        tst: candidate.tst,
        fallbackFiles,
      };
    }
    unboundedFallback ??= {
      tstName: candidate.tstName,
      tst: candidate.tst,
      fallbackFiles,
    };
  }

  // If only an unbounded script exists (e.g. `Loop.tst`), pass it through so
  // `runCpuTest` rejects it at the shared entrypoint with a clear error.
  return unboundedFallback;
}

async function loadHdlAssignment(
  fs: FileSystem,
  file: Assignment,
  tst: string,
  hdlTarget?: string,
) {
  const hdlFileName = hdlTarget ?? `${file.name}.hdl`;
  const hdl = await fs.readFile(hdlFileName);
  const cmpFileName = `${file.name}.cmp`;
  const cmp =
    (await tryReadFile(fs, cmpFileName)) ??
    builtInAssignmentFile(cmpFileName) ??
    "";

  return { ...file, hdl, tst, cmp };
}

/**
 * Execute a NAND2Tetris .tst, .asm, or .hack target in the given directory.
 */
export async function runWithFs(
  fs: FileSystem,
  file: string,
): Promise<CliTestResult> {
  const parsedPath = parse(file);
  const ext = parsedPath.ext || ".tst";
  const name = parsedPath.name;
  const base = parsedPath.ext ? parsedPath.base : `${name}.tst`;

  if (ext === ".asm" || ext === ".hack") {
    const targetContent = await tryReadFile(fs, base);
    if (targetContent === undefined) {
      return {
        name,
        pass: false,
        out: "",
        error: `Cannot find ${base}`,
      };
    }

    const resolved = await resolveTestForProgram(fs, name);
    if (!resolved) {
      return {
        name,
        pass: false,
        out: "",
        error: `No test script (.tst) found for ${base}`,
      };
    }

    return runCpuTest(fs, {
      name: resolved.tstName,
      tst: resolved.tst,
      targetFile: base,
      fallbackFiles: resolved.fallbackFiles,
    });
  }

  const cpuFallback = builtInCpuFixture(name);
  const tst =
    (await tryReadFile(fs, `${name}.tst`)) ??
    cpuFallback?.[`${name}.tst`] ??
    builtInAssignmentFile(`${name}.tst`);

  if (tst === undefined) {
    return {
      name,
      pass: false,
      out: "",
      error: `Cannot find ${name}.tst`,
    };
  }

  const parsedTst = TST.parse(tst);
  if (isErr(parsedTst)) {
    return {
      name,
      pass: false,
      out: "",
      error: Err(parsedTst).message,
    };
  }

  const loadTarget = tstLoadTarget(Ok(parsedTst));
  const targetExt = loadTarget ? extname(loadTarget) : "";

  if (targetExt === ".asm" || targetExt === ".hack") {
    return runCpuTest(fs, {
      name,
      tst,
      fallbackFiles: cpuFallback,
    });
  }

  try {
    const assignment = await loadHdlAssignment(
      fs,
      parsedPath,
      tst,
      targetExt === ".hdl" ? loadTarget : undefined,
    );
    const tryRun = runner(fs);
    const run = await tryRun(assignment);
    return {
      name: assignment.name,
      pass: run.pass,
      out: run.out,
      cmp: assignment.cmp,
    };
  } catch (cause) {
    return {
      name,
      pass: false,
      out: "",
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/**
 * Run a nand2tetris .tst, .asm, or .hack file on the local Node filesystem.
 */
export async function testRunner(
  dir: string,
  file: string,
): Promise<CliTestResult> {
  const fs = new FileSystem(new NodeFileSystemAdapter());
  fs.cd(dir);
  return runWithFs(fs, file);
}
