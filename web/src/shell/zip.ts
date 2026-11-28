import type { FileSystem } from "@davidsouther/jiffies/fs.ts";
import type JSZip from "jszip";

export async function zip(
  files: {
    name: string;
    content: Promise<string>;
  }[],
): Promise<string> {
  const zip = await newZip();
  for (const file of files) {
    zip.file(file.name, await file.content);
  }
  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  return url;
}

export async function buildZip(
  archive: JSZip,
  fs: FileSystem,
  cwd: string,
): Promise<void> {
  const prefix = cwd === "/" ? "" : cwd.replace(/\/+$/, "");
  for (const entry of await fs.scandir(cwd)) {
    const entryPath = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      const folder = archive.folder(entry.name);
      if (folder) {
        await buildZip(folder, fs, entryPath);
      }
    } else {
      archive.file(entry.name, await fs.readFile(entryPath));
    }
  }
}

export async function zipFolder(fs: FileSystem, cwd: string): Promise<string> {
  const archive = await newZip();
  await buildZip(archive, fs, cwd);
  const blob = await archive.generateAsync({ type: "blob" });
  return URL.createObjectURL(blob);
}

export async function newZip(): Promise<JSZip> {
  const { default: JSZip } = await import("jszip");

  const zip = new JSZip();
  return zip;
}
