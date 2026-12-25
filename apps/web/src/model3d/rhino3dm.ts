import { segmentMesh } from "@sketchor/core";
import type { OcctMesh, OcctResult } from "./types";

/**
 * F-06: Rhino `.3dm` files, read with rhino3dm (McNeel, MIT; wasm) and turned
 * into the occt-import-js result shape so `buildModel`/`topology.ts` need no
 * special case.
 *
 * - **Breps** use the render meshes Rhino stored per face, and each Brep face
 *   stays one face (exact B-rep faces, so face picking and "To 2D" work as
 *   they do for STEP). A Brep saved without render meshes cannot be shown -
 *   rhino3dm has no mesher - and is counted in the warnings.
 * - **Meshes** and **extrusions** go through `segmentMesh` (dihedral faces).
 * - Units are scaled to millimetres from the file's model unit system.
 * - Curves and points become free edges and vertices (`OcctResult.curves` /
 *   `points`), pickable like a solid's: a curve sampled along its domain,
 *   polycurves and polylines taken apart into their pieces.
 * - A **SubD** is shown as its control net refined towards the smooth surface
 *   (`subdMesh`); a note says the shape is approximate.
 * - Annotations are not shown (counted).
 *
 * The rhino3dm module is passed in so this stays testable under Node and the
 * 2.5 MB wasm is only fetched when a .3dm is opened.
 */

/** The slice of rhino3dm this file uses (its own typings are partly `void`). */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type Rhino = any;

const MM_PER_UNIT: Record<string, number> = {
  Angstroms: 1e-7,
  Nanometers: 1e-6,
  Microns: 1e-3,
  Millimeters: 1,
  Centimeters: 10,
  Decimeters: 100,
  Meters: 1000,
  Dekameters: 1e4,
  Hectometers: 1e5,
  Kilometers: 1e6,
  Microinches: 2.54e-5,
  Mils: 0.0254,
  Inches: 25.4,
  Feet: 304.8,
  Yards: 914.4,
  Miles: 1609344,
};

/** Millimetres per model unit of an opened file (1 when the unit is unknown or "none"). */
export function mmPerUnit(rh: Rhino, file: any): number {
  try {
    const u = file.settings().modelUnitSystem;
    const v = u?.value ?? u;
    for (const [name, mm] of Object.entries(MM_PER_UNIT)) {
      const e = rh.UnitSystem?.[name];
      if (e !== undefined && (e.value ?? e) === v) return mm;
    }
  } catch {
    /* fall through */
  }
  return 1;
}

interface Acc {
  positions: number[];
  index: number[];
  faces: { first: number; last: number; color: null }[];
}

/** Appends a Rhino mesh (triangles and quads) scaled by `k`; returns triangles added. */
function appendMesh(acc: Acc, mesh: any, k: number, reversed: boolean): number {
  const vs = mesh.vertices();
  const fs = mesh.faces();
  const vn = vs.count as number;
  const fn = fs.count as number;
  if (!(vn > 0) || !(fn > 0)) return 0;
  const base = acc.positions.length / 3;
  for (let i = 0; i < vn; i++) {
    const p = vs.get(i);
    acc.positions.push(p[0] * k, p[1] * k, p[2] * k);
  }
  let tris = 0;
  const push = (a: number, b: number, c: number) => {
    if (a >= vn || b >= vn || c >= vn) return;
    if (reversed) acc.index.push(base + a, base + c, base + b);
    else acc.index.push(base + a, base + b, base + c);
    tris += 1;
  };
  for (let i = 0; i < fn; i++) {
    const f = fs.get(i) as number[];
    push(f[0], f[1], f[2]);
    if (f[3] !== f[2]) push(f[0], f[2], f[3]);
  }
  return tris;
}

/** Samples per span of a curved curve (a straight one needs only its ends). */
const SAMPLES_PER_SPAN = 16;
const MAX_CURVE_SAMPLES = 2048;
/** A polyline with more points than this is a contour or a scan line, not a profile: it stays one curve. */
const MAX_POLYLINE_EDGES = 256;

/** openNURBS marks an unset coordinate with a finite 1.2e308, so "finite" is not enough. */
const usable = (p: number[] | undefined): p is number[] => !!p && p.length >= 3 && p.every((v) => Math.abs(v) < 1e12);

/**
 * A curve as xyz polylines scaled by `k`, one per edge a CAD user would name: the pieces of a polycurve and the
 * sides of a polyline come apart, so an arc in a profile keeps its radius. Returns false when it can't be read.
 */
