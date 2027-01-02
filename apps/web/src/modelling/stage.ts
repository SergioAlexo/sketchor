import { create } from "zustand";
import {
  kindTessellate, normalOf, offPlane, ontoPlane, originOf, PARAMS_TABLE, paramEnv, planeFrame, projectEdge, sketchIdOf, xOf, yOf,
  type Entity, type PlaneFrame, type Point, type SketchDocument, type SketchRecord, type SketchRegion, type V3, type Vec3,
} from "@sketchor/core";
import { EDGE_ARC, EDGE_CIRCLE, EDGE_LINE } from "../model3d/topology";
import type { Model3D } from "../model3d/types";

/** What the 3D view draws besides the part: the sketches, the regions to choose from and a preview. Plain data and pure functions. */

export interface StageRegion {
  region: Pick<SketchRegion, "outline" | "holes" | "area">;
  frame: PlaneFrame;
  on: boolean;
}

/** A translucent body over its region, between two heights along the normal. */
export interface StagePreview extends Omit<StageRegion, "on"> {
  from: number;
  to: number;
}

interface Overlay {
  regions: StageRegion[];
  preview: StagePreview[];
  /** A click on a region, by its number in `regions`. */
  onRegion: ((index: number) => void) | null;
}

const NONE: Overlay = { regions: [], preview: [], onRegion: null };
/** Filled by the open panel. */
export const useStage = create<Overlay>(() => NONE);
export const clearStage = (): void => useStage.setState(NONE);

/** Where a sketch lies. A main plane needs no engine; one on a face is known once the part is built. */
export function frameOfSketch(doc: SketchDocument, sketch: SketchRecord, built: Record<string, PlaneFrame> | undefined): PlaneFrame | null {
  if (typeof sketch.plane?.on === "object") return built?.[sketch.id] ?? null;
  const made = planeFrame(sketch.plane, paramEnv(doc.records(PARAMS_TABLE)), null);
  return "frame" in made ? made.frame : null;
}

const FLAT = new Set<Entity["type"]>(["text", "mtext", "dimension", "image", "viewport", "hatch"]);

/** The shapes of one sketch as pairs of points in space. */
export function sketchSegments(entities: readonly Entity[], sketch: string, frame: PlaneFrame, hidden: ReadonlySet<string>): number[] {
  const out: number[] = [];
  for (const e of entities) {
    if (FLAT.has(e.type) || sketchIdOf(e) !== sketch || (e as { space?: string }).space || hidden.has(e.layer ?? "0")) continue;
    for (const line of kindTessellate(e)) {
      for (let i = 1; i < line.length; i++) out.push(...offPlane(frame, line[i - 1]), ...offPlane(frame, line[i]));
    }
  }
  return out;
}

const inside = (p: Point, ring: readonly Point[]): boolean => {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = [ring[i], ring[j]];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
  }
  return odd;
};

/** The region a ray meets first; of several in one plane the smallest, which lies inside the others. */
export function regionUnder(origin: Vec3, direction: Vec3, regions: readonly Omit<StageRegion, "on">[]): number | null {
  let best: { index: number; at: number; area: number } | null = null;
  regions.forEach(({ region, frame }, index) => {
    const n = normalOf(frame);
    const down = direction[0] * n[0] + direction[1] * n[1] + direction[2] * n[2];
    if (Math.abs(down) < 1e-9) return; // seen edge on
    const o = originOf(frame);
    const at = ((o[0] - origin[0]) * n[0] + (o[1] - origin[1]) * n[1] + (o[2] - origin[2]) * n[2]) / down;
    if (at <= 0) return;
    const p = ontoPlane(frame, [origin[0] + direction[0] * at, origin[1] + direction[1] * at, origin[2] + direction[2] * at]);
    if (!inside(p, region.outline) || region.holes.some((h) => inside(p, h))) return;
    const same = best !== null && Math.abs(best.at - at) < 1e-6 * Math.max(1, at);
    if (best === null || (same ? region.area < best.area : at < best.at)) best = { index, at, area: region.area };
  });
  return (best as { index: number } | null)?.index ?? null;
}

