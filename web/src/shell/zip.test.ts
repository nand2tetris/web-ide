import type { FileSystem, Stats } from "@davidsouther/jiffies/fs.ts";
import { describe, expect, it } from "vitest";
import { buildZip, newZip } from "./zip";

interface Tree {
  [name: string]: string | Tree;
}

/**
 * POSIX-path in-memory FileSystem matching browser runtime behavior
 * (avoids jiffies' win32 backslash separator mismatch under Windows Node).
 */
function makePosixFs(tree: Tree): FileSystem {
  const resolve = (path: string): string | Tree => {
    if (path.includes("//")) {
      throw new Error(`Invalid double slash in path: ${path}`);
    }
    const parts = path.split("/").filter(Boolean);
    let node: string | Tree = tree;
    for (const part of parts) {
      if (typeof node === "string" || !(part in node)) {
        throw new Error(`Path not found: ${path}`);
      }
      node = node[part];
    }
    return node;
  };

  return {
    async scandir(path: string): Promise<Stats[]> {
      const node = resolve(path);
      if (typeof node === "string") {
        throw new Error(`Not a directory: ${path}`);
      }
      return Object.entries(node).map(([name, value]) => ({
        name,
        isDirectory: () => typeof value !== "string",
        isFile: () => typeof value === "string",
      }));
    },
    async readFile(path: string): Promise<string> {
      const node = resolve(path);
      if (typeof node !== "string") {
        throw new Error(`Is a directory: ${path}`);
      }
      return node;
    },
  } as unknown as FileSystem;
}

describe("buildZip", () => {
  it("zips /projects with project folders directly at the zip root", async () => {
    const fs = makePosixFs({
      locale: "en",
      samples: {
        "TickTock.tst": "tick;",
      },
      projects: {
        "01": {
          "Not.hdl": "// user edited Not",
          "Not.tst": "load Not.hdl;",
        },
        "02": {
          "ALU.hdl": "// user edited ALU",
        },
        "04": {
          Mult: {
            "Mult.asm": "@R0\nD=M",
            "Mult.tst": "load Mult.asm;",
          },
        },
      },
    });

    const archive = await newZip();
    await buildZip(archive, fs, "/projects");

    const fileEntries = Object.keys(archive.files)
      .filter((name) => !archive.files[name].dir)
      .sort();

    expect(fileEntries).toEqual([
      "01/Not.hdl",
      "01/Not.tst",
      "02/ALU.hdl",
      "04/Mult/Mult.asm",
      "04/Mult/Mult.tst",
    ]);

    expect(await archive.file("01/Not.hdl")?.async("string")).toBe(
      "// user edited Not",
    );
    expect(await archive.file("04/Mult/Mult.asm")?.async("string")).toBe(
      "@R0\nD=M",
    );
    expect(archive.file("locale")).toBeNull();
    expect(archive.file("projects/01/Not.hdl")).toBeNull();
  });

  it("zips the root directory cleanly when using local storage", async () => {
    const fs = makePosixFs({
      "01": {
        "Not.hdl": "// local Not",
      },
      "02": {
        "HalfAdder.hdl": "// local HalfAdder",
      },
    });

    const archive = await newZip();
    await buildZip(archive, fs, "/");

    const fileEntries = Object.keys(archive.files)
      .filter((name) => !archive.files[name].dir)
      .sort();

    expect(fileEntries).toEqual(["01/Not.hdl", "02/HalfAdder.hdl"]);
    expect(await archive.file("01/Not.hdl")?.async("string")).toBe(
      "// local Not",
    );
  });
});
