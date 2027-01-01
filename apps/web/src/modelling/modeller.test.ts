import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { extrudeSpec, nameStepParts, profileRegions, solidByDefault, type Entity, type ExtrudeSpec } from "@sketchor/core";
import { FREECAD_BINARY_BOX } from "../model3d/freecadBinaryBox";

/**
 * The shipped OpenCascade module, asked to build real solids. Volumes say that holes are holes and depths are right; the face
 * names are what saved models will be held together by, so a rebuild of the module that loses them must not ship.
 */

interface Modeller {
  ModelExtrude(spec: ExtrudeSpec): { id: number; error?: string };
  ModelCombine(op: string, a: number, b: number): { id: number; error?: string };
  ModelDescribe(id: number): { volume: number; area: number; box: number[]; solids: number; valid: boolean; error?: string };
  ModelMesh(id: number, linear: number, angular: number): { meshes: { attributes: { position: { array: ArrayLike<number> } }; brep_faces: { names: string[] }[] }[]; error?: string };
  ModelStep(id: number): { step: string; error?: string };
  ModelRelease(id: number): void;
  ModelCount(): number;
  ReadBrepFile: Modeller["ReadStepFile"];
  ReadStepFile(bytes: Uint8Array, params: null): { success: boolean; meshes: { name: string; attributes: { position: { array: ArrayLike<number> } } }[] };
}

let occ: Modeller;

beforeAll(async () => {
  const file = fileURLToPath(new URL("../../vendor/occt-import-js/occt-import-js.mjs", import.meta.url));
  // The glue takes node for a CommonJS host.
  Object.assign(globalThis, { require: createRequire(import.meta.url), __dirname: dirname(file) });
  const factory = (await import("../../vendor/occt-import-js/occt-import-js.mjs")).default as unknown as (o: object) => Promise<Modeller>;
  occ = await factory({ wasmBinary: readFileSync(file.replace(/\.mjs$/, ".wasm")) });
}, 60_000);

const box = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id,
  type: "polyline",
  closed: true,
  points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});
const circle = (id: string, x: number, y: number, radius: number): Entity => ({ id, type: "circle", center: { x, y }, radius });

function part(entities: Entity[], depth: number, feature = "f1", extra: { symmetric?: boolean } = {}): number {
  const made = extrudeSpec(profileRegions(entities)!.filter(solidByDefault), { depth, ...extra }, feature);
  if ("error" in made) throw new Error(made.error);
  const ids = made.specs.map((spec) => {
    const r = occ.ModelExtrude(spec);
    if (r.error) throw new Error(r.error);
    return r.id;
  });
  return ids.reduce((a, b) => {
    const r = occ.ModelCombine("join", a, b);
    if (r.error) throw new Error(r.error);
    return r.id;
  });
}

const names = (id: number): string[][] => occ.ModelMesh(id, 0.1, 0.3).meshes.flatMap((m) => m.brep_faces.map((f) => [...f.names].sort()));

