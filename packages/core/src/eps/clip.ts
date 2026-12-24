/**
 * Clipping for the EPS and PDF importers. Both keep a {@link Clip} in their graphics state (page points, y up) and ask
 * a {@link Clipper} what is left of a path: strokes are cut where they cross the clip boundary (exact line and Bézier
 * pieces, through `intersect.ts`), filled regions are intersected with it (the planar faces of `hatch/boundary.ts`, as
 * trim-hatch does). Rectangular clips - nearly all of them - are only a box, so art inside or outside one costs
 * nothing.
 *
 * Imported files are hostile until proven otherwise: a work budget covers all clipping of one import, and a shape that
 * would exceed it (or the size limits of one region operation) is kept whole and counted in `uncropped`.
 */
import type { Entity, HatchEdge, HatchLoop } from "../entities";
import type { Point } from "../geometry";
import { boundaryRegions } from "../hatch/boundary";
import { loopPolygon } from "../hatch/loops";
import { intersectCurves, type XCurve } from "../intersect";
import type { PSeg, SubPath, ToWorld } from "./paint";

export interface ClipBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface ClipPath {
  subs: SubPath[];
  evenOdd: boolean;
  rings: Point[][];
  /** Total ring points: what one inside test costs. */
  size: number;
}

export interface Clip {
  /** Bounds of the visible area (every clip so far). */
  box: ClipBox;
  /** The intersection of the rectangular clips; null when there was none. */
  rect: ClipBox | null;
  /** The other clip paths; the visible area is `rect` and all of them. */
  paths: readonly ClipPath[];
  /** A clip that cannot be followed (text used as a clip): painting "the whole clip area" is meaningless under it. */
  unknown?: boolean;
}

/** Points this close to the clip boundary count as on it: files round clip and art separately. */
const TOL = 0.05;
const FLAT = 0.01;
/** Work units (box tests, ring points looked at) one import may spend on clipping: a second or two. */
const WORK = 200_000_000;
const MAX_CLIP_PATHS = 16;
const MAX_REGION_SEGS = 8000;
const MAX_REGION_CROSSINGS = 2000;
const MAX_REGION_RINGS = 1000;

const emptyBox = (): ClipBox => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
const grow = (b: ClipBox, x: number, y: number): void => {
  if (x < b.x0) b.x0 = x;
  if (y < b.y0) b.y0 = y;
  if (x > b.x1) b.x1 = x;
  if (y > b.y1) b.y1 = y;
};
const meet = (a: ClipBox, b: ClipBox): ClipBox => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const holds = (outer: ClipBox, inner: ClipBox): boolean => inner.x0 >= outer.x0 - TOL && inner.y0 >= outer.y0 - TOL && inner.x1 <= outer.x1 + TOL && inner.y1 <= outer.y1 + TOL;
const apart = (a: ClipBox, b: ClipBox): boolean => !(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1);

const segBox = (x: number, y: number, s: PSeg): ClipBox => {
  const b = emptyBox();
  grow(b, x, y);
  if (s.k === "C") {
    grow(b, s.x1, s.y1);
    grow(b, s.x2, s.y2);
    grow(b, s.x3, s.y3);
  } else grow(b, s.x, s.y);
  return b;
};
const endOf = (s: PSeg): Point => (s.k === "L" ? { x: s.x, y: s.y } : { x: s.x3, y: s.y3 });

/** Bounds of the control polygon. */
export function subPathsBox(subs: readonly SubPath[]): ClipBox {
  const b = emptyBox();
  for (const sp of subs) {
    grow(b, sp.x0, sp.y0);
    for (const s of sp.segs) {
      if (s.k === "C") {
        grow(b, s.x1, s.y1);
        grow(b, s.x2, s.y2);
      }
      const e = endOf(s);
      grow(b, e.x, e.y);
    }
  }
  return b;
}

export function rectSubPath(b: ClipBox): SubPath {
  return { x0: b.x0, y0: b.y0, segs: [{ k: "L", x: b.x1, y: b.y0 }, { k: "L", x: b.x1, y: b.y1 }, { k: "L", x: b.x0, y: b.y1 }], closed: true };
}

