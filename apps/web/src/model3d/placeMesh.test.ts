/**
 * An assembly reads each part once and places copies of it. A wrong matrix order puts parts in the wrong place, and a
 * mirrored part whose triangles are not turned round is lit from the inside and measures a negative volume.
 */
import { describe, expect, it } from "vitest";
import { buildModel } from "./buildModel";
import { fcstdToOcct, FCSTD_MESSAGES } from "./fcstdModel";
import { placeMesh } from "./placeMesh";
import type { OcctMesh } from "./types";

/** The tetrahedron 0, x, y, z with sides of 6: volume 36. */
const tetra = (): OcctMesh => ({
  name: "t",
  brep_faces: [0, 1, 2, 3].map((i) => ({ first: i, last: i })),
  attributes: { position: { array: [0, 0, 0, 6, 0, 0, 0, 6, 0, 0, 0, 6] }, normal: { array: [-1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1] } },
  index: { array: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3] },
});
const volume = (m: OcctMesh) => buildModel({ success: true, meshes: [m] }, "x", "h", "fcstd").parts[0].volume;

describe("placeMesh", () => {
  it("moves points and only turns normals", () => {
    const out = placeMesh(tetra(), [0, -1, 0, 10, 1, 0, 0, 20, 0, 0, 1, 30]);
    expect([...(out.attributes!.position!.array as Float32Array)].slice(0, 6)).toEqual([10, 20, 30, 10, 26, 30]);
    expect([...(out.attributes!.normal!.array as Float32Array)].slice(3, 6)).toEqual([0, 1, 0]);
    expect(volume(out)).toBeCloseTo(36, 4);
  });

  it("keeps faces outwards under a mirror and normals square to the face under an uneven scale", () => {
    expect(volume(tetra())).toBeCloseTo(36, 4);
    expect(volume(placeMesh(tetra(), [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]))).toBeCloseTo(36, 4);
    const slope = { ...tetra(), attributes: { position: tetra().attributes!.position!, normal: { array: [1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0] } } };
    const n = placeMesh(slope, [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]).attributes!.normal!.array;
    // The direction (-2, 1, 0) lies in the stretched face.
    expect(n[0] * -2 + n[1]).toBeCloseTo(0, 6);
  });

  it("does not touch the mesh it copies", () => {
    const from = tetra();
    placeMesh(from, [-1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0]);
    expect(from).toEqual(tetra());
  });
});

describe("fcstdToOcct", () => {
  const shapeAt = (file: string, x: number, extra = {}) => ({ name: file, file, matrix: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0], ...extra });

  it("reads each shape once, places it, colours faces when their number fits, and reports one that fails", async () => {
    const reads: string[] = [];
    const model = {
      shapes: [shapeAt("a", 0, { color: [1, 0, 0], faceColors: [[0, 0, 0], [0, 0, 1], [0, 1, 0], [1, 1, 1]] }), shapeAt("a", 100, { faceColors: [[0, 0, 0], [1, 1, 1]] }), shapeAt("bad", 0), shapeAt("empty", 0)],
      root: { name: "", shapes: [], children: [0, 1, 2, 3].map((i) => ({ name: `n${i}`, shapes: [i], children: [] })) },
      notes: [],
      readShape: async (f: string) => {
        reads.push(f);
        return new Uint8Array(f === "empty" ? 0 : 1);
      },
    } as unknown as Parameters<typeof fcstdToOcct>[0];
    const { result, notes } = await fcstdToOcct(model, () => (reads.at(-1) === "bad" ? { success: false } : { success: true, meshes: [tetra()] }));
    expect(reads).toEqual(["a", "bad", "empty"]);
    expect(notes).toEqual([FCSTD_MESSAGES.unreadable]);
    expect(result.meshes!.map((m) => m.brep_faces!.map((f) => f.color))).toEqual([[[0, 0, 0], [0, 0, 1], [0, 1, 0], [1, 1, 1]], [undefined, undefined, undefined, undefined]]);
    expect(result.root!.children!.map((c) => c.name)).toEqual(["n0", "n1"]);
    expect(buildModel(result, "x", "h", "fcstd").bounds.max[0]).toBe(106);
  });
});