describe("the modelling engine", () => {
  it("extrudes a plate with a hole and names every face after the sketch", () => {
    const id = part([box("P", 0, 0, 40, 20), circle("C", 10, 10, 5)], 8);
    const d = occ.ModelDescribe(id);
    expect(d).toMatchObject({ valid: true, solids: 1 });
    expect(d.volume).toBeCloseTo((800 - 25 * Math.PI) * 8, 4);
    [0, 0, 0, 40, 20, 8].forEach((v, i) => expect(d.box[i]).toBeCloseTo(v, 4));
    expect(names(id).flat().sort()).toEqual(["f1/end", "f1/side/C", "f1/side/P.0", "f1/side/P.1", "f1/side/P.2", "f1/side/P.3", "f1/start"]);
  });

  it("makes one solid of two halves, without the wall between them", () => {
    const line: Entity = { id: "L", type: "line", a: { x: 15, y: -5 }, b: { x: 15, y: 25 } };
    const id = part([box("P", 0, 0, 40, 20), line], 5, "f1", { symmetric: true });
    const d = occ.ModelDescribe(id);
    expect(d).toMatchObject({ valid: true, solids: 1 });
    expect(d.volume).toBeCloseTo(4000, 4);
    expect(names(id)).toHaveLength(6);
    expect(names(id).flat()).not.toContain("f1/side/L");
  });

  it("extrudes cut ellipses exactly", () => {
    const e: Entity = { id: "E", type: "ellipse", center: { x: 0, y: 0 }, majorAxis: { x: 20, y: 0 }, ratio: 0.5, start: 0, end: Math.PI * 2 };
    const line: Entity = { id: "L", type: "line", a: { x: 0, y: -30 }, b: { x: 0, y: 30 } };
    for (const shapes of [[e], [e, line]]) {
      const id = part(shapes, 3);
      expect(occ.ModelDescribe(id)).toMatchObject({ valid: true, solids: 1 });
      // Every point of the wall is on the ellipse itself.
      const at = occ.ModelMesh(id, 0.01, 0.1).meshes[0].attributes.position.array;
      const off = Array.from({ length: at.length / 3 }, (_, i) => Math.abs(Math.hypot(at[3 * i] / 20, at[3 * i + 1] / 10) - 1));
      expect(off.length).toBeGreaterThan(50);
      // (points on the cut line inside the ellipse are gone: the halves were joined into one solid)
      expect(Math.max(...off)).toBeLessThan(1e-6);
    }
  });

  it("keeps the names through a cut, also of a face cut in two", () => {
    const plate = part([box("P", 0, 0, 40, 20)], 10, "f1");
    const slot = part([box("S", 15, -5, 10, 30)], 4, "f2");
    const cut = occ.ModelCombine("cut", plate, slot);
    expect(cut.error).toBeUndefined();
    expect(occ.ModelDescribe(cut.id).volume).toBeCloseTo(8000 - 800, 4);
    const all = names(cut.id);
    expect(all.every((n) => n.length > 0)).toBe(true);
    expect(all.filter((n) => n.includes("f1/start"))).toHaveLength(2);
    expect(all.filter((n) => n.includes("f2/end"))).toHaveLength(1);
  });

  it("writes STEP that reads back at the same size", () => {
    const { step, error } = occ.ModelStep(part([box("P", 0, 0, 40, 20)], 8));
    expect(error).toBeUndefined();
    expect(step).toMatch(/^ISO-10303-21;/);
    const named = nameStepParts(step, "Bob's плита");
    expect(named).not.toContain("STEP translator");
    const back = occ.ReadStepFile(new TextEncoder().encode(named), null);
    expect(back.meshes[0].name).toBe("Bob's плита");
    expect(back.success).toBe(true);
    const xs = Array.from(back.meshes[0].attributes.position.array).filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(40, 4);
  });

  it("reads the shapes FreeCAD saves in its binary form, where they stand", () => {
    const file = new Uint8Array(inflateSync(Buffer.from(FREECAD_BINARY_BOX, "base64")));
    const r = occ.ReadBrepFile(file, null);
    expect(r.success).toBe(true);
    const at = Array.from(r.meshes[0].attributes.position.array);
    const range = (axis: number) => at.filter((_, i) => i % 3 === axis).reduce(([a, b], v) => [Math.min(a, v), Math.max(b, v)], [Infinity, -Infinity]);
    expect([0, 1, 2].map(range)).toEqual([[5, 15], [0, 20], [0, 30]]);
    // A damaged one is an answer, not a crash, and the next file still opens.
    for (const length of [60, 400, 3000, file.length - 1]) expect(occ.ReadBrepFile(file.slice(0, length), null).success).toBe(false);
    const wild = file.slice();
    wild.set([255, 255, 255, 127], wild.length - 12);
    expect(occ.ReadBrepFile(wild, null).success).toBe(false);
    expect(occ.ReadBrepFile(file, null).success).toBe(true);
  });

  it("answers bad input with an error and lets go of what it held", () => {
    const before = occ.ModelCount();
    const [spec] = (extrudeSpec(profileRegions([box("P", 0, 0, 4, 2)])!, { depth: 1 }) as { specs: ExtrudeSpec[] }).specs;
    const open = { ...spec, regions: [[spec.regions[0][0].slice(0, 3)]] };
    for (const bad of [{ ...spec, to: 0 }, { ...spec, regions: [] }, { ...spec, frame: [0] }, open]) expect(occ.ModelExtrude(bad).error).toBeTruthy();
    expect(occ.ModelCombine("join", 99999, 99998).error).toBeTruthy();
    expect(occ.ModelCount()).toBe(before);
    const { id } = occ.ModelExtrude(spec);
    occ.ModelRelease(id);
    expect(occ.ModelDescribe(id).error).toBeTruthy();
    expect(occ.ModelCount()).toBe(before);
  });
});
