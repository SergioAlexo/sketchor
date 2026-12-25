/**
 * The full view's parts list (E-06): a row that switches off the wrong part,
 * or leaves its edges floating in the air, is worse than no list. Geometry is
 * checked on the index and edge buffers the GPU draws from.
 */
import { describe, expect, it } from "vitest";
import { MAX_PART_ROWS, partRows } from "./partList";
import { buildModel } from "./three/buildModel";
import { buildModelObjects, setHiddenParts } from "./three/modelScene";
import type { OcctMesh, OcctResult } from "./three/types";

/** A two-face wedge at `ox`: enough for triangles, a shared edge and a colour. */
const wedge = (ox: number, name: string, color?: [number, number, number]): OcctMesh => ({
  name,
  ...(color ? { color } : {}),
  brep_faces: [{ first: 0, last: 0, color: null }, { first: 1, last: 1, color: null }],
  attributes: { position: { array: [ox, 0, 0, ox + 10, 0, 0, ox, 10, 0, ox, 0, 10] } },
  index: { array: [0, 1, 2, 0, 3, 1] },
});
const modelOf = (meshes: OcctMesh[]) => buildModel({ success: true, meshes } as OcctResult, "m.glb", "h", "glb");

describe("partRows", () => {
  it("lists parts in file order, numbers repeats and shows each one's colour", () => {
    const rows = partRows(modelOf([wedge(0, "Plate", [1, 0, 0]), wedge(20, "Screw"), wedge(40, "Screw")]));
    expect(rows.map((r) => [r.label, r.parts])).toEqual([["Plate", [0]], ["Screw", [1]], ["Screw (2)", [2]]]);
    expect(rows[0].color).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
    expect(rows[0].color).not.toBe(rows[1].color);
  });

  it("a huge assembly gets one row per name that covers every part once", () => {
    const parts = Array.from({ length: MAX_PART_ROWS + 1 }, (_, i) => ({ name: i % 2 ? "Bolt" : "Nut", vertexStart: 0 }));
    const rows = partRows({ parts, colors: new Uint8Array([1, 2, 3]) } as never);
    expect(rows.map((r) => r.label)).toEqual(["Nut", "Bolt"]);
    expect(rows.flatMap((r) => r.parts).sort((a, b) => a - b)).toEqual(parts.map((_, i) => i));
  });
});

describe("setHiddenParts", () => {
  it("collapses exactly the hidden part's triangles and edges, and brings them back", () => {
    const model = modelOf([wedge(0, "A"), wedge(20, "B")]);
    const objects = buildModelObjects(model);
    const index = objects.geometry.getIndex()!.array as Uint32Array;
    const edges = objects.edgeGeometry.getAttribute("position").array as Float32Array;
    const before = { index: index.slice(), edges: edges.slice() };
    const area = (part: number): number => {
      const p = model.parts[part];
      let distinct = 0;
      for (let i = p.indexStart; i < p.indexStart + p.indexCount; i += 3) if (new Set(index.subarray(i, i + 3)).size === 3) distinct++;
      return distinct;
    };
    setHiddenParts(objects, model, new Set([1]));
    expect([area(0), area(1)]).toEqual([2, 0]);
    const b = model.parts[1];
    expect(b.edgeCount).toBeGreaterThan(0);
    const seg = edges.subarray(b.edgeStart * 6, (b.edgeStart + b.edgeCount) * 6);
    expect(seg.every((v) => v === 0)).toBe(true);
    const a = model.parts[0];
    expect(edges.subarray(a.edgeStart * 6, (a.edgeStart + a.edgeCount) * 6)).toEqual(before.edges.subarray(a.edgeStart * 6, (a.edgeStart + a.edgeCount) * 6));
    setHiddenParts(objects, model, new Set());
    expect(index).toEqual(before.index);
    expect(edges).toEqual(before.edges);
    // The model itself is never written to: it may be on its way into the cache.
    expect(model.indices).toEqual(before.index);
  });
});
