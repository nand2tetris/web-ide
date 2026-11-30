import {
  FileSystem,
  ObjectFileSystemAdapter,
  reset,
} from "@davidsouther/jiffies/fs.ts";
import { Projects } from "@nand2tetris/projects/full.js";
import {
  add as ADD_HACK,
  add_cmp as COMPUTER_ADD_CMP,
  add_tst as COMPUTER_ADD_TST,
} from "@nand2tetris/projects/project_05/03_computer.js";
import { SOLS as PROJECT_01_SOLS } from "@nand2tetris/projects/testing/project_01/index.js";
import { loadAsm } from "@nand2tetris/simulator/loader.js";
import { bin } from "@nand2tetris/simulator/util/twos.js";
import { execFile } from "child_process";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { promisify } from "util";
import { describe, expect, it } from "vitest";
import { runWithFs } from "./testrunner.js";

const execFileAsync = promisify(execFile);
const CLI_ENTRY = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../dist/index.js",
);

const MULT_FIXTURE = Projects["4"].TESTS.Mult;
const FILL_FIXTURE = Projects["4"].TESTS.Fill;

const VALID_MULT_ASM = `
@R2
M=0
@R1
D=M
@END
D;JEQ
(LOOP)
@R0
D=M
@R2
M=D+M
@R1
MD=M-1
@LOOP
D;JGT
(END)
@END
0;JMP
`;

const WRONG_R2_ONE_ASM = `
@R2
M=1
(END)
@END
0;JMP
`;

async function toHack(asmSource: string): Promise<string> {
  const words = await loadAsm(asmSource);
  return words.map((word) => bin(word)).join("\n");
}

async function memoryFs(files: Record<string, string>): Promise<FileSystem> {
  const fs = new FileSystem(new ObjectFileSystemAdapter({}));
  await reset(fs, files);
  return fs;
}

async function runCli(
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [CLI_ENTRY, ...args],
      { timeout: 15000 },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const execErr = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof execErr.code === "number" ? execErr.code : 1,
      stdout: execErr.stdout ?? "",
      stderr: execErr.stderr ?? "",
    };
  }
}

