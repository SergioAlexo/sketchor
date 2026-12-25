import type { HatchEntity } from "../entities";
import type { Point } from "../geometry";
import { hatchFillForDisplay, paintFamilies, type HatchFill } from "../hatch/fillLines";
import { hatchPolygons, paintedPolygons } from "../hatch/loops";
import type { Bounds } from "../dxf";
import { FLAG_AREA_BOTTOM, FLAG_AREA_TOP, FLAG_DOT, FLAG_PATTERN, TINT_BELOW_PX, type Writer } from "./strokeWriter";

/**
 * Hatches as instances of the GPU stroke layer: what `drawHatchEntity` paints, decided once instead of per frame. A
 * pattern is its lines and dots plus the area they become a tint of when zoomed out; the shader shows one or the other.
 * An area is boxes that know the polygon edges around them, so the shader finds inside and outside, and the
 * antialiased border, per pixel: no triangles and no seams.
 */

/** `part` of a hatch's instances: in the entity's colour, or in the hatch's own (its solid fill or background). */
export const HATCH_PART_ENTITY = 0;
export const HATCH_PART_PAINT = 1;

/** An outline with more edges than this is left to the canvas. */
const MAX_EDGES = 4096;
/** Strokes of all hatches together (36 bytes each on the GPU); the rest go to the canvas. */
export const MAX_HATCH_STROKES = 1_500_000;
/** Horizontal slices of one area, so that a pixel only looks at the edges near it. */
const MAX_BANDS = 64;
/** Outlines smaller than this many pixels on screen would no longer be exact in 32-bit floats when the area is larger. */
const MAX_AREA_PX = 4e5;

export interface HatchStrokes {
  fill: HatchFill | null;
  /** The painted area, for the even-odd rule. */
  polygons: Point[][];
  /** How many strokes it stands for. */
  weight: number;
  maxScale: number;
}

const cache = new WeakMap<HatchEntity, { tol: number; made: HatchStrokes | null }>();

/** How the GPU draws `h`; null = the canvas has to, "pending" = it does until the pattern's worker has answered. */
export function hatchStrokes(h: HatchEntity, tol: number, curveScale: number, faded: boolean): HatchStrokes | null | "pending" {
  const p = h.paint;
  // Lines of two families cross, and a crossing painted twice shows once they are see-through.
  if (h.boundaryLost || p.kind === "gradient" || ((faded || (h.transparency ?? 0) > 0) && (paintFamilies(p)?.length ?? 0) > 1)) return null;
  const fill = p.kind === "pattern" ? hatchFillForDisplay(h) : null;
  if (fill && "pending" in fill) return "pending";
  const hit = cache.get(h);
  if (hit?.tol === tol) return hit.made;
  const made = make(h, fill, tol, curveScale);
  cache.set(h, { tol, made });
  return made;
}

function make(h: HatchEntity, fill: HatchFill | null, tol: number, curveScale: number): HatchStrokes | null {
  if (fill?.unknownPattern || (fill && !fill.truncated && fill.segments.length + fill.dots.length === 0)) return null;
  // Where only the tint needs the area, it is only ever seen from far off.
  const nearest = fill && !fill.truncated && !h.backgroundColor ? TINT_BELOW_PX / fill.minSpacing : Infinity;
  const polygons = paintedPolygons(h, Math.max(tol, 0.1 / nearest));
  let edges = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of polygons) {
    edges += poly.length;
    for (const q of poly) {
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
  }
  const extent = Math.max(maxX - minX, maxY - minY);
  if (edges === 0 || edges > MAX_EDGES || !(extent > 0) || !Number.isFinite(extent) || hatchPolygons(h, tol).length === 0) return null;
  const curved = h.loops.some((l) => l.edges.some((e) => e.type !== "line"));
  const areaScale = Math.min(MAX_AREA_PX / extent, curved ? curveScale : Infinity);
  return { fill, polygons, weight: 1 + (fill ? fill.segments.length / 4 + fill.dots.length / 2 : 0), maxScale: nearest > areaScale ? areaScale : Infinity };
}

/** More strokes than this get chunks of their own, so the ones off screen can be skipped. */
const OWN_CHUNKS = 256;