export interface Box {
  min: Vec3;
  max: Vec3;
}

/** The box of points in a flat list, with `start` if there is one. */
export function boxOf(numbers: ArrayLike<number>, start: Box | null = null): Box | null {
  const box: Box = start ? { min: [...start.min], max: [...start.max] } : { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < numbers.length; i++) {
    const k = i % 3;
    box.min[k] = Math.min(box.min[k], numbers[i]);
    box.max[k] = Math.max(box.max[k], numbers[i]);
  }
  return Number.isFinite(box.min[0]) ? box : null;
}

/** The corners of a box on a plane, for framing it in the drawing canvas. */
export function boxOnPlane(box: Box, frame: PlaneFrame): { minX: number; minY: number; maxX: number; maxY: number } {
  const out = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < 8; i++) {
    const p = ontoPlane(frame, [i & 1 ? box.max[0] : box.min[0], i & 2 ? box.max[1] : box.min[1], i & 4 ? box.max[2] : box.min[2]]);
    out.minX = Math.min(out.minX, p.x);
    out.maxX = Math.max(out.maxX, p.x);
    out.minY = Math.min(out.minY, p.y);
    out.maxY = Math.max(out.maxY, p.y);
  }
  return out;
}

/** More than this would slow every movement of the mouse. */
const MAX_EDGES = 3000;
const vec3At = (a: ArrayLike<number>, i: number): V3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/** The part's edges as flat shapes on a plane. */
export function edgesOnPlane(model: Model3D, frame: PlaneFrame): Entity[] {
  const basis = { origin: originOf(frame), u: xOf(frame), v: yOf(frame), n: normalOf(frame) };
  const t = model.edgeTable;
  const out: Entity[] = [];
  for (let i = 0; i < Math.min(t.kind.length, MAX_EDGES); i++) {
    if (t.seam[i]) continue;
    const points: number[] = [];
    for (let s = t.segStart[i]; s < t.segStart[i] + t.segCount[i]; s++) {
      if (points.length === 0) points.push(...model.edges.subarray(s * 6, s * 6 + 3));
      points.push(...model.edges.subarray(s * 6 + 3, s * 6 + 6));
    }
    const round = t.kind[i] === EDGE_CIRCLE || t.kind[i] === EDGE_ARC;
    const kind = t.kind[i] === EDGE_LINE ? "line" : t.kind[i] === EDGE_CIRCLE ? "circle" : t.kind[i] === EDGE_ARC ? "arc" : "curve";
    out.push(...projectEdge(basis, { kind, points, ...(round ? { center: vec3At(t.center, i), radius: t.radius[i], normal: vec3At(t.normal, i) } : {}) }));
  }
  return out;
}

/** From where to where an extrusion is previewed, along the normal; null where only the engine can tell. */
export function extrudeSpan({ end, symmetric, flip, depth }: { end: string; symmetric: boolean; flip: boolean; depth: number | null }, frame: PlaneFrame, bounds: Box | null): [number, number] | null {
  if (end === "blind") return depth === null ? null : symmetric ? [-Math.abs(depth) / 2, Math.abs(depth) / 2] : [Math.min(0, flip ? -depth : depth), Math.max(0, flip ? -depth : depth)];
  if (end !== "all" || !bounds) return null;
  const n = normalOf(frame);
  const at = (k: number): number => ontoPlane(frame, n.map((v, i) => (v * k > 0 ? bounds.max[i] : bounds.min[i])) as Vec3).height;
  const [behind, ahead] = [Math.min(0, at(-1)), Math.max(0, at(1))];
  const span: [number, number] = symmetric ? [behind, ahead] : flip ? [behind, 0] : [0, ahead];
  return span[1] - span[0] < 1e-4 ? null : span;
}
