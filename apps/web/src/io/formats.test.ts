/**
 * Why: the format list is duplicated where code can't import it (Tauri
 * config, the native Explorer DLL). A format added in one place and not the
 * others means double-click or Explorer previews silently don't work for it.
 */
import tauriConfRaw from "../../src-tauri/tauri.conf.json?raw";
import thumbnailerLibRaw from "../../../../native/dxf-thumbnailer/src/lib.rs?raw";
import installScriptRaw from "../../../../native/dxf-thumbnailer/install-thumbnailer.ps1?raw";
import installerHooksRaw from "../../src-tauri/installer-hooks.nsh?raw";
import desktopMainRaw from "../../src-tauri/src/lib.rs?raw";
import { describe, expect, it } from "vitest";
import { FORMATS, acceptList, allExtensions, formatOf, mimeOf, overlayFilter } from "./formats";

describe("format registry", () => {
  it("resolves names case-insensitively, including aliases", () => {
    expect(formatOf("Part.STP")?.label).toBe("STEP model");
    expect(formatOf("a.igs")?.kind).toBe("3d");
    expect(formatOf("readme.txt")).toBeNull();
    expect(formatOf("noext")).toBeNull();
    expect(mimeOf("x.svg")).toBe("image/svg+xml");
    expect(formatOf("Art.AI")?.kind).toBe("2d");
    expect(formatOf("Art.eps")?.writable).toBe(true);
    expect(mimeOf("x.unknown")).toBe("application/dxf");
  });
  it("builds accept lists", () => {
    expect(acceptList((f) => f.kind === "2d")).toBe(".sketchor,.dxf,.svg,.dwg,.eps,.ai,.pdf,.kicad_pcb");
  });
  it("still lays a FreeCAD file's sketches over a drawing, though the file is a 3D one", () => {
    expect(formatOf("a.FCStd")?.kind).toBe("3d");
    expect(acceptList(overlayFilter)).toContain(".fcstd");
    expect(acceptList(overlayFilter)).not.toContain(".step");
  });
  it("tauri.conf.json fileAssociations equal the association-flagged formats", () => {
    const conf = JSON.parse(tauriConfRaw);
    const exts = (conf.bundle.fileAssociations as { ext: string[] }[]).flatMap((a) => a.ext);
    const mine = allExtensions((f) => f.association);
    // Sketchor's own files, not in the import registry.
    expect(exts.filter((e) => e !== "sketchor" && e !== "sketchor-theme").sort()).toEqual([...mine].sort());
  });
  it("the Explorer thumbnailer registers exactly the nativeThumbnail formats", () => {
    const lib = thumbnailerLibRaw;
    const list = /const EXTENSIONS: \[&str; \d+\] = \[([^\]]*)\]/.exec(lib)![1];
    const exts = [...list.matchAll(/"\.([a-z0-9]+)"/g)].map((m) => m[1]);
    expect(exts.sort()).toEqual(allExtensions((f) => f.nativeThumbnail).sort());
  });
  it("every place that writes Explorer's machine-wide marker lists the same formats", () => {
    const mine = allExtensions((f) => f.nativeThumbnail).sort();
    const app = /const THUMB_MARKER_EXTS: \[&str; \d+\] = \[([^\]]*)\]/.exec(desktopMainRaw)![1];
    const script = /^\$exts = (.*)$/m.exec(installScriptRaw)![1];
    for (const list of [app, script]) expect([...list.matchAll(/"\.([a-z0-9]+)"/g)].map((m) => m[1]).sort()).toEqual(mine);
    const setup = [...installerHooksRaw.matchAll(/!insertmacro WRITE_THUMB_MARKER(_IF_MISSING)? "\.([a-z0-9]+)"/g)];
    expect(setup.map((m) => m[2]).sort()).toEqual(mine);
    // Formats other programs preview must never have their handler replaced.
    expect(setup.filter((m) => !m[1]).map((m) => m[2]).sort()).toEqual(["dxf", "iges", "igs", "step", "stp"]);
  });
  it("the installer gives the default program back under the file class Tauri registered", () => {
    // A wrong class name reads an empty backup, and Sketchor silently stays the default over the user's slicer.
    const classes = new Map<string, string>((JSON.parse(tauriConfRaw) as { bundle: { fileAssociations: { ext: string[]; name: string }[] } }).bundle.fileAssociations.flatMap((a) => a.ext.map((e) => [`.${e}`, a.name] as const)));
    const yielded = [...installerHooksRaw.matchAll(/!insertmacro YIELD_DEFAULT "([^"]+)" "([^"]+)"/g)];
    expect(yielded.map((m) => m[1]).sort()).toEqual([".3dm", ".3mf", ".ai", ".eps", ".stl", ".svg"]);
    for (const [, ext, fileClass] of yielded) expect(fileClass).toBe(classes.get(ext));
  });
  it("the desktop app opens and browses exactly the 3D formats (MODEL_EXTS in lib.rs)", () => {
    const list = /const MODEL_EXTS: \[&str; (\d+)\] = \[([^\]]*)\]/.exec(desktopMainRaw)!;
    const exts = [...list[2].matchAll(/"\.([a-z0-9]+)"/g)].map((m) => m[1]);
    expect(exts.length).toBe(+list[1]);
    expect(exts.sort()).toEqual(allExtensions((f) => f.kind === "3d").sort());
  });
  it("has no extension claimed twice", () => {
    const all = allExtensions();
    expect(new Set(all).size).toBe(all.length);
    expect(FORMATS.length).toBeGreaterThan(0);
  });
});