function appendCurve(out: Float32Array[], g: any, k: number, depth = 0): boolean {
  const add = (pts: number[][]): boolean => {
    if (pts.length > 1) out.push(Float32Array.from(pts.flatMap((p) => [p[0] * k, p[1] * k, p[2] * k])));
    return pts.length > 1;
  };
  try {
    if (g.segmentCount > 0 && g.segmentCurve && depth < 8) {
      let any = false;
      for (let i = 0; i < g.segmentCount; i++) {
        const piece = g.segmentCurve(i);
        any = (!!piece && appendCurve(out, piece, k, depth + 1)) || any;
        piece?.delete?.();
      }
      return any;
    }
    if (g.pointCount > 1 && g.point) {
      const pts = Array.from({ length: g.pointCount as number }, (_, i) => g.point(i) as number[]).filter(usable);
      if (pts.length > MAX_POLYLINE_EDGES) return add(pts);
      for (let i = 0; i + 1 < pts.length; i++) add([pts[i], pts[i + 1]]);
      return pts.length > 1;
    }
    const dom = g.domain as number[];
    if (!dom || !Number.isFinite(dom[0]) || !Number.isFinite(dom[1]) || dom[1] <= dom[0]) return false;
    const spans = Math.max(1, Number(g.spanCount) || 1);
    const n = g.isLinear?.(1e-9) === true ? 1 : Math.min(MAX_CURVE_SAMPLES, spans * SAMPLES_PER_SPAN);
    return add(Array.from({ length: n + 1 }, (_, i) => g.pointAt(dom[0] + ((dom[1] - dom[0]) * i) / n) as number[]).filter(usable));
  } catch {
    return false;
  }
}

/** How far a SubD is refined: each level quadruples the faces and leaves about a quarter of the gap to the smooth surface. */
const SUBD_LEVELS = 3;
const SUBD_MAX_FACES = 60_000;

/**
 * A SubD as a mesh, or null. rhino3dm cannot evaluate the limit surface, but it can hand out the control net and
 * refine it (Catmull-Clark), and the refined net closes in on that surface. A net that will not refine is not
 * shown: the bare cage of a rounded part is a different, larger shape.
 */
function subdMesh(rh: Rhino, g: any): any {
  const net = () => rh.Mesh?.createFromSubDControlNet?.(g, false) ?? null;
  const cage = net();
  const faces = (cage?.faces().count as number) ?? 0;
  cage?.delete?.();
  if (!(faces > 0)) return null;
  let levels = SUBD_LEVELS;
  while (levels > 1 && faces * 4 ** levels > SUBD_MAX_FACES) levels--;
  return g.subdivide(levels) ? net() : null;
}

export interface RhinoImport {
  result: OcctResult;
  warnings: string[];
}