export function writeHatch(w: Writer, h: HatchEntity, s: HatchStrokes, bounds: Bounds): void {
  const { fill, polygons } = s;
  w.maxScale = Math.min(w.maxScale, s.maxScale);
  // Without length: only there to be the speck of a hatch that is tiny on screen, where and in the colour the canvas puts it.
  w.ownerPart = HATCH_PART_ENTITY;
  const mid = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  w.segment(mid, mid, FLAG_PATTERN, 0, 0, 0);
  if (!fill || h.backgroundColor) {
    w.ownerPart = HATCH_PART_PAINT;
    writeArea(w, polygons, null);
    w.ownerPart = HATCH_PART_ENTITY;
  }
  if (!fill) return;
  writeArea(w, polygons, fill);
  if (fill.truncated) return;
  const { segments: q, dots: d, minSpacing } = fill;
  const own = q.length / 4 + d.length / 2 > OWN_CHUNKS;
  const box = w.box;
  if (own) w.cut();
  w.minScale = own ? TINT_BELOW_PX / minSpacing / 1.001 : 0;
  for (let i = 0; i < q.length; i += 4) {
    if (own) w.box = { minX: Math.min(q[i], q[i + 2]), maxX: Math.max(q[i], q[i + 2]), minY: Math.min(q[i + 1], q[i + 3]), maxY: Math.max(q[i + 1], q[i + 3]) };
    w.segment({ x: q[i], y: q[i + 1] }, { x: q[i + 2], y: q[i + 3] }, FLAG_PATTERN, minSpacing, 0, 0);
  }
  for (let i = 0; i < d.length; i += 2) {
    const at = { x: d[i], y: d[i + 1] };
    if (own) w.box = { minX: at.x, maxX: at.x, minY: at.y, maxY: at.y };
    w.segment(at, at, FLAG_PATTERN | FLAG_DOT, minSpacing, 0, 0);
  }
  w.box = box;
  w.minScale = 0;
  if (own) w.cut();
}

const asFloat = new Float32Array(1);
const asInt = new Int32Array(asFloat.buffer);
const floatBits = (v: number): number => {
  asFloat[0] = v;
  return asInt[0];
};

/**
 * One area. A record is a header (edge count; as floats: the pattern's finest gap or -1 for a plain fill, its ink per
 * area, and the slice height the box is for, see below) and then its edges, both ends each.
 *
 * With many edges it is written twice: sliced, and whole for when the slices are thinner than half a pixel (the
 * header's height is then negative). Each slice lists the edges up to one slice away, or the border would show at the cuts.
 */
function writeArea(w: Writer, polygons: readonly Point[][], tint: HatchFill | null): void {
  const edges: [number, number, number, number][] = [];
  let y0 = Infinity, y1 = -Infinity;
  for (const poly of polygons) {
    const u = poly.map((p) => w.toUnits(p));
    u.forEach(([ax, ay], k) => {
      const [bx, by] = u[(k + 1) % u.length];
      if (ax === bx && ay === by) return;
      edges.push([ax, ay, bx, by]);
      y0 = Math.min(y0, ay);
      y1 = Math.max(y1, ay);
    });
  }
  if (edges.length === 0) return;
  const count = edges.length > 12 ? Math.min(MAX_BANDS, Math.ceil(edges.length / 4), y1 - y0) : 1;
  const height = Math.max(1, (y1 - y0) / count);
  const put = (from: number, to: number, reach: number, height: number, flags: number) => {
    const lo = from - reach, hi = to + reach;
    const record = w.edges.length / 4;
    w.edges.push(0, floatBits(tint ? (tint.truncated ? 0 : tint.minSpacing) : -1), floatBits(tint?.inkPerArea ?? 0), floatBits(height));
    let minX = Infinity, maxX = -Infinity;
    for (const e of edges) {
      const [ax, ay, bx, by] = e;
      if (Math.max(ay, by) < lo || Math.min(ay, by) > hi) continue;
      w.edges.push(...e);
      // Where the edge enters and leaves the slice.
      const at = (y: number) => (ay === by ? ax : ax + ((bx - ax) * (Math.min(Math.max(y, Math.min(ay, by)), Math.max(ay, by)) - ay)) / (by - ay));
      const xs = ay === by ? [ax, bx] : [at(lo), at(hi)];
      minX = Math.min(minX, Math.floor(xs[0]), Math.floor(xs[1]));
      maxX = Math.max(maxX, Math.ceil(xs[0]), Math.ceil(xs[1]));
    }
    w.edges[record * 4] = w.edges.length / 4 - record - 1;
    if (minX <= maxX) w.area(minX, from, maxX, to, flags, record);
  };
  if (count > 1) {
    const cut = (k: number) => (k === count ? y1 : y0 + Math.round(k * height));
    for (let k = 0; k < count; k++) put(cut(k), cut(k + 1), Math.ceil(height), height, (k === 0 ? FLAG_AREA_BOTTOM : 0) | (k === count - 1 ? FLAG_AREA_TOP : 0));
  }
  put(y0, y1, 0, count > 1 ? -height : 0, FLAG_AREA_BOTTOM | FLAG_AREA_TOP);
}
