import { describe, expect, it } from "vitest";
import { boundsOf } from "@sketchor/core";
import { buildModel } from "./buildModel";
import { faceEdges, outlineOfFace, drawModel, type ViewRequest } from "./faceTo2d";
import type { OcctMesh, OcctResult } from "./types";

/**
 * The bridge from the topology tables to the pure projection. If the segment
 * walk or the edge-to-face lookup is off, a face outline silently includes a
 * neighbour's edges or misses a hole, and the laser cuts the wrong shape.
 */

/** A w x d x h box (faces: +Z, -Z, +X, -X, +Y, -Y), each face with its own vertices. */
function box(w: number, d: number, h: number): OcctMesh {
  const faces: number[][][] = [
    [[0, 0, h], [w, 0, h], [w, d, h], [0, d, h]],
    [[0, 0, 0], [0, d, 0], [w, d, 0], [w, 0, 0]],
    [[w, 0, 0], [w, d, 0], [w, d, h], [w, 0, h]],
    [[0, 0, 0], [0, 0, h], [0, d, h], [0, d, 0]],
    [[0, d, 0], [0, d, h], [w, d, h], [w, d, 0]],
    [[0, 0, 0], [w, 0, 0], [w, 0, h], [0, 0, h]],
  ];
  const position: number[] = [];
  const index: number[] = [];
  const brep_faces: OcctMesh["brep_faces"] = [];
  faces.forEach((q, f) => {
    for (const p of q) position.push(...p);
    index.push(f * 4, f * 4 + 1, f * 4 + 2, f * 4, f * 4 + 2, f * 4 + 3);
    brep_faces.push({ first: f * 2, last: f * 2 + 1, color: null });
  });
  return { name: "Box", brep_faces, attributes: { position: { array: position } }, index: { array: index } };
}

function disc(radius: number, sides = 48): OcctMesh {
  const position: number[] = [0, 0, 0];
  const index: number[] = [];
  for (let i = 0; i < sides; i++) position.push(radius * Math.cos((i / sides) * 2 * Math.PI), radius * Math.sin((i / sides) * 2 * Math.PI), 0);
  for (let i = 0; i < sides; i++) index.push(0, 1 + i, 1 + ((i + 1) % sides));
  return { name: "Disc", brep_faces: [{ first: 0, last: sides - 1, color: null }], attributes: { position: { array: position } }, index: { array: index } };
}

const model = (m: OcctMesh) => buildModel({ success: true, meshes: [m] } as OcctResult, "t.step", "h", "step");

describe("outlineOfFace", () => {
  it("a box's top face is its true width x depth rectangle at the origin", () => {
    const m = model(box(80, 30, 5));
    expect(faceEdges(m, 0)).toHaveLength(4);
    const r = outlineOfFace(m, 0);
    if ("error" in r) throw new Error(r.error);
    const b = boundsOf(r.entities)!;
    expect([b.minX, b.minY].map((v) => Math.abs(v) < 1e-4)).toEqual([true, true]);
    expect(b.maxX).toBeCloseTo(80, 3);
    expect(b.maxY).toBeCloseTo(30, 3);
    expect(r.entities).toHaveLength(1); // joined, closed
  });

  it("the side face is the other pair of dimensions", () => {
    const m = model(box(80, 30, 5));
    const r = outlineOfFace(m, 4); // +Y face: 80 x 5
    if ("error" in r) throw new Error(r.error);
    const b = boundsOf(r.entities)!;
    expect(Math.max(b.maxX, b.maxY)).toBeCloseTo(80, 3);
    expect(Math.min(b.maxX, b.maxY)).toBeCloseTo(5, 3);
  });

  it("a circular face becomes one circle of the right radius", () => {
    const m = model(disc(12.5));
    const r = outlineOfFace(m, 0);
    if ("error" in r) throw new Error(r.error);
    expect(r.entities).toHaveLength(1);
    const c = r.entities[0];
    expect(c.type === "circle" && c.radius).toBeCloseTo(12.5, 2);
  });

  it("refuses a missing face", () => {
    const m = model(box(1, 1, 1));
    expect("error" in outlineOfFace(m, 99)).toBe(true);
    expect("error" in outlineOfFace(m, -1)).toBe(true);
  });
});

describe("drawModel", () => {
  const top: ViewRequest = { kind: "view", dir: [0, 0, 1], up: [0, 1, 0], label: "top" };
  it("the top view of a box is its footprint; hiding every part reports why", () => {
    const m = model(box(80, 30, 5));
    const r = drawModel(m, new Set(), top);
    if ("error" in r) throw new Error(r.error);
    const b = boundsOf(r.visible)!;
    expect(b.maxX).toBeCloseTo(80, 3);
    expect(b.maxY).toBeCloseTo(30, 3);
    expect("error" in drawModel(m, new Set([0]), top)).toBe(true);
  });

  it("three views through the real topology tables: true sizes, 32-bit noise and all", () => {
    const m = model(box(80, 30, 5));
    const r = drawModel(m, new Set(), { kind: "three", angle: "third" });
    if ("error" in r) throw new Error(r.error);
    expect(r.visible).toHaveLength(12);
    expect(r.visible.every((e) => e.type === "line" && e.layer === "VISIBLE")).toBe(true);
    expect(r.hidden).toEqual([]);
    const b = boundsOf(r.visible)!;
    expect(b.maxX).toBeCloseTo(80 + 16 + 30, 3);
    expect(b.maxY).toBeCloseTo(5 + 16 + 30, 3);
  });

  it("an iso view puts the three far edges on HIDDEN", () => {
    const r = drawModel(model(box(80, 30, 5)), new Set(), { kind: "view", dir: [1, -1, 1], up: [0, 0, 1], label: "iso" });
    if ("error" in r) throw new Error(r.error);
    expect(r.visible).toHaveLength(9);
    expect(r.hidden.map((e) => e.layer)).toEqual(["HIDDEN", "HIDDEN", "HIDDEN"]);
  });

  it("free curves and points are projected too, dashed where the solid covers them (F-06)", () => {
    const circle = Array.from({ length: 33 }, (_, i) => [40 + 10 * Math.cos((i * Math.PI) / 16), 15 + 10 * Math.sin((i * Math.PI) / 16), 20]);
    const m = buildModel(
      { success: true, meshes: [box(80, 30, 5)], curves: [Float32Array.from(circle.flat()), Float32Array.from([10, 10, -9, 60, 10, -9])], points: Float32Array.from([5, 5, 30, 6, 6, -30]) } as never,
      "f.3dm",
      "h",
      "3dm",
    );
    const r = drawModel(m, new Set(), top);
    if ("error" in r) throw new Error(r.error);
    const c = r.visible.find((e) => e.type === "circle");
    expect(c?.type === "circle" && c.radius).toBeCloseTo(10, 3);
    expect(r.hidden.map((e) => e.type).sort()).toEqual(["line", "point"]);
    expect(r.visible.filter((e) => e.type === "point").map((e) => e.type === "point" && [Math.round(e.p.x), Math.round(e.p.y), e.layer])).toEqual([[5, 5, "VISIBLE"]]);
    const three = drawModel(m, new Set(), { kind: "three", angle: "first" });
    expect("error" in three ? 0 : [...three.visible, ...three.hidden].filter((e) => e.type === "point").length).toBe(6);
  });
});
