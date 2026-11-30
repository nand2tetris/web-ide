import {
  FileSystem,
  ObjectFileSystemAdapter,
  reset,
  SEP,
} from "@davidsouther/jiffies/fs.ts";
import { unwrap } from "@davidsouther/jiffies/result.ts";
import { Projects } from "@nand2tetris/projects/full.js";
import { add_tst as COMPUTER_ADD_TST } from "@nand2tetris/projects/project_05/03_computer.js";
import { describe, expect, it } from "vitest";
import { TST } from "../languages/tst.js";
import { loadAsm } from "../loader.js";
import { CPUTest } from "../test/cputst.js";
import { bin } from "../util/twos.js";
import {
  hasUnboundedRepeat,
  normalizeFsPath,
  runCpuTest,
  tstLoadTarget,
} from "./cpuRunner.js";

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

describe("cpuRunner helpers", () => {
  it("distinguishes CPU load (top-level and block-nested) from chip-level ROM32K load", () => {
    expect(tstLoadTarget(unwrap(TST.parse(MULT_FIXTURE["Mult.tst"])))).toBe(
      "Mult.asm",
    );
    expect(
      tstLoadTarget(
        unwrap(TST.parse("repeat 1 {\n  load Nested.asm;\n  ticktock;\n}")),
      ),
    ).toBe("Nested.asm");
    expect(tstLoadTarget(unwrap(TST.parse(COMPUTER_ADD_TST)))).toBe(
      "Computer.hdl",
    );
  });

  it("identifies unbounded repeat scripts even when compare-to is present", () => {
    expect(
      hasUnboundedRepeat(unwrap(TST.parse(FILL_FIXTURE["Fill.tst"]))),
    ).toBe(true);
    expect(
      hasUnboundedRepeat(
        unwrap(
          TST.parse(
            "load Loop.asm,\ncompare-to Loop.cmp,\nrepeat {\n  ticktock;\n}",
          ),
        ),
      ),
    ).toBe(true);
    expect(
      hasUnboundedRepeat(unwrap(TST.parse(FILL_FIXTURE["FillAutomatic.tst"]))),
    ).toBe(false);
  });

  it("normalizes relative ./ and path separators", () => {
    expect(normalizeFsPath("./Mult.asm")).toBe("Mult.asm");
    expect(normalizeFsPath(".\\sub\\Mult.hack")).toBe(`sub${SEP}Mult.hack`);
  });
});

