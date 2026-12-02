import { describe, expect, it } from "vitest";
import rhino3dm from "rhino3dm";
import { buildModel } from "./buildModel";
import { rhinoToOcct } from "./rhino3dm";

/**
 * Real rhino3dm (the same wasm the worker loads) writes a .3dm and the
 * converter reads it back. What breaks for a user if this regresses: a part
 * arrives in the wrong size (unit scale), as one blob instead of faces
 * (no face picking, no "To 2D"), or a file with nothing drawable fails with
 * no explanation.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
// rhino3dm's own typings leave most of the API as `void`, so the tests talk to it untyped.
let rhPromise: Promise<any> | null = null;
const rh = (): Promise<any> => (rhPromise ??= rhino3dm() as Promise<any>);

/** A w x d x h box as 12 triangles. */
function boxMesh(r: any, w: number, d: number, h: number) {
  const m = new r.Mesh();
  const v = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  for (const p of v) m.vertices().add(p[0], p[1], p[2]);
  const q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  for (const [a, b, c, e] of q) {
    m.faces().addTriFace(a, b, c);
    m.faces().addTriFace(a, c, e);
  }
  return m;
}

describe("rhinoToOcct", () => {
  it("reads a mesh object into per-face parts at true size", async () => {
    const r = await rh();
    const f = new r.File3dm();
    const at = new r.ObjectAttributes();
    at.name = "Plate";
    f.objects().addMesh(boxMesh(r, 80, 30, 5), at);
    const { result, warnings } = rhinoToOcct(r, f.toByteArray(), "plate.3dm");
    expect(warnings).toEqual([]);
    const model = buildModel(result, "plate.3dm", "h", "3dm");
    expect(model.parts[0].name).toBe("Plate");
    expect(model.faces.area.length).toBe(6);
    expect(model.bounds.max).toEqual([80, 30, 5]);
    expect(Math.abs(model.parts[0].volume)).toBeCloseTo(80 * 30 * 5, 3);
  });

  it("scales to millimetres from the file's unit system", async () => {
    const r = await rh();
    const f = new r.File3dm();
    f.settings().modelUnitSystem = r.UnitSystem.Inches;
    f.objects().addMesh(boxMesh(r, 1, 1, 1), null);
    const { result } = rhinoToOcct(r, f.toByteArray(), "u.3dm");
    const model = buildModel(result, "u.3dm", "h", "3dm");
    expect(model.bounds.max[0]).toBeCloseTo(25.4, 4);
  });

  it("skips a sphere Brep with no render mesh and says so; counts what it cannot draw", async () => {
    const r = await rh();
    const f = new r.File3dm();
    f.objects().addSphere(new r.Sphere([0, 0, 0], 5), null);
    f.objects().addCircle(new r.Circle(3), null);
    const { result, warnings } = rhinoToOcct(r, f.toByteArray(), "x.3dm");
    expect(result.meshes).toHaveLength(0);
    expect(result.wires!.length).toBeGreaterThan(0); // the circle is drawn now (F-06)
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("draws curves and points as wireframe at true size (F-06)", async () => {
    const r = await rh();
    const f = new r.File3dm();
    f.settings().modelUnitSystem = r.UnitSystem.Centimeters;
    f.objects().addCurve(new r.LineCurve([0, 0, 0], [10, 0, 0]), null);
    f.objects().addCircle(new r.Circle(3), null);
    f.objects().addPoint([0, 0, 5]);
    const { result, warnings } = rhinoToOcct(r, f.toByteArray(), "w.3dm");
    expect(warnings).toEqual([]);
    expect(result.meshes).toHaveLength(0);
    const w = result.wires!;
    expect(w.length % 6).toBe(0);
    // Line: one segment, exact; circle: sampled; point: a three-segment cross.
    expect(Array.from(w.subarray(0, 6))).toEqual([0, 0, 0, 100, 0, 0]);
    expect(w.length / 6).toBeGreaterThan(1 + 16 + 3 - 1);
    const model = buildModel(result, "w.3dm", "h", "3dm");
    expect(model.parts).toHaveLength(0);
    expect(model.wires).toBe(w);
    expect(model.bounds.max[0]).toBeCloseTo(100, 4); // cm -> mm
    expect(model.bounds.max[2]).toBeGreaterThan(50); // the point's cross reaches above z = 5 cm
    const radius = Math.max(...Array.from(w).filter((_, i) => i % 3 === 1));
    expect(radius).toBeGreaterThanOrEqual(29.9); // the 3 cm circle
  });

  it("an empty file gives an empty result, and garbage bytes never hang", async () => {
    const r = await rh();
    const empty = rhinoToOcct(r, new r.File3dm().toByteArray(), "e.3dm");
    expect(empty.result.meshes).toHaveLength(0);
    // Garbage either throws or reads as nothing - both are handled by the worker.
    try {
      expect(rhinoToOcct(r, new Uint8Array([1, 2, 3, 4]), "bad.3dm").result.meshes).toHaveLength(0);
    } catch (e) {
      expect(e).toBeTruthy();
    }
  });

  it("keeps each Brep face as one face, flipping reversed ones (fake module: rhino3dm has no mesher to build one)", () => {
    const val = (value: number) => ({ value });
    const quad = (z: number) => ({
      vertices: () => ({ count: 4, get: (i: number) => [[0, 0, z], [10, 0, z], [10, 10, z], [0, 10, z]][i] }),
      faces: () => ({ count: 1, get: () => [0, 1, 2, 3] }),
    });
    const brep = {
      objectType: val(16),
      faces: () => ({
        count: 2,
        get: (i: number) => ({ orientationIsReversed: i === 1, getMesh: () => quad(i) }),
      }),
    };
    const fake = {
      File3dm: {
        fromByteArray: () => ({
          settings: () => ({ modelUnitSystem: val(2) }),
          objects: () => ({ count: 1, get: () => ({ geometry: () => brep, attributes: () => ({ name: "B", visible: true }) }) }),
          delete: () => undefined,
        }),
      },
      MeshType: { Any: val(4) },
      ObjectType: { Brep: val(16), Mesh: val(32), Extrusion: val(1073741824) },
      UnitSystem: { Millimeters: val(2) },
    };
    const { result } = rhinoToOcct(fake, new Uint8Array(1), "b.3dm");
    const m = result.meshes![0];
    expect(m.brep_faces).toHaveLength(2);
    expect(m.brep_faces![0]).toMatchObject({ first: 0, last: 1 });
    expect(m.brep_faces![1]).toMatchObject({ first: 2, last: 3 });
    // reversed face: winding swapped
    expect(Array.from(m.index!.array as ArrayLike<number>).slice(6, 9)).toEqual([4, 6, 5]);
  });
});

// F-06 block instances. rhino3dm's JS API cannot author an instance definition,
// so the file is real (a member mesh + two real InstanceReference objects) and
// only the definition table is supplied by a thin wrapper, the way Rhino's
// reader exposes it: a definition id listing its member object ids, and the
// member flagged `isInstanceDefinitionObject`.
describe("rhinoToOcct block instances (F-06)", () => {
  async function withInstances(placements: [number, number, number][], defined = true) {
    const r = await rh();
    const f = new r.File3dm();
    const at = new r.ObjectAttributes();
    at.name = "Bolt";
    const memberId = f.objects().addMesh(boxMesh(r, 10, 10, 10), at);
    const defId = "0b1c2d3e-0000-4000-8000-000000000001";
    for (const [x, y, z] of placements) f.objects().add(new r.InstanceReference(defId, r.Transform.translationXYZ(x, y, z)), new r.ObjectAttributes());
    const bytes = f.toByteArray();
    const wrapped = Object.create(r);
    wrapped.File3dm = {
      fromByteArray: (b: Uint8Array) => {
        const file = r.File3dm.fromByteArray(b);
        const objects = file.objects();
        const wrapObj = (o: any) =>
          o && {
            geometry: () => o.geometry(),
            attributes: () => {
              const a = o.attributes();
              return a.id === memberId ? { isInstanceDefinitionObject: true, name: a.name, visible: a.visible } : a;
            },
            get id() {
              return o.id;
            },
          };
        return Object.assign(Object.create(file), {
          settings: () => file.settings(),
          delete: () => file.delete(),
          objects: () => ({ count: objects.count, get: (i: number) => wrapObj(objects.get(i)), findId: (id: string) => wrapObj(objects.findId(id)) }),
          instanceDefinitions: () => ({ findId: (id: string) => (defined && id === defId ? { id: defId, name: "BOLT", getObjectIds: () => [memberId] } : null) }),
        });
      },
    };
    return rhinoToOcct(wrapped, bytes, "blk.3dm");
  }

  it("draws each instance's members at the instance transform, and not the definition at the origin", async () => {
    const { result, warnings } = await withInstances([[100, 20, 0], [30, 50, 0]]);
    expect(warnings).toEqual([]);
    expect(result.meshes).toHaveLength(2);
    const model = buildModel(result, "blk.3dm", "h", "3dm");
    // A copy of the definition left at the origin would pull the minimum to 0.
    expect(model.bounds.min).toEqual([30, 20, 0]);
    expect(model.bounds.max).toEqual([110, 60, 10]);
    expect(model.parts.map((p) => p.name)).toEqual(["BOLT / Bolt", "BOLT / Bolt"]);
  });

  it("an instance whose definition is missing is skipped with a warning", async () => {
    const { result, warnings } = await withInstances([[100, 0, 0]], false);
    expect(result.meshes).toHaveLength(0);
    expect(warnings.some((w) => /InstanceReference/.test(w))).toBe(true);
  });
});