function bezierAt(p: Point, s: Extract<PSeg, { k: "C" }>, t: number): Point {
  const u = 1 - t;
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: a * p.x + b * s.x1 + c * s.x2 + d * s.x3, y: a * p.y + b * s.y1 + c * s.y2 + d * s.y3 };
}

function flatten(sp: SubPath): Point[] {
  let cur: Point = { x: sp.x0, y: sp.y0 };
  const out: Point[] = [cur];
  for (const s of sp.segs) {
    if (s.k === "C") {
      const dev = Math.max(Math.hypot(cur.x - 2 * s.x1 + s.x2, cur.y - 2 * s.y1 + s.y2), Math.hypot(s.x1 - 2 * s.x2 + s.x3, s.y1 - 2 * s.y2 + s.y3));
      const n = Math.min(64, Math.max(1, Math.ceil(Math.sqrt((0.75 * dev) / FLAT))));
      for (let k = 1; k < n; k++) out.push(bezierAt(cur, s, k / n));
    }
    cur = endOf(s);
    out.push(cur);
  }
  if (out.length > 1 && Math.hypot(cur.x - sp.x0, cur.y - sp.y0) < 1e-9) out.pop();
  return out;
}

/** The box of an axis-aligned rectangle path, else null. */
function asRect(subs: readonly SubPath[]): ClipBox | null {
  if (subs.length !== 1 || subs[0]!.segs.some((s) => s.k !== "L")) return null;
  const p = flatten(subs[0]!).filter((q, i, a) => i === 0 || Math.hypot(q.x - a[i - 1]!.x, q.y - a[i - 1]!.y) > 1e-9);
  if (p.length !== 4) return null;
  const eq = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  const [a, b, c, d] = p as [Point, Point, Point, Point];
  const ok = (eq(a.y, b.y) && eq(b.x, c.x) && eq(c.y, d.y) && eq(d.x, a.x)) || (eq(a.x, b.x) && eq(b.y, c.y) && eq(c.x, d.x) && eq(d.y, a.y));
  return ok ? subPathsBox(subs) : null;
}

/** Winding number and even-odd parity in one walk. */
function isInside(rings: readonly Point[][], evenOdd: boolean, x: number, y: number): boolean {
  let w = 0;
  let odd = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[j]!;
      const b = r[i]!;
      if (a.y > y === b.y > y) continue;
      if (x < a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)) {
        odd = !odd;
        w += b.y > a.y ? 1 : -1;
      }
    }
  }
  return evenOdd ? odd : w !== 0;
}

function nearRings(rings: readonly Point[][], x: number, y: number, tol: number): boolean {
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const a = r[j]!;
      const b = r[i]!;
      if (Math.min(a.x, b.x) > x + tol || Math.max(a.x, b.x) < x - tol || Math.min(a.y, b.y) > y + tol || Math.max(a.y, b.y) < y - tol) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2));
      if (Math.hypot(x - a.x - t * dx, y - a.y - t * dy) <= tol) return true;
    }
  }
  return false;
}

/** 1 inside, -1 outside, 0 on the boundary (within {@link TOL}). */
function sideOf(clip: Clip, x: number, y: number): -1 | 0 | 1 {
  let side: 0 | 1 = 1;
  const r = clip.rect;
  if (r) {
    const d = Math.min(x - r.x0, r.x1 - x, y - r.y0, r.y1 - y);
    if (d < -TOL) return -1;
    if (d <= TOL) side = 0;
  }
  for (const p of clip.paths) {
    if (nearRings(p.rings, x, y, TOL)) side = 0;
    else if (!isInside(p.rings, p.evenOdd, x, y)) return -1;
  }
  return side;
}

/** A point well inside the area between the rings (even-odd), or null for a sliver. */
function pointInside(rings: readonly Point[][]): Point | null {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const r of rings) for (const p of r) {
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  let best: Point | null = null;
  let width = 1e-9;
  for (const f of [0.5, 0.37, 0.63, 0.25, 0.75, 0.13, 0.87, 0.04, 0.96]) {
    const y = minY + (maxY - minY) * f;
    const xs: number[] = [];
    for (const r of rings) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const a = r[j]!;
        const b = r[i]!;
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1]! - xs[i]! > width) {
        width = xs[i + 1]! - xs[i]!;
        best = { x: (xs[i]! + xs[i + 1]!) / 2, y };
      }
    }
  }
  return best;
}

