#!/usr/bin/env node
import { FileSystem } from "@davidsouther/jiffies/fs.ts";
import { NodeFileSystemAdapter } from "@davidsouther/jiffies/fs_node.ts";
import { compile } from "@nand2tetris/simulator/jack/compiler.js";
import * as fsCore from "fs";
import path, { parse, resolve } from "path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { main } from "./grading.js";
import { testRunner } from "./testrunner.js";

yargs(hideBin(process.argv))
  .usage("$0 <cmd>")
  .command(
    "grade [directory]",
    "Grade all NAND2Tetris projects in a directory tree.",
    (yargs) =>
      yargs
        .positional("directory", {
          type: "string",
          default: process.cwd(),
          describe: "Path to a folder to grade for nand2tetris projects.",
        })
        .option("java_ide", {
          type: "string",
          default: process.env.NAND2TETRIS_PATH,
          describe:
            "When set, look for the java IDE jars in this path and compare both runs.",
        }),
    async (argv) => {
      console.log("grade", argv.directory, "nand2tetris grader!");
      const exitCodePromise = main(argv.directory, argv.java_ide);
      const exitCode = await exitCodePromise;
      if (exitCode) {
        process.exit(exitCode);
      }
    },
  )
  .command(
    "run <file>",
    "Run a NAND2Tetris test script or check a program against a matching .tst script.",
    (yargs) =>
      yargs
        .positional("file", {
          type: "string",
          describe: "Path to a .tst, .asm, or .hack file.",
        })
        .option("debug", {
          type: "boolean",
          default: false,
          describe: "Port for the debugger protocol to listen on.",
        })
        .option("debug_port", {
          type: "number",
          default: 6163,
          describe: "Port for the debugger protocol to listen on.",
        })
        .option("java_ide", {
          type: "string",
          describe:
            "When set, look for the java IDE jars in this path and compare both runs.",
        }),
    async (argv) => {
      const resolvedTarget = resolve(argv.file ?? process.cwd());
      const { dir, base, name, ext } = parse(resolvedTarget);
      switch (ext) {
        case "":
        case ".tst":
        case ".asm":
        case ".hack": {
          const result = await testRunner(dir, ext ? base : name);
          if (result.error) {
            console.error(result.error);
            process.exitCode = 1;
          } else if (!result.pass) {
            console.error(`Test ${result.name} failed:\n${result.out}`);
            process.exitCode = 1;
          } else {
            console.log(`Test ${result.name} passed:\n${result.out}`);
          }
          break;
        }
        case ".hdl":
          console.log("hdl");
          break;
        default:
          console.error("unknown", ext);
          process.exitCode = 1;
          break;
      }
    },
  )
  .command(
    "compile <src> [dst]",
    "Compile .jack files inside a folder",
    (yargs) =>
      yargs
        .positional("src", {
          type: "string",
          describe: "Path to input folder with jack files",
        })
        .option("dst", {
          type: "string",
          describe: "Path to destination folder",
          default: "",
        })
        .coerce(["src", "dst"], function (arg) {
          return path.resolve(arg) + "/";
        })
        .check((argv, options) => {
          const src = argv.src;
          const dst = argv.dst;
          if (src === undefined) {
            throw Error("Please provide input folder path");
          }

          if (dst && !fsCore.lstatSync(dst).isDirectory()) {
            throw Error(src + " is not a folder");
          }
          if (!fsCore.lstatSync(src).isDirectory()) {
            throw Error(src + " is not a folder");
          }

          return true;
        })
        .showHelpOnFail(false, "Specify --help for available options"),
    async (argv) => {
      enum Colors {
        Red = "\x1b[31m",
        Green = "\x1b[32m",
        Reset = "\u001b[0m",
      }
      const JACK_EXT = ".jack";
      const src = argv.src;
      const dst = argv.dst ?? src;
      if (src === undefined) {
        throw Error("Please provde input folder path");
      }

      if (dst === undefined) {
        throw Error("Please provde input folder path");
      }
      const fs = new FileSystem(new NodeFileSystemAdapter());

      const files = await fs.readdir(src);
      const jackFiles = files.filter((file) => file.endsWith(JACK_EXT));
      if (jackFiles.length === 0) {
        throw Error("No jack files inside a folder");
      }
      const nameToContent = {} as Record<string, string>;
      for (const file of jackFiles) {
        const filepath = path.join(src, file);
        const content = await fs.readFile(filepath);
        nameToContent[file.replace(JACK_EXT, "")] = content;
      }
      let error = false;
      for (const [name, compiled] of Object.entries(compile(nameToContent))) {
        if (typeof compiled === "string") {
          const outputFilename = name + ".vm";
          const outpath = path.join(dst, outputFilename);
          await fs.writeFile(outpath, compiled);
        } else {
          if (!error) {
            console.error("Compilation failed\n");
          }
          console.error(
            Colors.Red +
              compiled.message.replace(
                /Line\s([\d]+):/g,
                name + ".jack:$1" + Colors.Reset,
              ),
          );
          error = true;
        }
      }
      if (error) {
        process.exit(1);
      } else {
        console.log(Colors.Green + "Compiled files" + Colors.Reset);
      }
    },
  )
  .help()
  .demandCommand(1)
  .parse();
