// @vitest-environment jsdom
/**
 * An Inventor assembly is only as complete as the folder it is given. If this regresses, parts in subfolders are not
 * found, or a dropped folder opens nothing.
 */
import { describe, expect, it } from "vitest";
import { droppedFiles, folderBeside, folderOfFiles, folderOfHandle, type FolderHandle } from "./partFolder";

const file = (name: string, text = name) => new File([text], name);
const dir = (name: string, items: unknown[]) => ({
  kind: "directory",
  name,
  async *values() {
    yield* items as { kind: string; name: string }[];
  },
});
const handle = (name: string) => ({ kind: "file", name, getFile: async () => file(name) });

describe("part folders", () => {
  it("lists parts and assemblies of every subfolder, and reads the one asked for", async () => {
    const root = dir("job", [handle("Top.iam"), handle("notes.txt"), dir("sub", [handle("Pin.IPT")])]);
    const folder = await folderOfHandle(root as unknown as FolderHandle);
    expect(folder.files).toEqual(["Top.iam", "sub/Pin.IPT"]);
    expect(new TextDecoder().decode(await folder.read("sub/Pin.IPT"))).toBe("Pin.IPT");
  });

  it("fails on a file it does not have, rather than reading another", async () => {
    await expect(folderOfFiles([{ path: "a.ipt", file: () => file("a.ipt") }]).read("b.ipt")).rejects.toThrow();
  });

  it("opens dropped folders, in the batches browsers hand over", async () => {
    const entry = (name: string) => ({ isFile: true, isDirectory: false, name, file: (ok: (f: File) => void) => ok(file(name)) });
    const batches = [[entry("Top.iam"), entry("readme.pdf")], [entry("Pin.ipt")], []];
    const folder = { isFile: false, isDirectory: true, name: "job", createReader: () => ({ readEntries: (ok: (e: unknown[]) => void) => ok(batches.shift()!) }) };
    const data = { files: [], items: [{ webkitGetAsEntry: () => folder }, { webkitGetAsEntry: () => entry("extra.dxf") }] } as unknown as DataTransfer;
    expect((await droppedFiles(data)).map((f) => f.path).sort()).toEqual(["extra.dxf", "job/Pin.ipt", "job/Top.iam"]);
  });

  it("has no folder beside a file on the web", async () => {
    expect(await folderBeside("C:/job/Top.iam")).toBeNull();
  });
});
