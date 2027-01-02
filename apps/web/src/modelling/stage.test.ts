import { describe, expect, it } from "vitest";
import { MAIN_FRAMES, type Entity } from "@sketchor/core";
import { buildModel } from "../model3d/buildModel";
import { boxOnPlane, edgesOnPlane, extrudeSpan, regionUnder, sketchSegments } from "./stage";

/**
 * Choosing a shape in the 3D view is how a feature gets its regions: the wrong one picked is the wrong part made. The camera and the
 * snap points must agree with the sketch's own plane, or shapes are drawn beside the part they belong to.
 */

const square = (size: number, holes: { x: number; y: number }[][] = []) => ({ outline: [{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }], holes, area: size * size });

describe("the stage", () => {
  it("previews an extrusion where it will be", () => {
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
    const span = (o: object, frame = MAIN_FRAMES.xy) => extrudeSpan({ end: "blind", symmetric: false, flip: false, depth: 4, ...o }, frame, bounds);
    expect([span({}), span({ flip: true }), span({ depth: -4, flip: true }), span({ symmetric: true })]).toEqual([[0, 4], [-4, 0], [0, 4], [-2, 2]]);
    expect(span({ end: "all" })).toEqual([0, 30]);
    expect(span({ end: "all", flip: true })).toBeNull();
    // In front of XZ is -Y: the part lies behind it.
    expect(span({ end: "all", flip: true }, MAIN_FRAMES.xz)).toEqual([-20, 0]);
    expect(span({ end: "all", symmetric: true }, [0, 0, 10, 1, 0, 0, 0, 0, 1])).toEqual([-10, 20]);
    expect([span({ end: "next" }), span({ depth: null })]).toEqual([null, null]);
  });

  it("picks the nearest region, and the smallest of those in one plane", () => {
    const regions = [
      { region: square(20), frame: MAIN_FRAMES.xy },
      { region: square(5), frame: MAIN_FRAMES.xy },
      { region: square(20), frame: [0, 0, 10, 1, 0, 0, 0, 0, 1] },
    ];
    const down: [number, number, number] = [0, 0, -1];
    expect(regionUnder([10, 10, 100], down, regions)).toBe(2);
    expect(regionUnder([10, 10, 100], down, regions.slice(0, 2))).toBe(0);
    expect(regionUnder([2, 2, 100], down, regions.slice(0, 2))).toBe(1);
    expect(regionUnder([2, 2, 100], [0, 0, 1], regions)).toBeNull();
    expect(regionUnder([2, 2, 100], [1, 0, 0], regions)).toBeNull();
    const holed = { region: square(20, [square(5).outline]), frame: MAIN_FRAMES.xy };
    expect(regionUnder([2, 2, 100], down, [holed])).toBeNull();
  });

  it("draws each sketch on its own plane", () => {
    const line = (id: string, more = {}): Entity => ({ id, type: "line", a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, ...more }) as Entity;
    const all = [line("a"), line("b", { sketch: "s2" }), line("c", { sketch: "s2", layer: "off" }), line("d", { space: "Sheet" })];
    expect(sketchSegments(all, "s2", MAIN_FRAMES.xz, new Set(["off"]))).toEqual([1, 0, 2, 3, 0, 4]);
    expect(sketchSegments(all, "s1", MAIN_FRAMES.xy, new Set())).toEqual([1, 2, 0, 3, 4, 0]);
  });

  it("lays the part's edges on the open sketch for object snap", () => {
    // A box of 10 x 20 x 5, two triangles a face.
    const at: number[] = [];
    for (const [o, u, v] of [
      [[0, 0, 0], [0, 20, 0], [10, 0, 0]], [[0, 0, 5], [10, 0, 0], [0, 20, 0]], [[0, 0, 0], [10, 0, 0], [0, 0, 5]],
      [[0, 20, 0], [0, 0, 5], [10, 0, 0]], [[0, 0, 0], [0, 0, 5], [0, 20, 0]], [[10, 0, 0], [0, 20, 0], [0, 0, 5]],
    ]) for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) at.push(...o.map((n, k) => n + a * u[k] + b * v[k]));
    const faces = [0, 1, 2, 3, 4, 5];
    const mesh = { attributes: { position: { array: at } }, index: { array: faces.flatMap((f) => [0, 1, 2, 0, 2, 3].map((i) => f * 4 + i)) }, brep_faces: faces.map((f) => ({ first: f * 2, last: f * 2 + 1 })) };
    const model = buildModel({ success: true, root: { name: "", meshes: [0], children: [] }, meshes: [mesh] }, "", "h", "part");
    const lines = edgesOnPlane(model, [0, 0, -3, 0, 1, 0, 0, 0, 1]);
    expect(lines.length).toBeGreaterThanOrEqual(8);
    expect(new Set(lines.map((l) => l.type))).toEqual(new Set(["line"]));
    // x of this plane runs along the model's Y.
    expect(Math.max(...lines.flatMap((l) => (l.type === "line" ? [l.a.x, l.b.x] : [])))).toBeCloseTo(20);
    expect(boxOnPlane({ min: [0, 0, 0], max: [10, 20, 5] }, MAIN_FRAMES.xz)).toEqual({ minX: 0, maxX: 10, minY: 0, maxY: 5 });
  });
});