const curveOf = (p: Point, s: PSeg): XCurve =>
  s.k === "L"
    ? { kind: "segment", a: p, b: { x: s.x, y: s.y } }
    : { kind: "nurbs", s: { degree: 3, controlPoints: [p, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }, { x: s.x3, y: s.y3 }], knots: [0, 0, 0, 0, 1, 1, 1, 1] } };

/** The piece of a segment between two parameters (de Casteljau, exact). */
function subSeg(p: Point, s: PSeg, t0: number, t1: number): { from: Point; seg: PSeg } {
  if (s.k === "L") {
    const at = (t: number): Point => ({ x: p.x + (s.x - p.x) * t, y: p.y + (s.y - p.y) * t });
    const e = t1 === 1 ? { x: s.x, y: s.y } : at(t1);
    return { from: t0 === 0 ? p : at(t0), seg: { k: "L", ...e } };
  }
  const c = [p, { x: s.x1, y: s.y1 }, { x: s.x2, y: s.y2 }, { x: s.x3, y: s.y3 }];
  // The blossom: control point i of the piece takes `i` of its three arguments from t1.
  const blossom = (a: number, b: number, d: number): Point => {
    let q = c;
    for (const t of [a, b, d]) q = q.slice(1).map((r, i) => ({ x: q[i]!.x + (r.x - q[i]!.x) * t, y: q[i]!.y + (r.y - q[i]!.y) * t }));
    return q[0]!;
  };
  const q1 = blossom(t0, t0, t1);
  const q2 = blossom(t0, t1, t1);
  const q3 = t1 === 1 ? c[3]! : blossom(t1, t1, t1);
  return { from: t0 === 0 ? p : blossom(t0, t0, t0), seg: { k: "C", x1: q1.x, y1: q1.y, x2: q2.x, y2: q2.y, x3: q3.x, y3: q3.y } };
}

interface ClipEdge {
  curve: XCurve;
  box: ClipBox;
  curved: boolean;
}

/** What is left of a filled region: all of it, nothing, all of it because it could not be cropped, or new loops (world mm). */
export type FillResult = "all" | "none" | "uncropped" | HatchLoop[];

export class Clipper {
  /** Shapes kept whole although a clip cuts them. */
  uncropped = 0;
  private work = WORK;
  private edges = new WeakMap<Clip, ClipEdge[]>();

  private spend(n: number): boolean {
    this.work -= n;
    return this.work > 0;
  }

  /** The clip after `subs` was added to it; `subs` without any segment leave it alone. */
  add(clip: Clip | null, subs: readonly SubPath[], evenOdd: boolean): Clip | null {
    if (!subs.length) return clip;
    const box = subPathsBox(subs);
    const next = clip ? meet(clip.box, box) : box;
    const rect = asRect(subs);
    if (rect) {
      if (clip && holds(rect, clip.box)) return clip;
      return { ...clip, box: next, rect: clip?.rect ? meet(clip.rect, rect) : rect, paths: clip?.paths ?? [] };
    }
    const rings = subs.map(flatten);
    const size = rings.reduce((n, r) => n + r.length, 0);
    this.spend(size);
    const same = clip?.paths.some((p) => p.size === size && p.evenOdd === evenOdd && p.rings.every((r, i) => r.length === rings[i]?.length && r.every((q, k) => Math.hypot(q.x - rings[i]![k]!.x, q.y - rings[i]![k]!.y) < 1e-6)));
    if (same) return clip;
    const paths = clip?.paths ?? [];
    // A pile of nested clip paths: past the cap only their bounds still crop.
    if (paths.length >= MAX_CLIP_PATHS) return { ...clip!, box: next, rect: clip!.rect ? meet(clip!.rect, box) : box };
    return { ...clip, box: next, rect: clip?.rect ?? null, paths: [...paths, { subs: [...subs], evenOdd, rings, size }] };
  }

  /** Whether something with these bounds is certainly invisible. */
  hides(clip: Clip | null, box: ClipBox): boolean {
    return !!clip && this.outside(clip, box);
  }

  private outside(clip: Clip, b: ClipBox): boolean {
    if (!(clip.box.x1 > clip.box.x0 && clip.box.y1 > clip.box.y0)) return true;
    // A horizontal or vertical line has a box without area: give it some.
    return apart({ x0: b.x0 - 1e-6, y0: b.y0 - 1e-6, x1: b.x1 + 1e-6, y1: b.y1 + 1e-6 }, clip.box);
  }