describe("runCpuTest", () => {
  it("passes Mult.tst with a valid Mult.asm", async () => {
    const fs = await memoryFs({
      "Mult.asm": VALID_MULT_ASM,
      "Mult.tst": MULT_FIXTURE["Mult.tst"],
      "Mult.cmp": MULT_FIXTURE["Mult.cmp"],
    });

    const result = await runCpuTest(fs, {
      name: "Mult",
      tst: MULT_FIXTURE["Mult.tst"],
    });

    expect(result.pass).toBe(true);
    expect(result.out).toContain("|       6  |       7  |      42  |");
  });

  it("passes Mult.tst when targeting a valid Mult.hack", async () => {
    const validHack = await toHack(VALID_MULT_ASM);
    const fs = await memoryFs({
      "Mult.hack": validHack,
    });

    const result = await runCpuTest(fs, {
      name: "Mult",
      tst: MULT_FIXTURE["Mult.tst"],
      targetFile: "Mult.hack",
      fallbackFiles: MULT_FIXTURE,
    });

    expect(result.pass).toBe(true);
    expect(result.out).toContain("|       6  |       7  |      42  |");
  });

  it("forces targetFile instead of letting `load Mult.asm` read a sibling Mult.asm", async () => {
    const brokenHack = await toHack(WRONG_R2_ONE_ASM);
    const fs = await memoryFs({
      "Mult.asm": VALID_MULT_ASM,
      "Mult.hack": brokenHack,
      "Mult.tst": MULT_FIXTURE["Mult.tst"],
      "Mult.cmp": MULT_FIXTURE["Mult.cmp"],
    });

    const result = await runCpuTest(fs, {
      name: "Mult",
      tst: MULT_FIXTURE["Mult.tst"],
      targetFile: "Mult.hack",
    });

    expect(result.pass).toBe(false);
    expect(result.out).toContain("|       6  |       7  |       1  |");
    expect(result.out).not.toContain("|       6  |       7  |      42  |");
  });

  it("only overrides loads matching targetFile stem and preserves subsequent program loads", async () => {
    const multiLoadTst = `
load First.asm,
compare-to First.cmp,
output-list RAM[0]%D1.4.1;
repeat 4 { ticktock; }
output;
load Second.asm,
set PC 0,
repeat 4 { ticktock; }
output;
`;
    const fs = await memoryFs({
      "First.asm": "@1\nD=A\n@R0\nM=D\n",
      "Second.asm": "@2\nD=A\n@R0\nM=D\n",
      "First.tst": multiLoadTst,
      "First.cmp": "|RAM[0]|\n|    1 |\n|    1 |\n",
    });

    const viaTst = await runCpuTest(fs, { name: "First", tst: multiLoadTst });
    const viaTarget = await runCpuTest(fs, {
      name: "First",
      tst: multiLoadTst,
      targetFile: "First.asm",
    });

    expect(viaTst.pass).toBe(false);
    expect(viaTarget.pass).toBe(false);
    expect(viaTarget.out).toBe(viaTst.out);
    expect(viaTarget.out).toContain("|    2 |");
  });

  it("fails when targetFile is never loaded or is immediately overwritten before any ticktock", async () => {
    const aliasTst = `
load First.asm,
compare-to Alias.cmp,
output-list RAM[0]%D1.4.1;
repeat 4 { ticktock; }
output;
`;
    const aliasFs = await memoryFs({
      "Alias.asm": "@2\nD=A\n@R0\nM=D\n",
      "First.asm": "@1\nD=A\n@R0\nM=D\n",
      "Alias.tst": aliasTst,
      "Alias.cmp": "|RAM[0]|\n|    1 |\n",
    });

    const aliasResult = await runCpuTest(aliasFs, {
      name: "Alias",
      tst: aliasTst,
      targetFile: "Alias.asm",
    });
    expect(aliasResult.pass).toBe(false);
    expect(aliasResult.error).toMatch(
      /did not load requested target Alias\.asm/,
    );

    const overwriteTst = `
load Overwrite.asm,
load Helper.asm,
compare-to Overwrite.cmp,
output-list RAM[0]%D1.4.1;
repeat 4 { ticktock; }
output;
`;
    const overwriteFs = await memoryFs({
      "Overwrite.asm": "@0\nD=A\n@R0\nM=D\n",
      "Helper.asm": "@1\nD=A\n@R0\nM=D\n",
      "Overwrite.tst": overwriteTst,
      "Overwrite.cmp": "|RAM[0]|\n|    1 |\n",
    });

    const overwriteResult = await runCpuTest(overwriteFs, {
      name: "Overwrite",
      tst: overwriteTst,
      targetFile: "Overwrite.asm",
    });
    expect(overwriteResult.pass).toBe(false);
    expect(overwriteResult.error).toMatch(
      /overwrote or never stepped requested target Overwrite\.asm/,
    );
  });

  it("supports block-nested `load` commands for both direct .tst and explicit .asm targets", async () => {
    const nestedTst = `
compare-to Nested.cmp,
output-list RAM[0]%D1.4.1;
repeat 1 {
  load Nested.asm;
  ticktock;
  ticktock;
  ticktock;
  ticktock;
  output;
}
`;
    const fs = await memoryFs({
      "Nested.asm": "@7\nD=A\n@R0\nM=D\n",
      "Nested.tst": nestedTst,
      "Nested.cmp": "|RAM[0]|\n|    7 |\n",
    });

    const viaTst = await runCpuTest(fs, { name: "Nested", tst: nestedTst });
    const viaAsm = await runCpuTest(fs, {
      name: "Nested",
      tst: nestedTst,
      targetFile: "Nested.asm",
    });
    expect(viaTst.pass).toBe(true);
    expect(viaAsm.pass).toBe(true);
  });

  it("rejects unbounded repeat scripts immediately even with compare-to", async () => {
    const loopTst = `
load Loop.asm,
compare-to Loop.cmp,
repeat {
  ticktock;
}
`;
    const fs = await memoryFs({
      "Loop.asm": "@0\n0;JMP\n",
      "Loop.tst": loopTst,
      "Loop.cmp": "|RAM[0]|\n",
    });

    const result = await runCpuTest(fs, { name: "Loop", tst: loopTst });
    expect(result.pass).toBe(false);
    expect(result.error).toMatch(/unbounded repeat/i);
  });

  it("passes terminating `while` loops and aborts non-terminating `while` loops via maxSteps", async () => {
    const boundedWhileTst = `
load Count.asm,
compare-to Count.cmp,
output-list RAM[0]%D1.4.1;
while D < 3 {
  ticktock;
}
output;
`;
    const countFs = await memoryFs({
      "Count.asm": "@R0\nMD=M+1\n@0\n0;JMP\n",
      "Count.tst": boundedWhileTst,
      "Count.cmp": "|RAM[0]|\n|    3 |\n",
    });

    const okResult = await runCpuTest(countFs, {
      name: "Count",
      tst: boundedWhileTst,
    });
    expect(okResult.pass).toBe(true);

    const infiniteWhileTst = `
load Spin.asm,
compare-to Spin.cmp,
while 1 = 1 {
  ticktock,
}
`;
    const spinFs = await memoryFs({
      "Spin.asm": "@0\n0;JMP\n",
      "Spin.tst": infiniteWhileTst,
      "Spin.cmp": "|RAM[0]|\n",
    });

    const spinResult = await runCpuTest(spinFs, {
      name: "Spin",
      tst: infiniteWhileTst,
      maxSteps: 1000,
    });
    expect(spinResult.pass).toBe(false);
    expect(spinResult.error).toMatch(/maximum step limit/i);
  });

  it("supports `*` wildcard cells in .cmp tables", async () => {
    const wildcardTst = `
load Wild.asm,
compare-to Wild.cmp,
output-list RAM[0]%D1.4.1 RAM[1]%D1.4.1;
repeat 4 { ticktock; }
output;
`;
    const fs = await memoryFs({
      "Wild.asm": "@1\nD=A\n@R0\nM=D\n",
      "Wild.tst": wildcardTst,
      "Wild.cmp": "|RAM[0]|RAM[1]|\n|  **  |    0 |\n",
    });

    const result = await runCpuTest(fs, { name: "Wild", tst: wildcardTst });
    expect(result.pass).toBe(true);
  });

  it("executes valid all-zero (`@0`) .asm and .hack programs when the script has no `load`", async () => {
    const noLoadZeroTst = `
compare-to AllZero.cmp,
output-list A%D1.4.1;
set A 5,
ticktock,
output;
`;
    const cmp = "|  A   |\n|    0 |\n";
    const fs = await memoryFs({
      "AllZero.asm": "@0\n",
      "AllZero.hack": "0000000000000000\n",
      "AllZero.tst": noLoadZeroTst,
      "AllZero.cmp": cmp,
    });

    const asmRun = await runCpuTest(fs, {
      name: "AllZero",
      tst: noLoadZeroTst,
      targetFile: "AllZero.asm",
    });
    const hackRun = await runCpuTest(fs, {
      name: "AllZero",
      tst: noLoadZeroTst,
      targetFile: "AllZero.hack",
    });

    expect(asmRun.pass).toBe(true);
    expect(hackRun.pass).toBe(true);
  });

  it("still rejects stepping an empty ROM after the UI sets a file title", async () => {
    const tst = unwrap(TST.parse("ticktock;"));
    const test = unwrap(CPUTest.from(tst, { requireLoad: false }));
    test.fileLoaded = true;

    await expect(test.step()).rejects.toThrow("without first loading");
  });
});
