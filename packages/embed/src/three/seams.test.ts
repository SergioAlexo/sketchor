/**
 * A cylinder exported as two half faces must not show a line down its side,
 * while real edges (a fillet's tangent line, a flat's corner) must stay.
 */
import { describe, expect, it } from "vitest";
import { buildModel } from "./buildModel";
import { buildModelObjects, drawnEdges } from "./modelScene";
import type { OcctResult, Vec3 } from "./types";

type Sample = { p: [number, number]; n: [number, number] };

/** A strip along X through a profile in (y, z), one B-rep face per profile run. */
function strips(runs: Sample[][]) {
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  const faces: { first: number; last: number }[] = [];
  for (const run of runs) {
    const first = idx.length / 3;
    for (let i = 0; i + 1 < run.length; i++) {
      const base = pos.length / 3;
      for (const [x, s] of [[0, run[i]], [10, run[i]], [10, run[i + 1]], [0, run[i + 1]]] as [number, Sample][]) {
        pos.push(x, ...s.p);
        nor.push(0, ...s.n);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    faces.push({ first, last: idx.length / 3 - 1 });
  }
  const mesh = { attributes: { position: { array: pos }, normal: { array: nor } }, index: { array: idx }, brep_faces: faces };
  return buildModel({ success: true, meshes: [mesh], root: { name: "r", meshes: [0], children: [] } } as unknown as OcctResult, "x", "h", "step");
}

const arc = (from: number, to: number, r = 5, hole = false): Sample[] =>
  Array.from({ length: 9 }, (_, i) => {
    const a = from + ((to - from) * i) / 8;
    const s = hole ? -1 : 1;
    return { p: [r * Math.cos(a), r * Math.sin(a)], n: [s * Math.cos(a), s * Math.sin(a)] };
  });

/** The `y, z` of every edge marked as a seam. */
function seams(model: ReturnType<typeof strips>): Vec3[] {
  const t = model.edgeTable;
  return Array.from(t.seam.keys())
    .filter((e) => t.seam[e])
    .map((e) => [0, t.a[e * 3 + 1], t.a[e * 3 + 2]] as Vec3);
}

describe("cylinder seams", () => {
  it("marks the line between two halves of one cylinder, boss or hole", () => {
    for (const hole of [false, true]) {
      const model = strips([arc(0, Math.PI / 2, 5, hole), arc(Math.PI / 2, Math.PI, 5, hole)]);
      const found = seams(model);
      expect(found).toHaveLength(1);
      expect(found[0][2]).toBeCloseTo(5, 4);
    }
  });

  it("draws nothing for a seam but keeps the other edges and their ranges", () => {
    const model = strips([arc(0, Math.PI / 2), arc(Math.PI / 2, Math.PI)]);
    const e = model.edgeTable.seam.indexOf(1);
    const start = model.edgeTable.segStart[e] * 6;
    const end = start + model.edgeTable.segCount[e] * 6;
    const drawn = drawnEdges(model);
    expect(drawn).toHaveLength(model.edges.length);
    expect(drawn.slice(start, end).every((v) => v === 0)).toBe(true);
    expect([...drawn.slice(0, start), ...drawn.slice(end)]).toEqual([...model.edges.slice(0, start), ...model.edges.slice(end)]);
  });

  it("keeps a tangent line between a flat face and a round one", () => {
    const flat: Sample[] = [
      { p: [5, -8], n: [1, 0] },
      { p: [5, 0], n: [1, 0] },
    ];
    expect(seams(strips([flat, arc(0, Math.PI / 2)]))).toHaveLength(0);
  });

  it("keeps the line where two different cylinders meet tangentially", () => {
    // Radius 10 about (-5, 0) runs smoothly into radius 5 about the origin.
    const big = arc(-Math.PI / 4, 0, 10).map((s) => ({ ...s, p: [s.p[0] - 5, s.p[1]] as [number, number] }));
    expect(seams(strips([big, arc(0, Math.PI / 2)]))).toHaveLength(0);
  });
});

describe("hiding parts", () => {
  // Show all restores from the model, so the scene must never write into the model's own arrays.
  it("leaves the model intact when the scene's buffers are collapsed", () => {
    const model = strips([arc(0, Math.PI / 2)]);
    const indices = model.indices.slice();
    const edges = model.edges.slice();
    const objects = buildModelObjects(model);
    (objects.geometry.getIndex()!.array as Uint32Array).fill(0);
    (objects.edgeGeometry.getAttribute("position").array as Float32Array).fill(0);
    expect(model.indices).toEqual(indices);
    expect(model.edges).toEqual(edges);
  });
});