  /** Whether `box` needs no closer look: every clip is a rectangle and holds it. */
  private covered(clip: Clip, box: ClipBox): boolean {
    return clip.paths.length === 0 && (!clip.rect || holds(clip.rect, box));
  }

  private edgesOf(clip: Clip): ClipEdge[] {
    const hit = this.edges.get(clip);
    if (hit) return hit;
    const out: ClipEdge[] = [];
    const pathBox = clip.paths.length ? clip.paths.map((p) => subPathsBox(p.subs)).reduce(meet) : null;
    const subs = clip.paths.flatMap((p) => p.subs);
    if (clip.rect && !(pathBox && holds(clip.rect, pathBox))) subs.push(rectSubPath(clip.rect));
    for (const sp of subs) {
      let cur: Point = { x: sp.x0, y: sp.y0 };
      const add = (s: PSeg) => {
        const e = endOf(s);
        if (s.k === "C" || Math.hypot(e.x - cur.x, e.y - cur.y) > 1e-9) out.push({ curve: curveOf(cur, s), box: segBox(cur.x, cur.y, s), curved: s.k === "C" });
        cur = e;
      };
      sp.segs.forEach(add);
      add({ k: "L", x: sp.x0, y: sp.y0 });
    }
    this.edges.set(clip, out);
    return out;
  }

  /** The visible parts of stroked paths. Paths the clip leaves alone come back as the same objects. */
  strokes(subs: SubPath[], clip: Clip | null): SubPath[] {
    if (!clip) return subs;
    return subs.flatMap((sp) => {
      const box = subPathsBox([sp]);
      if (this.outside(clip, box)) return [];
      if (this.covered(clip, box)) return [sp];
      return this.stroke(sp, clip);
    });
  }

  private stroke(sp: SubPath, clip: Clip): SubPath[] {
    if (this.work <= 0) {
      this.uncropped++;
      return [sp];
    }
    const edges = this.edgesOf(clip);
    const ringSize = clip.paths.reduce((n, p) => n + p.size, 4);
    const segs = [...sp.segs];
    const last = segs.length ? endOf(segs[segs.length - 1]!) : { x: sp.x0, y: sp.y0 };
    if (sp.closed && Math.hypot(last.x - sp.x0, last.y - sp.y0) > 1e-9) segs.push({ k: "L", x: sp.x0, y: sp.y0 });

    const out: SubPath[] = [];
    let run: SubPath | null = null;
    let first = true;
    let startsVisible = false;
    let hidden = false;
    let side: -1 | 0 | 1 = 0;
    let cur: Point = { x: sp.x0, y: sp.y0 };
    for (const s of segs) {
      const box = segBox(cur.x, cur.y, s);
      const cuts: number[] = [];
      let kept: [number, number][] = [];
      if (this.outside(clip, box)) side = -1;
      else if (this.covered(clip, box)) {
        side = 1;
        kept = [[0, 1]];
      } else {
        let cost = edges.length;
        const curve = curveOf(cur, s);
        for (const e of edges) {
          if (e.box.x0 > box.x1 + TOL || e.box.x1 < box.x0 - TOL || e.box.y0 > box.y1 + TOL || e.box.y1 < box.y0 - TOL) continue;
          cost += e.curved || s.k === "C" ? 3000 : 60;
          for (const h of intersectCurves(curve, e.curve)) cuts.push(h.t1);
        }
        const touched = cuts.length > 0;
        cuts.push(0, 1);
        cuts.sort((a, b) => a - b);
        const ts = cuts.filter((t, i) => i === 0 || t - cuts[i - 1]! > 1e-9);
        for (let i = 0; i + 1 < ts.length; i++) {
          if (touched || side === 0) {
            // Cut at every crossing, a piece lies on one side only; a sample may still sit on the boundary, then look further.
            side = 0;
            for (const f of [0.5, 0.25, 0.75, 0.1, 0.9]) {
              const t = ts[i]! + (ts[i + 1]! - ts[i]!) * f;
              const q = s.k === "C" ? bezierAt(cur, s, t) : { x: cur.x + (s.x - cur.x) * t, y: cur.y + (s.y - cur.y) * t };
              side = sideOf(clip, q.x, q.y);
              cost += ringSize;
              if (side !== 0) break;
            }
          }
          if (side < 0) continue;
          const prev = kept[kept.length - 1];
          if (prev && prev[1] === ts[i]) prev[1] = ts[i + 1]!;
          else kept.push([ts[i]!, ts[i + 1]!]);
        }
        if (!this.spend(cost)) {
          this.uncropped++;
          return [sp];
        }
      }
      if (!kept.length || kept[0]![0] > 0) run = null;
      if (first) startsVisible = kept.length > 0 && kept[0]![0] === 0;
      first = false;
      kept.forEach(([t0, t1], i) => {
        if (i > 0) run = null;
        const whole = t0 === 0 && t1 === 1;
        const piece = whole ? { from: cur, seg: s } : subSeg(cur, s, t0, t1);
        if (!run) {
          run = { x0: piece.from.x, y0: piece.from.y, segs: [], closed: false };
          out.push(run);
        }
        run.segs.push(piece.seg);
        if (t1 < 1) run = null;
      });
      if (kept.length !== 1 || kept[0]![0] !== 0 || kept[0]![1] !== 1) hidden = true;
      cur = endOf(s);
    }
    if (!hidden) return [sp];
    // A closed path visible across its start point: the last run flows into the first.
    if (sp.closed && startsVisible && run && out.length > 1) {
      const head = out.shift()!;
      (run as SubPath).segs.push(...head.segs);
    }
    return out;
  }

