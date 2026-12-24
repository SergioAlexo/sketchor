/**
 * Why this matters (B-06): the folder of parts sits on a network share or a USB stick and is remembered for months.
 * When it is gone, or the browser wants permission again, the panel has to say so and keep working; an exception
 * here would take the whole block library down.
 */
import { describe, expect, it, vi } from "vitest";
import { folderFromPath, listBlockFolder, loadRemembered, readBlockFile, readRemembered, remember, toggleFavourite, type DirHandle, type FileHandle } from "./blockFolder";

const fileHandle = (name: string, text = "", state: PermissionState = "granted"): FileHandle & { kind: string } => ({
  kind: "file",
  name,
  getFile: async () => new File([text], name),
  queryPermission: async () => state,
  requestPermission: async () => "granted",
});
const dir = (items: { kind: string; name: string }[], state: PermissionState = "granted", answer: PermissionState = "granted"): DirHandle => ({
  name: "parts",
  values: async function* () {
    yield* items;
  },
  queryPermission: async () => state,
  requestPermission: async () => answer,
});

describe("block folder", () => {
  it("lists only the files a block can come from, in natural order, from a handle or a path", async () => {
    const names = ["M10.dxf", "M8.dxf", "logo.svg", "Door.SKETCHOR"];
    const byHandle = await listBlockFolder({ name: "parts", handle: dir([...names.map((n) => fileHandle(n)), { kind: "directory", name: "old.dxf" }]) });
    expect(byHandle.ok && byHandle.value.map((f) => f.name)).toEqual(["Door.SKETCHOR", "M8.dxf", "M10.dxf"]);
    const invoke = vi.fn(async () => names.map((name) => ({ name, path: `C:\\parts\\${name}`, mtime: null, size: 12 })));
    const byPath = await listBlockFolder({ name: "parts", path: "C:\\parts" }, false, invoke);
    expect(invoke).toHaveBeenCalledWith("list_block_files_in_dir", { dir: "C:\\parts" });
    expect(byPath.ok && byPath.value[1]).toEqual({ name: "M8.dxf", path: "C:\\parts\\M8.dxf", size: 12 });
  });

  it("asks for permission only from a click", async () => {
    const h = dir([fileHandle("a.dxf")], "prompt");
    const request = vi.spyOn(h as Required<DirHandle>, "requestPermission");
    expect(await listBlockFolder({ name: "parts", handle: h })).toMatchObject({ ok: false, reason: "ask" });
    expect(request).not.toHaveBeenCalled();
    expect(await listBlockFolder({ name: "parts", handle: h }, true)).toMatchObject({ ok: true });
    expect(await listBlockFolder({ name: "parts", handle: dir([], "prompt", "denied") }, true)).toMatchObject({ ok: false, reason: "gone" });
  });

  it("a folder or file that is gone is reported, never thrown", async () => {
    const missing = async () => Promise.reject(new Error("os error 3"));
    const broken: DirHandle = { name: "parts", values: () => { throw new DOMException("x", "NotFoundError"); } };
    for (const r of [
      await listBlockFolder({ name: "parts", path: "Z:\\parts" }, true, missing),
      await listBlockFolder({ name: "parts", path: "Z:\\parts" }, true, undefined),
      await listBlockFolder({ name: "parts", handle: broken }, true),
      await listBlockFolder({ name: "parts" }),
      await readBlockFile({ name: "a.dxf", path: "Z:\\a.dxf" }, {}, missing),
      await readBlockFile({ name: "a.dxf", handle: { name: "a.dxf", getFile: async () => Promise.reject(new Error("gone")) } }),
    ]) expect(r).toMatchObject({ ok: false, reason: "gone" });
  });

  it("reads text, and leaves a big file until it is asked for", async () => {
    const f = { name: "a.sketchor", handle: fileHandle("a.sketchor", "{ü}") };
    expect(await readBlockFile(f)).toEqual({ ok: true, value: "{ü}" });
    expect(await readBlockFile(f, { maxBytes: 2 })).toMatchObject({ ok: false, reason: "ask" });
    const bytes = async () => new TextEncoder().encode("0\nEOF").buffer;
    expect(await readBlockFile({ name: "a.dxf", path: "a.dxf", size: 5 }, { maxBytes: 10 }, bytes)).toEqual({ ok: true, value: "0\nEOF" });
  });

  it("favourites toggle by path or by the same file handle, and stale entries are dropped on load", async () => {
    const a = { name: "a.dxf", path: "C:\\a.dxf", size: 1 };
    const one = await toggleFavourite([], a);
    expect(one).toEqual([{ name: "a.dxf", path: "C:\\a.dxf" }]);
    expect(await toggleFavourite(one, a)).toEqual([]);
    expect(await toggleFavourite(one, { ...a, path: "D:\\a.dxf" })).toHaveLength(2);
    const h = { ...fileHandle("a.dxf"), isSameEntry: async () => true };
    expect(await toggleFavourite([{ name: "a.dxf", handle: h }], { name: "a.dxf", handle: fileHandle("a.dxf") })).toEqual([]);
    expect(readRemembered({ name: 3 }, [one[0], null, { name: "x" }, "y"])).toEqual({ folder: null, favourites: one });
  });

  it("typed paths lose Explorer's quotes; without storage nothing is remembered and nothing breaks", async () => {
    expect(folderFromPath(' "C:\\Shop parts\\M8\\" ')).toEqual({ name: "M8", path: "C:\\Shop parts\\M8\\" });
    expect(folderFromPath('""')).toBeNull();
    expect(await loadRemembered()).toEqual({ folder: null, favourites: [] });
    expect(await remember("favourites", [])).toBe(false);
  });
});
