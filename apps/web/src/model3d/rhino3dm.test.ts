import { describe, expect, it } from "vitest";
import rhino3dm from "rhino3dm";
import { buildModel } from "./buildModel";
import { rhinoToOcct } from "./rhino3dm";
import { EDGE_ARC, EDGE_CIRCLE, EDGE_CURVE, EDGE_LINE } from "./topology";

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
    expect(result.curves).toHaveLength(1); // the circle is drawn now (F-06)
    expect(warnings.length).toBeGreaterThan(0);
  });

  it("curves and points come in at true size, each measurable as what it is (F-06)", async () => {
    const r = await rh();
    const f = new r.File3dm();
    f.settings().modelUnitSystem = r.UnitSystem.Centimeters;
    f.objects().addCurve(new r.LineCurve([0, 0, 0], [10, 0, 0]), null);
    f.objects().addCircle(new r.Circle(3), null);
    f.objects().addPoint([0, 0, 5]);
    const { result, warnings } = rhinoToOcct(r, f.toByteArray(), "w.3dm");
    expect(warnings).toEqual([]);
    const m = buildModel(result, "w.3dm", "h", "3dm");
    expect(m.parts).toHaveLength(0);
    expect(m.bounds.max[0]).toBeCloseTo(100, 4); // cm -> mm
    expect(m.bounds.max[2]).toBeCloseTo(50, 4);
    expect(Array.from(m.edgeTable.kind)).toEqual([EDGE_LINE, EDGE_CIRCLE]);
    expect(m.edgeTable.length[0]).toBeCloseTo(100, 4);
    expect(m.edgeTable.radius[1]).toBeCloseTo(30, 3);
    expect(m.edgeTable.length[1]).toBeCloseTo(2 * Math.PI * 30, 2); // the circle's length, not its chords'
    expect(m.free).toMatchObject({ edgeStart: 0, nodeStart: 0, pointCount: 1 });
    expect(Array.from(m.nodes.xyz.subarray(0, 3))).toEqual([0, 0, 50]);
  });

  it("takes a profile apart into its lines and arcs; a dense polyline stays one curve", async () => {
    const r = await rh();
    const f = new r.File3dm();
    const pc = new r.PolyCurve();
    pc.appendSegment(new r.LineCurve([15, 0, 0], [5, 0, 0]));
    pc.appendArc(new r.Arc(new r.Circle(5), Math.PI / 2));
    pc.appendSegment(new r.LineCurve([0, 5, 0], [0, 20, 0]));
    f.objects().addCurve(pc, null);
    const rect = new r.Polyline(5);
    for (const [x, y] of [[0, 0], [40, 0], [40, 30], [0, 30], [0, 0]]) rect.add(x, y, 9);
    f.objects().addPolyline(rect, null);
    const scan = new r.Polyline(400);
    for (let i = 0; i < 400; i++) scan.add(i, Math.sin(i), 0);
    f.objects().addPolyline(scan, null);
    const { result } = rhinoToOcct(r, f.toByteArray(), "p.3dm");
    const m = buildModel(result, "p.3dm", "h", "3dm");
    const L = EDGE_LINE;
    expect(Array.from(m.edgeTable.kind)).toEqual([L, EDGE_ARC, L, L, L, L, L, EDGE_CURVE]);
    expect(m.edgeTable.radius[1]).toBeCloseTo(5, 4);
    expect(m.edgeTable.length[1]).toBeCloseTo((5 * Math.PI) / 2, 4);
    expect(Array.from(m.edgeTable.length.subarray(3, 7))).toEqual([40, 30, 40, 30]);
    expect(m.edgeTable.segCount[7]).toBe(399);
  });

  it("shows a SubD as its refined control net and says it is approximate; one that will not refine is counted (fake module: rhino3dm cannot author a SubD)", () => {
    const val = (value: number) => ({ value });
    const run = (refines: boolean) => {
      let level = 0;
      const subd = {
        objectType: val(262144),
        subdivide: (n: number) => {
          if (refines) level = n;
          return refines;
        },
      };
      const net = () => ({
        vertices: () => ({ count: 4, get: (i: number) => [[0, 0, level], [10, 0, level], [10, 10, level], [0, 10, level]][i] }),
        faces: () => ({ count: 1, get: () => [0, 1, 2, 3] }),
      });
      const fake = {
        File3dm: {
          fromByteArray: () => ({
            settings: () => ({ modelUnitSystem: val(2) }),
            objects: () => ({ count: 1, get: () => ({ geometry: () => subd, attributes: () => ({ name: "S", visible: true }) }) }),
          }),
        },
        Mesh: { createFromSubDControlNet: net },
        MeshType: { Any: val(4) },
        ObjectType: { Brep: val(16), Mesh: val(32), Extrusion: val(1073741824), SubD: val(262144) },
        UnitSystem: { Millimeters: val(2) },
      };
      return rhinoToOcct(fake, new Uint8Array(1), "s.3dm");
    };
    const ok = run(true);
    expect(buildModel(ok.result, "s.3dm", "h", "3dm").bounds.max[2]).toBe(3); // the net was taken after refining
    expect(ok.warnings.join()).toMatch(/SubD.*approximate/);
    const bad = run(false);
    expect(bad.result.meshes).toHaveLength(0);
    expect(bad.warnings).toHaveLength(1);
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