  /** The visible part of a filled (even-odd) path; new loops come back in world coordinates through `tf`. */
  fill(subs: readonly SubPath[], clip: Clip | null, tf: ToWorld): FillResult {
    if (!clip) return "all";
    const box = subPathsBox(subs);
    if (this.outside(clip, box)) return "none";
    if (this.covered(clip, box)) return "all";
    const art = subs.map(flatten);
    const size = art.reduce((n, r) => n + r.length, 0);
    const clipRings = [...clip.paths.flatMap((p) => p.rings), ...(clip.rect ? [flatten(rectSubPath(clip.rect))] : [])];
    const clipSize = clipRings.reduce((n, r) => n + r.length, 0);
    const fail = (): FillResult => {
      this.uncropped++;
      return "uncropped";
    };
    if (size + clipSize > MAX_REGION_SEGS || art.length + clipRings.length > MAX_REGION_RINGS || !this.spend((size + clipSize) * (size + clipSize))) return fail();

    // Is there anything to cut? Look at the art's vertices and edge midpoints, and at clip corners inside the art.
    let anyIn = false;
    let anyOut = false;
    for (const r of art) {
      r.forEach((p, i) => {
        const q = r[(i + 1) % r.length]!;
        for (const [x, y] of [[p.x, p.y], [(p.x + q.x) / 2, (p.y + q.y) / 2]] as const) {
          const side = sideOf(clip, x, y);
          if (side > 0) anyIn = true;
          else if (side < 0) anyOut = true;
        }
      });
    }
    const crossings = countCrossings(art, clipRings, MAX_REGION_CROSSINGS);
    const cornerInArt = clipRings.some((r) => r.some((p) => isInside(art, true, p.x, p.y) && !nearRings(art, p.x, p.y, TOL)));
    if (!crossings && !cornerInArt) {
      if (!anyOut) return "all";
      if (!anyIn) return "none";
    }
    const own = countCrossings(art, art, MAX_REGION_CROSSINGS) + countCrossings(clipRings, clipRings, MAX_REGION_CROSSINGS);
    if (crossings + own > MAX_REGION_CROSSINGS) return fail();

    const ents: Entity[] = [];
    const addPath = (sp: SubPath) => {
      let cur = tf(sp.x0, sp.y0);
      const start = cur;
      const line = (b: Point) => {
        if (Math.hypot(b.x - cur.x, b.y - cur.y) > 1e-7) ents.push({ id: `c${ents.length}`, type: "line", a: cur, b });
        cur = b;
      };
      for (const s of sp.segs) {
        if (s.k === "L") line(tf(s.x, s.y));
        else {
          const e = tf(s.x3, s.y3);
          ents.push({ id: `c${ents.length}`, type: "spline", degree: 3, controlPoints: [cur, tf(s.x1, s.y1), tf(s.x2, s.y2), e], knots: [0, 0, 0, 0, 1, 1, 1, 1], closed: false });
          cur = e;
        }
      }
      line(start);
    };
    subs.forEach(addPath);
    clip.paths.forEach((p) => p.subs.forEach(addPath));
    if (clip.rect) addPath(rectSubPath(clip.rect));
    const regions = boundaryRegions(ents, { tol: 0.005, maxSegments: MAX_REGION_SEGS * 2 });
    if (!regions) return fail();
    const world = (r: Point[]) => r.map((p) => tf(p.x, p.y));
    const artW = art.map(world);
    const pathsW = clip.paths.map((p) => ({ rings: p.rings.map(world), evenOdd: p.evenOdd }));
    const rectW = clip.rect ? [world(flatten(rectSubPath(clip.rect)))] : null;
    const loops: HatchLoop[] = [];
    for (const region of regions) {
      const q = pointInside([region.polygon, ...region.result.loops.slice(1).map((l) => loopPolygon(l, 0.005))]);
      if (!q || !isInside(artW, true, q.x, q.y) || (rectW && !isInside(rectW, true, q.x, q.y)) || !pathsW.every((p) => isInside(p.rings, p.evenOdd, q.x, q.y))) continue;
      loops.push(...region.result.loops.map((l) => ({ edges: tidy(l.edges) })));
    }
    return loops.length ? loops : "none";
  }
}