/** Reads a 3dm into an occt-style result. Throws only when the bytes are not a 3dm at all. */
export function rhinoToOcct(rh: Rhino, bytes: Uint8Array, fileName: string): RhinoImport {
  const file = rh.File3dm.fromByteArray(bytes);
  if (!file) throw new Error("not a readable 3dm file");
  const warnings: string[] = [];
  const meshes: OcctMesh[] = [];
  const skipped = new Map<string, number>();
  let noRender = 0;
  let subds = 0;
  const curves: Float32Array[] = [];
  const points: number[] = []; // xyz, mm
  try {
    const k = mmPerUnit(rh, file);
    const objs = file.objects();
    const count = objs.count as number;
    const anyType = rh.MeshType.Any;
    const instanceType = rh.ObjectType.InstanceReference?.value;
    /** F-06: one object's geometry (already in world coordinates for an instance's member). Returns nothing; fills meshes / curves / points. */
    const emit = (g: any, name: string, depth: number): void => {
      const type = (g.objectType?.value ?? g.objectType) as number;
      if (instanceType !== undefined && type === instanceType) {
        // A block instance: every member of its definition, placed by the instance transform (nested ones too, depth-capped).
        const def = depth < 8 ? file.instanceDefinitions?.().findId?.(g.parentIdefId) : null;
        const ids: string[] = def?.getObjectIds?.() ?? [];
        if (!def || ids.length === 0) {
          skipped.set("InstanceReference", (skipped.get("InstanceReference") ?? 0) + 1);
          return;
        }
        for (const id of ids) {
          const member = objs.findId?.(id);
          const mg = member?.geometry?.();
          if (!mg) continue;
          const copy = mg.duplicate ? mg.duplicate() : mg;
          if (copy === mg || copy.transform?.(g.xform) === false) {
            skipped.set("InstanceReference", (skipped.get("InstanceReference") ?? 0) + 1);
            continue;
          }
          const memberName = (member.attributes?.()?.name as string) || "";
          // An unnamed instance is called after its block.
          const label = /^Object \d+$/.test(name) && typeof def.name === "string" && def.name ? def.name : name;
          emit(copy, memberName ? `${label} / ${memberName}` : label, depth + 1);
          copy.delete?.();
        }
        return;
      }
      body(g, type, name);
    };
    const body = (g: any, type: number, name: string): void => {
      const acc: Acc = { positions: [], index: [], faces: [] };
      if (type === rh.ObjectType.Brep.value) {
        const faces = g.faces();
        for (let f = 0; f < faces.count; f++) {
          const face = faces.get(f);
          const fm = face.getMesh(anyType);
          if (!fm) continue;
          const first = acc.index.length / 3;
          const n = appendMesh(acc, fm, k, face.orientationIsReversed === true);
          if (n > 0) acc.faces.push({ first, last: first + n - 1, color: null });
          fm.delete?.();
        }
        if (acc.faces.length === 0) {
          noRender += 1;
          return;
        }
        meshes.push({
          name,
          brep_faces: acc.faces,
          attributes: { position: { array: Float32Array.from(acc.positions) } },
          index: { array: Uint32Array.from(acc.index) },
        });
        return;
      }
      if (type === rh.ObjectType.Curve?.value) {
        if (!appendCurve(curves, g, k)) skipped.set("Curve", (skipped.get("Curve") ?? 0) + 1);
        return;
      }
      if (type === rh.ObjectType.Point?.value) {
        const p = g.location as number[];
        if (usable(p)) points.push(p[0] * k, p[1] * k, p[2] * k);
        return;
      }
      let mesh: any = null;
      if (type === rh.ObjectType.Mesh.value) mesh = g;
      else if (type === rh.ObjectType.Extrusion.value) mesh = g.getMesh(anyType);
      else if (rh.ObjectType.SubD && type === rh.ObjectType.SubD.value) {
        try {
          mesh = subdMesh(rh, g);
        } catch {
          // Counted below, like anything else that can't be drawn.
        }
        if (mesh) subds += 1;
      }
      if (mesh) {
        if (appendMesh(acc, mesh, k, false) > 0) {
          meshes.push(
            segmentMesh({ name, positions: Float32Array.from(acc.positions), indices: Uint32Array.from(acc.index) }) as OcctMesh,
          );
        } else noRender += 1;
        return;
      }
      const label = rh.ObjectType.values ? (Object.entries(rh.ObjectType).find(([, v]: any) => v?.value === type)?.[0] ?? `type ${type}`) : `type ${type}`;
      skipped.set(label, (skipped.get(label) ?? 0) + 1);
    };
    for (let i = 0; i < count; i++) {
      const obj = objs.get(i);
      if (!obj) continue;
      const g = obj.geometry();
      if (!g) continue;
      const attrs = obj.attributes();
      // A block definition's own geometry is drawn only through its instances.
      if (attrs?.isInstanceDefinitionObject === true) continue;
      const name = (attrs?.name as string) || `Object ${i + 1}`;
      if (attrs && attrs.visible === false) continue;
      emit(g, name, 0);
    }
  } finally {
    file.delete?.();
  }
  if (noRender > 0) warnings.push(`${noRender} object(s) have no render mesh saved (re-save from Rhino with render meshes) and were skipped`);
  for (const [label, n] of skipped) warnings.push(`${n} ${label} object(s) not shown (annotations are not drawn; a SubD that cannot be meshed and a block instance whose definition is missing are skipped)`);
  if (subds > 0) warnings.push(`${subds} SubD object(s) shown as a refined control net: measurements on them are approximate`);
  const result: OcctResult = {
    success: true,
    meshes,
    ...(curves.length ? { curves } : {}),
    ...(points.length ? { points: Float32Array.from(points) } : {}),
    root:
      meshes.length > 1
        ? { name: fileName, children: meshes.map((m, i) => ({ name: m.name, meshes: [i] })) }
        : { name: fileName, meshes: meshes.length ? [0] : [] },
  };
  return { result, warnings };
}
