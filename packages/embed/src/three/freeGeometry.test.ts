import { describe, expect, it } from "vitest";
import { buildModel } from "./buildModel";
import { measureSelection, partOf, refLabel, type Formatters } from "./measure";
import { pickEdge, pickVertex, type Projector } from "./picking";
import { EDGE_LINE, NO_PART } from "./topology";
import type { Model3D, OcctResult } from "./types";
import { reorientModel } from "./upAxis";

/**
 * F-06: curves and points that belong to no solid live at the end of the edge
 * and vertex tables. If a range is off by one, a click on a Rhino curve
 * measures an edge of the solid beside it, or a solid's edge turns out to be
 * part of nothing.
 */

const plate = {
  name: "Plate",
  brep_faces: [{ first: 0, last: 1 }],
  attributes: { position: { array: [0, 0, 0, 100, 0, 0, 100, 100, 0, 0, 100, 0] } },
  index: { array: [0, 1, 2, 0, 2, 3] },
};
const curves = [Float32Array.from([0, 50, 20, 100, 50, 20]), Float32Array.from([50, 0, 100, 50, 100, -100])];
const points = Float32Array.from([20, 20, 5]);
const make = (extra: Partial<OcctResult>): Model3D => buildModel({ success: true, meshes: [plate], root: { meshes: [0] }, ...extra } as never, "f.3dm", "h", "3dm");
const model = make({ curves, points });
/** Seen straight from above, 200 away: x and y are pixels. */
const top: Projector = (p) => ({ x: p[0], y: p[1], visible: true, depth: 200 - p[2] });
const fmt: Formatters = { length: (v) => v.toFixed(2), area: String, volume: String, mass: String };

describe("free curves and points", () => {
  it("leaves the part's own ranges and the part list as they were", () => {
    const plain = make({});
    expect(plain.free).toBeUndefined();
    expect(model.parts).toEqual(plain.parts);
    expect(model.free).toEqual({ segStart: plain.edges.length / 6, edgeStart: plain.edgeTable.kind.length, nodeStart: plain.nodes.part.length, pointCount: 1 });
    expect(Array.from(model.edgeTable.part.subarray(model.free!.edgeStart))).toEqual([NO_PART, NO_PART]);
  });

  it("a click finds the curve or the point, and only under NO_PART", () => {
    const opts = { tolPx: 4, maxDepth: 200 };
    const e = pickEdge(model, NO_PART, { x: 30, y: 52 }, top, opts)!;
    expect(e).toBe(model.free!.edgeStart);
    expect(pickEdge(model, 0, { x: 30, y: 52 }, top, opts)).toBeNull();
    expect(partOf(model, { kind: "edge", index: e })).toBe(NO_PART);
    const v = pickVertex(model, NO_PART, { x: 21, y: 21 }, top, opts)!;
    expect(refLabel(model, { kind: "vertex", index: v })).toBe("Point");
    expect(pickEdge(make({}), NO_PART, { x: 30, y: 52 }, top, opts)).toBeNull();
  });

  it("a line running from in front of the plate to behind it is only there where it is in front", () => {
    const opts = { tolPx: 4, maxDepth: 205 };
    expect(pickEdge(model, NO_PART, { x: 50, y: 20 }, top, opts)).toBe(model.free!.edgeStart + 1);
    expect(pickEdge(model, NO_PART, { x: 50, y: 85 }, top, opts)).toBeNull();
  });

  it("measures on its own and against a face", () => {
    const edge = { kind: "edge", index: model.free!.edgeStart } as const;
    expect(model.edgeTable.kind[edge.index]).toBe(EDGE_LINE);
    expect(measureSelection(model, [edge], fmt).rows.find((r) => r.label === "Length")!.value).toBe("100.00");
    expect(measureSelection(model, [edge, { kind: "face", index: 0 }], fmt).rows.find((r) => r.label === "Distance to plane")!.value).toBe("20.00");
  });

  it("turns with the model", () => {
    const y = reorientModel(model, "y");
    const n = model.free!.nodeStart * 3;
    expect(Array.from(y.nodes.xyz.subarray(n, n + 3))).toEqual([20, -5, 20]);
    expect(Array.from(y.edges.subarray(model.free!.segStart * 6, model.free!.segStart * 6 + 3))).toEqual([0, -20, 50]);
  });

  it("drops what is not a curve, and gives a lone point a size to look at", () => {
    const junk = make({ curves: [Float32Array.from([1, 2, 3, 4]), Float32Array.from([5, 5, 5, 5, 5, 5]), Float32Array.from([NaN, 0, 0, 1, 1, 1])] });
    expect(junk.free).toBeUndefined();
    const lone = buildModel({ success: true, points: Float32Array.from([5, 5, 5]) } as OcctResult, "p.3dm", "h", "3dm");
    expect(lone.bounds).toEqual({ min: [4, 4, 4], max: [6, 6, 6] });
  });
});