/** Joins the collinear line pieces a cut spline or a touched edge leaves behind. */
function tidy(edges: HatchEdge[]): HatchEdge[] {
  const out: HatchEdge[] = [];
  const joins = (p: HatchEdge | undefined, e: HatchEdge): boolean => {
    if (p?.type !== "line" || e.type !== "line" || p.b.x !== e.a.x || p.b.y !== e.a.y) return false;
    const [ux, uy, vx, vy] = [p.b.x - p.a.x, p.b.y - p.a.y, e.b.x - e.a.x, e.b.y - e.a.y];
    const l = Math.hypot(ux + vx, uy + vy);
    return ux * vx + uy * vy > 0 && Math.abs(ux * vy - uy * vx) < 1e-7 * l;
  };
  for (const e of edges) {
    const p = out[out.length - 1];
    if (e.type === "line" && p?.type === "line" && joins(p, e)) out[out.length - 1] = { type: "line", a: p.a, b: e.b };
    else out.push(e);
  }
  const [head, tail] = [out[0], out[out.length - 1]];
  if (out.length > 3 && head?.type === "line" && tail?.type === "line" && joins(tail, head)) {
    out[0] = { type: "line", a: tail.a, b: head.b };
    out.pop();
  }
  return out;
}

/** Proper crossings (both ends clearly on either side) between two ring sets, or within one; stops counting past `limit`. */
function countCrossings(as: readonly Point[][], bs: readonly Point[][], limit: number): number {
  const segs = (rs: readonly Point[][]) => rs.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]!] as const));
  const A = segs(as);
  const same = as === bs;
  const B = same ? A : segs(bs);
  const eps = same ? 1e-9 : TOL;
  let n = 0;
  for (let i = 0; i < A.length; i++) {
    const [a, b] = A[i]!;
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    for (let j = same ? i + 1 : 0; j < B.length; j++) {
      const [c, d] = B[j]!;
      if ((c.x < x0 && d.x < x0) || (c.x > x1 && d.x > x1) || (c.y < y0 && d.y < y0) || (c.y > y1 && d.y > y1)) continue;
      const lab = Math.hypot(b.x - a.x, b.y - a.y);
      const lcd = Math.hypot(d.x - c.x, d.y - c.y);
      if (lab < 1e-12 || lcd < 1e-12) continue;
      const side = (p: Point, q: Point, l: number, r: Point) => ((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)) / l;
      const s1 = side(a, b, lab, c), s2 = side(a, b, lab, d), s3 = side(c, d, lcd, a), s4 = side(c, d, lcd, b);
      if (s1 * s2 < 0 && s3 * s4 < 0 && Math.min(Math.abs(s3), Math.abs(s4)) > eps && ++n > limit) return n;
    }
  }
  return n;
}