describe("CLI testrunner dispatch", () => {
  it("runs a valid CPU .tst, .asm, and .hack and passes", async () => {
    const validHack = await toHack(VALID_MULT_ASM);
    const fs = await memoryFs({
      "Mult.asm": VALID_MULT_ASM,
      "Mult.hack": validHack,
      "Mult.tst": MULT_FIXTURE["Mult.tst"],
      "Mult.cmp": MULT_FIXTURE["Mult.cmp"],
    });

    const tstRun = await runWithFs(fs, "Mult.tst");
    expect(tstRun.pass).toBe(true);

    const asmRun = await runWithFs(fs, "Mult.asm");
    expect(asmRun.pass).toBe(true);

    const hackRun = await runWithFs(fs, "Mult.hack");
    expect(hackRun.pass).toBe(true);
  });

  it("skips interactive Fill.tst in favor of built-in FillAutomatic.tst", async () => {
    const noopFillAsm = "@0\n0;JMP\n";
    const fs = await memoryFs({
      "Fill.asm": noopFillAsm,
      "Fill.tst": FILL_FIXTURE["Fill.tst"],
    });

    const result = await runWithFs(fs, "Fill.asm");
    expect(result.name).toBe("FillAutomatic");
    expect(result.pass).toBe(false);
    expect(result.error).toBeUndefined();
  });

  it("keeps HDL tests (including ComputerAdd.tst with ROM32K load Add.hack) on the HDL path", async () => {
    const andFs = await memoryFs({
      "And.hdl": PROJECT_01_SOLS.And["And.hdl"],
    });
    const andRun = await runWithFs(andFs, "And.tst");
    expect(andRun.pass).toBe(true);

    const builtinComputerHdl = `CHIP Computer {
      IN reset;
      PARTS:
      ROM32K(address=pc, out=instruction);
      CPU(inM=outM0, instruction=instruction, reset=reset, outM=cpuOutM, writeM=writeM, addressM=addressM, pc=pc);
      Memory(in=cpuOutM, load=writeM, address=addressM, out=outM0);
    }`;
    const computerFs = await memoryFs({
      "Computer.hdl": builtinComputerHdl,
      "ComputerAdd.tst": COMPUTER_ADD_TST,
      "ComputerAdd.cmp": COMPUTER_ADD_CMP,
    });
    await computerFs.writeFile("/Add.hack", ADD_HACK);
    const computerRun = await runWithFs(computerFs, "ComputerAdd.tst");
    expect(computerRun.pass).toBe(true);
  });

  it("reports a clear error when no .tst script exists for a custom .asm file", async () => {
    const fs = await memoryFs({
      "Custom.asm": "@2\nD=A\n",
    });

    const result = await runWithFs(fs, "Custom.asm");
    expect(result.pass).toBe(false);
    expect(result.error).toMatch(
      /No test script \(\.tst\) found for Custom\.asm/,
    );
  });

  it("exits 0 on passing .asm and exits 1 when a broken .hack sits beside a valid .asm", async () => {
    const dir = await mkdtemp(join(tmpdir(), "n2t-cli-535-"));
    try {
      const brokenHack = await toHack(WRONG_R2_ONE_ASM);
      await writeFile(join(dir, "Mult.asm"), VALID_MULT_ASM, "utf8");
      await writeFile(join(dir, "Mult.hack"), brokenHack, "utf8");
      await writeFile(join(dir, "Mult.tst"), MULT_FIXTURE["Mult.tst"], "utf8");
      await writeFile(join(dir, "Mult.cmp"), MULT_FIXTURE["Mult.cmp"], "utf8");

      const passRun = await runCli(["run", join(dir, "Mult.asm")]);
      expect(passRun.code).toBe(0);
      expect(passRun.stdout).toContain("passed");

      const failRun = await runCli(["run", join(dir, "Mult.hack")]);
      expect(failRun.code).toBe(1);
      expect(failRun.stderr).toContain("|       6  |       7  |       1  |");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("validates multi-load, unloaded/overwritten explicit targets, block-nested loads, and `*` wildcards in CLI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "n2t-cli-loads-"));
    try {
      // 1. Multi-load script: `run First.asm` still loads `Second.asm` after stepping `First.asm`
      await writeFile(join(dir, "First.asm"), "@1\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(join(dir, "Second.asm"), "@2\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(
        join(dir, "First.tst"),
        "load First.asm,\ncompare-to First.cmp,\noutput-list RAM[0]%D1.4.1;\nrepeat 4 { ticktock; }\noutput;\nload Second.asm,\nset PC 0,\nrepeat 4 { ticktock; }\noutput;\n",
        "utf8",
      );
      await writeFile(
        join(dir, "First.cmp"),
        "|RAM[0]|\n|    1 |\n|    1 |\n",
        "utf8",
      );

      const [tstMulti, asmMulti] = await Promise.all([
        runCli(["run", join(dir, "First.tst")]),
        runCli(["run", join(dir, "First.asm")]),
      ]);
      expect(tstMulti.code).toBe(1);
      expect(asmMulti.code).toBe(1);
      expect(asmMulti.stderr).toContain("|    2 |");

      // 2. Explicit target never loaded (`Alias.tst` only loads `First.asm`): must exit 1
      await writeFile(join(dir, "Alias.asm"), "@2\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(
        join(dir, "Alias.tst"),
        "load First.asm,\ncompare-to Alias.cmp,\noutput-list RAM[0]%D1.4.1;\nrepeat 4 { ticktock; }\noutput;\n",
        "utf8",
      );
      await writeFile(join(dir, "Alias.cmp"), "|RAM[0]|\n|    1 |\n", "utf8");

      // 3. Explicit target loaded then immediately overwritten before any `ticktock`: must exit 1
      await writeFile(
        join(dir, "Overwrite.asm"),
        "@0\nD=A\n@R0\nM=D\n",
        "utf8",
      );
      await writeFile(join(dir, "Helper.asm"), "@1\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(
        join(dir, "Overwrite.tst"),
        "load Overwrite.asm,\nload Helper.asm,\ncompare-to Overwrite.cmp,\noutput-list RAM[0]%D1.4.1;\nrepeat 4 { ticktock; }\noutput;\n",
        "utf8",
      );
      await writeFile(
        join(dir, "Overwrite.cmp"),
        "|RAM[0]|\n|    1 |\n",
        "utf8",
      );

      // 4. Block-nested `repeat 1 { load Nested.asm; ... }`: both `.tst` and `.asm` pass
      await writeFile(join(dir, "Nested.asm"), "@7\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(
        join(dir, "Nested.tst"),
        "compare-to Nested.cmp,\noutput-list RAM[0]%D1.4.1;\nrepeat 1 {\n  load Nested.asm;\n  ticktock;\n  ticktock;\n  ticktock;\n  ticktock;\n  output;\n}\n",
        "utf8",
      );
      await writeFile(join(dir, "Nested.cmp"), "|RAM[0]|\n|    7 |\n", "utf8");

      // 5. Wildcard `*` cell in .cmp: `**` matches actual value `1` and exits 0
      await writeFile(join(dir, "Wild.asm"), "@1\nD=A\n@R0\nM=D\n", "utf8");
      await writeFile(
        join(dir, "Wild.tst"),
        "load Wild.asm,\ncompare-to Wild.cmp,\noutput-list RAM[0]%D1.4.1;\nrepeat 4 { ticktock; }\noutput;\n",
        "utf8",
      );
      await writeFile(join(dir, "Wild.cmp"), "|RAM[0]|\n|  **  |\n", "utf8");

      // 6. All-zero (`@0`) .asm and .hack with a load-less .tst: sets A=5 -> `@0` resets A=0 -> exits 0
      await writeFile(join(dir, "AllZero.asm"), "@0\n", "utf8");
      await writeFile(join(dir, "AllZero.hack"), "0000000000000000\n", "utf8");
      await writeFile(
        join(dir, "AllZero.tst"),
        "compare-to AllZero.cmp,\noutput-list A%D1.4.1;\nset A 5,\nticktock,\noutput;\n",
        "utf8",
      );
      await writeFile(join(dir, "AllZero.cmp"), "|  A   |\n|    0 |\n", "utf8");

      const [
        aliasRun,
        overwriteRun,
        nestedTstRun,
        nestedAsmRun,
        wildRun,
        zeroAsmRun,
        zeroHackRun,
      ] = await Promise.all([
        runCli(["run", join(dir, "Alias.asm")]),
        runCli(["run", join(dir, "Overwrite.asm")]),
        runCli(["run", join(dir, "Nested.tst")]),
        runCli(["run", join(dir, "Nested.asm")]),
        runCli(["run", join(dir, "Wild.asm")]),
        runCli(["run", join(dir, "AllZero.asm")]),
        runCli(["run", join(dir, "AllZero.hack")]),
      ]);

      expect(aliasRun.code).toBe(1);
      expect(aliasRun.stderr).toMatch(
        /did not load requested target Alias\.asm/,
      );
      expect(overwriteRun.code).toBe(1);
      expect(overwriteRun.stderr).toMatch(
        /overwrote or never stepped requested target Overwrite\.asm/,
      );
      expect(nestedTstRun.code).toBe(0);
      expect(nestedAsmRun.code).toBe(0);
      expect(wildRun.code).toBe(0);
      expect(zeroAsmRun.code).toBe(0);
      expect(zeroHackRun.code).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("terminates bounded `while` and rejects unbounded `repeat` plus both `;` and `,` infinite `while` loops in CLI", async () => {
    const dir = await mkdtemp(join(tmpdir(), "n2t-cli-loops-"));
    try {
      await writeFile(join(dir, "Loop.asm"), "@0\n0;JMP\n", "utf8");
      await writeFile(
        join(dir, "Loop.tst"),
        "load Loop.asm,\ncompare-to Loop.cmp,\nrepeat {\n  ticktock;\n}\n",
        "utf8",
      );
      await writeFile(join(dir, "Loop.cmp"), "|RAM[0]|\n", "utf8");

      await writeFile(
        join(dir, "Count.asm"),
        "@R0\nMD=M+1\n@0\n0;JMP\n",
        "utf8",
      );
      await writeFile(
        join(dir, "Count.tst"),
        "load Count.asm,\ncompare-to Count.cmp,\noutput-list RAM[0]%D1.4.1;\nwhile D < 3 {\n  ticktock;\n}\noutput;\n",
        "utf8",
      );
      await writeFile(join(dir, "Count.cmp"), "|RAM[0]|\n|    3 |\n", "utf8");

      await writeFile(join(dir, "WhileSemi.asm"), "@0\n0;JMP\n", "utf8");
      await writeFile(
        join(dir, "WhileSemi.tst"),
        "load WhileSemi.asm,\ncompare-to WhileSemi.cmp,\nwhile 1 = 1 {\n  ticktock;\n}\n",
        "utf8",
      );
      await writeFile(join(dir, "WhileSemi.cmp"), "|RAM[0]|\n", "utf8");

      await writeFile(join(dir, "WhileComma.asm"), "@0\n0;JMP\n", "utf8");
      await writeFile(
        join(dir, "WhileComma.tst"),
        "load WhileComma.asm,\ncompare-to WhileComma.cmp,\nwhile 1 = 1 {\n  ticktock,\n}\n",
        "utf8",
      );
      await writeFile(join(dir, "WhileComma.cmp"), "|RAM[0]|\n", "utf8");

      const [
        loopTstRun,
        loopAsmRun,
        countRun,
        semiTstRun,
        commaTstRun,
        commaAsmRun,
      ] = await Promise.all([
        runCli(["run", join(dir, "Loop.tst")]),
        runCli(["run", join(dir, "Loop.asm")]),
        runCli(["run", join(dir, "Count.asm")]),
        runCli(["run", join(dir, "WhileSemi.tst")]),
        runCli(["run", join(dir, "WhileComma.tst")]),
        runCli(["run", join(dir, "WhileComma.asm")]),
      ]);

      expect(loopTstRun.code).toBe(1);
      expect(loopTstRun.stderr).toMatch(/unbounded repeat/i);
      expect(loopAsmRun.code).toBe(1);
      expect(loopAsmRun.stderr).toMatch(/unbounded repeat/i);
      expect(countRun.code).toBe(0);
      expect(semiTstRun.code).toBe(1);
      expect(semiTstRun.stderr).toMatch(/maximum step limit/i);
      expect(commaTstRun.code).toBe(1);
      expect(commaTstRun.stderr).toMatch(/maximum step limit/i);
      expect(commaAsmRun.code).toBe(1);
      expect(commaAsmRun.stderr).toMatch(/maximum step limit/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
