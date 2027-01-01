import type { Entity, EntityId } from "../entities";
import { arcPointAt, arcSweep, dist, type Point } from "../geometry";
import { ellipseSweep, isFullEllipse } from "../ellipse";
import { boundaryRegions, type BoundaryRun } from "../hatch/boundary";
import { closestParam, curveEnd, curveStart, exactPathOf, intersectCurves, pathOf, pointAt, subCurve, type XCurve } from "../intersect";
import { polygonArea } from "../hatch/loops";
import { pointInPolygon } from "../regions";

/**
 * From a sketch to what the modelling engine extrudes (docs/modelling-plan.md, section 1): closed regions whose
 * boundary curves are exact and carry the id of the sketch entity they lie on. Those ids become the names of the
 * part's faces, so they must come from the drawing and never from the order in which things were found.
 *
 * The region search works on flattened curves. It is trusted for *which* pieces bound a region, not for where
 * they meet: meeting points are worked out again on the real curves.
 */

export interface ProfileCurve {
  kind: "line" | "arc" | "circle" | "spline";
  /** line: x1 y1 x2 y2; arc: start, a point on it, end; circle: centre, radius; spline: control points. */
  p: number[];
  /** The sketch entity (`id`, or `id.n` for the n-th segment of a polyline) this lies on. */
  name: string;
  degree?: number;
  /** Distinct knots, with `mults` saying how often each is repeated. */
  knots?: number[];
  mults?: number[];
  weights?: number[];
}

export interface ProfileRegion {
  /** The outer loop first, then the holes; each loop's curves in order, end to end. */
  loops: ProfileCurve[][];
  /** Flattened outline and holes, for drawing and picking. */
  outline: Point[];
  holes: Point[][];
  /** With the holes taken off, mm2. */
  area: number;
  /** A point inside the region (not in a hole), which finds it again after an edit. */
  inside: Point;
  /** How many other regions lie around it: 0 = outermost, 1 = a hole in one... */
  depth: number;
}

const DRAWN = new Set<Entity["type"]>(["line", "arc", "circle", "ellipse", "spline", "polyline"]);

/** Regions of the curves given; empty when nothing is closed, null when the drawing is too large to search. */
export function profileRegions(entities: readonly Entity[], opts: { gapTol?: number } = {}): ProfileRegion[] | null {
  const curves = new Map<EntityId, XCurve>();
  const pieces: Entity[] = [];
  for (const e of entities) {
    if (!DRAWN.has(e.type) || ("construction" in e && e.construction) || (e.type === "line" && e.infinite)) continue;
    const path = exactPathOf(e) ?? pathOf(e);
    if (!path) continue;
    path.curves.forEach((curve, i) => {
      const id = e.type === "polyline" || path.curves.length > 1 ? `${e.id}.${i}` : e.id;
      if (!finite(curve) || dist(pointAt(curve, 0), pointAt(curve, 0.5)) < 1e-7) return;
      curves.set(id, curve);
      pieces.push(pieceEntity(id, curve));
    });
  }
  if (pieces.length === 0) return [];
  const size = extent(pieces);
  const tol = Math.max(1e-4, size * 2e-5);
  const found = boundaryRegions(pieces, { tol, gapTol: opts.gapTol ?? 0 });
  if (found === null) return pieces.length > 1000 ? null : [];

  const out: ProfileRegion[] = [];
  for (const region of found) {
    // The search lists everything lying inside, also what stands inside a hole: that is not a hole of this region.
    const rings = region.result.runs.slice(1).map((runs) => ({ runs, ring: flatten(runs) }));
    const direct = rings.filter((h) => !rings.some((o) => o !== h && Math.abs(polygonArea(o.ring)) > Math.abs(polygonArea(h.ring)) && pointInPolygon(h.ring[0], o.ring)));
    const loops = [region.result.runs[0], ...direct.map((h) => h.runs)].map((runs) => exactLoop(runs, curves, tol));
    if (loops.some((l) => l === null)) continue;
    const holes = direct.map((h) => h.ring);
    const inside = insidePoint(region.polygon, holes);
    if (!inside) continue;
    const area = Math.abs(polygonArea(region.polygon)) - holes.reduce((s, h) => s + Math.abs(polygonArea(h)), 0);
    out.push({ loops: loops as ProfileCurve[][], outline: region.polygon, holes, area, inside, depth: 0 });
  }
  const gross = out.map((r) => Math.abs(polygonArea(r.outline)));
  out.forEach((r, i) => {
    r.depth = out.filter((o, j) => j !== i && gross[j] > gross[i] && pointInPolygon(r.inside, o.outline)).length;
  });
  return out;
}

/** What "the whole sketch" means: shapes inside shapes are holes, and what lies inside a hole is solid again. */
export function solidByDefault(region: ProfileRegion): boolean {
  return region.depth % 2 === 0;
}

/* ------------------------------ exact loops ------------------------------ */

function exactLoop(runs: BoundaryRun[], curves: Map<EntityId, XCurve>, tol: number): ProfileCurve[] | null {
  if (runs.length === 0) return null;
  if (runs.length === 1) {
    const source = runs[0].source;
    const curve = source === null ? undefined : curves.get(source);
    if (!curve || source === null) return null;
    // One curve closed on itself, or one that crosses itself: only the first is a whole curve.
    if (dist(curveStart(curve), curveEnd(curve)) > 1e-6) return polygonLoop(runs[0].points, source);
    return wholeCurve(curve, source);
  }
  const n = runs.length;
  const joints = runs.map((run, i) => joint(run.points[0], curveOf(runs[(i + n - 1) % n], curves), curveOf(run, curves), tol));
  const loop: ProfileCurve[] = [];
  for (let i = 0; i < n; i++) {
    const a = joints[i];
    const b = joints[(i + 1) % n];
    const curve = curveOf(runs[i], curves);
    if (dist(a, b) < 1e-7 && runs[i].points.length < 3) continue;
    const name = runs[i].source ?? "gap";
    if (!curve || curve.kind === "segment") loop.push({ kind: "line", p: [a.x, a.y, b.x, b.y], name });
    else {
      const piece = stretch(curve, a, b, runs[i].points);
      if (!piece) return null;
      loop.push(...toProfile(piece, name, a, b));
    }
  }
  return loop.length > 0 ? loop : null;
}

const curveOf = (run: BoundaryRun, curves: Map<EntityId, XCurve>): XCurve | null => (run.source === null ? null : curves.get(run.source) ?? null);

/** Where two neighbours really meet, near the point the search found. */
function joint(near: Point, before: XCurve | null, after: XCurve | null, tol: number): Point {
  const ends = [before, after].flatMap((c) => (c ? [curveStart(c), curveEnd(c)] : []));
  const end = nearest(ends, near);
  if (end && dist(end, near) < 1e-6) return end;
  if (before && after) {
    const hit = nearest(intersectCurves(before, after).map((h) => h.point), near);
    if (hit && dist(hit, near) < 50 * tol) return hit;
  }
  if (end && dist(end, near) < 2 * tol) return end;
  const on = before && before.kind !== "segment" ? before : after;
  return on ? closestParam(on, near).point : near;
}

function nearest(points: Point[], to: Point): Point | null {
  let best: Point | null = null;
  for (const p of points) if (!best || dist(p, to) < dist(best, to)) best = p;
  return best;
}

/** The part of `curve` from `a` to `b` that the search walked along. */
function stretch(curve: XCurve, a: Point, b: Point, walked: Point[]): XCurve | null {
  const ta = closestParam(curve, a).t;
  const tb = closestParam(curve, b).t;
  const middle = walked.length > 2 ? walked[Math.floor(walked.length / 2)] : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const closed = dist(curveStart(curve), curveEnd(curve)) < 1e-6;
  const between = (t0: number, t1: number): XCurve[] => (Math.abs(t1 - t0) < 1e-12 ? [] : [subCurve(curve, t0, t1)]);
  const choices: XCurve[][] = [between(Math.min(ta, tb), Math.max(ta, tb))];
  if (closed) {
    // Round through the seam: two pieces, unless an end lies on the seam itself.
    choices.push([...between(Math.max(ta, tb), 1), ...between(0, Math.min(ta, tb))]);
  }
  let best: XCurve[] | null = null;
  let bestD = Infinity;
  for (const c of choices) {
    if (c.length === 0) continue;
    const d = Math.min(...c.map((x) => closestParam(x, middle).distance));
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  if (!best) return null;
  return best.length === 1 ? best[0] : joined(best);
}

function joined(parts: XCurve[]): XCurve | null {
  const [p, q] = parts;
  if (p.kind === "arc" && q.kind === "arc") return { ...p, endAngle: q.endAngle, full: false };
  if (p.kind === "ellipse" && q.kind === "ellipse") return { kind: "ellipse", e: { ...p.e, end: p.e.end + ellipseSweep(q.e) } };
  if (p.kind === "nurbs" && q.kind === "nurbs") return { kind: "nurbs", s: nurbsChain(p.s, q.s) };
  return null;
}

/** Two clamped curves of one degree, end to end, as one. Positions are exact; the parameter runs on from the first to the second. */
function nurbsChain(a: Extract<XCurve, { kind: "nurbs" }>["s"], b: typeof a): typeof a {
  const shift = a.knots[a.knots.length - 1] - b.knots[0];
  const wa = a.weights ?? a.controlPoints.map(() => 1);
  const wb = b.weights ?? b.controlPoints.map(() => 1);
  const scale = wa[wa.length - 1] / wb[0];
  return {
    degree: a.degree,
    controlPoints: [...a.controlPoints, ...b.controlPoints.slice(1)],
    weights: [...wa, ...wb.slice(1).map((w) => w * scale)],
    knots: [...a.knots.slice(0, -1), ...b.knots.slice(b.degree + 1).map((k) => k + shift)],
  };
}

function wholeCurve(curve: XCurve, name: string): ProfileCurve[] | null {
  if (curve.kind === "arc") return [{ kind: "circle", p: [curve.center.x, curve.center.y, curve.radius], name }];
  if (curve.kind === "segment") return null;
  const at = curveStart(curve);
  return toProfile(curve, name, at, at);
}

function polygonLoop(points: Point[], name: string): ProfileCurve[] | null {
  const ring = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-7);
  if (ring.length > 1 && dist(ring[0], ring[ring.length - 1]) < 1e-7) ring.pop();
  if (ring.length < 3) return null;
  return ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length];
    return { kind: "line", p: [p.x, p.y, q.x, q.y], name };
  });
}

/** One curve in the engine's terms, running from `a` to `b`, whose ends are put exactly on those points. */
function toProfile(curve: XCurve, name: string, a: Point, b: Point): ProfileCurve[] {
  if (curve.kind === "segment") return [{ kind: "line", p: [a.x, a.y, b.x, b.y], name }];
  if (curve.kind === "arc") {
    const sweep = arcSweep(curve.startAngle, curve.endAngle, curve.ccw);
    const mid = arcPointAt(curve.center, curve.radius, curve.startAngle + (curve.ccw ? sweep : -sweep) / 2);
    return [{ kind: "arc", p: [a.x, a.y, mid.x, mid.y, b.x, b.y], name }];
  }
  const s = curve.kind === "nurbs" ? curve.s : ellipseNurbs(curve.e);
  const turn = dist(s.controlPoints[0], a) > dist(s.controlPoints[s.controlPoints.length - 1], a);
  const points = turn ? [...s.controlPoints].reverse() : [...s.controlPoints];
  const weights = s.weights ?? points.map(() => 1);
  const lo = s.knots[0];
  const hi = s.knots[s.knots.length - 1];
  const all = turn ? [...s.knots].reverse().map((k) => lo + hi - k) : s.knots;
  points[0] = a;
  points[points.length - 1] = b;
  const knots: number[] = [];
  const mults: number[] = [];
  for (const k of all) {
    if (knots.length > 0 && k - knots[knots.length - 1] < 1e-12 * Math.max(1, hi - lo)) mults[mults.length - 1]++;
    else {
      knots.push(k);
      mults.push(1);
    }
  }
  return [{ kind: "spline", p: points.flatMap((p) => [p.x, p.y]), name, degree: s.degree, knots, mults, weights: turn ? [...weights].reverse() : [...weights] }];
}

/** An ellipse arc as an exact rational quadratic, in pieces of at most a quarter turn. */
function ellipseNurbs(e: Extract<XCurve, { kind: "ellipse" }>["e"]): Extract<XCurve, { kind: "nurbs" }>["s"] {
  const sweep = isFullEllipse(e) ? Math.PI * 2 : ellipseSweep(e);
  const pieces = Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-9));
  const step = sweep / pieces;
  const w = Math.cos(step / 2);
  const at = (t: number, r: number): Point => {
    const c = Math.cos(t) * r;
    const s = Math.sin(t) * r * e.ratio;
    return { x: e.center.x + e.majorAxis.x * c - e.majorAxis.y * s, y: e.center.y + e.majorAxis.y * c + e.majorAxis.x * s };
  };
  const controlPoints = [at(e.start, 1)];
  const weights = [1];
  const knots = [0, 0, 0];
  for (let i = 0; i < pieces; i++) {
    const t = e.start + i * step;
    controlPoints.push(at(t + step / 2, 1 / w), at(t + step, 1));
    weights.push(w, 1);
    knots.push(i + 1, i + 1);
  }
  knots.push(pieces);
  return { degree: 2, controlPoints, weights, knots };
}

/* -------------------------------- helpers -------------------------------- */

function pieceEntity(id: EntityId, curve: XCurve): Entity {
  if (curve.kind === "segment") return { id, type: "line", a: curve.a, b: curve.b };
  if (curve.kind === "arc") {
    if (curve.full) return { id, type: "circle", center: curve.center, radius: curve.radius };
    return { id, type: "arc", center: curve.center, radius: curve.radius, startAngle: curve.startAngle, endAngle: curve.endAngle, ccw: curve.ccw };
  }
  if (curve.kind === "ellipse") return { id, type: "ellipse", ...curve.e };
  return { id, type: "spline", closed: false, ...curve.s };
}

function finite(curve: XCurve): boolean {
  return [0, 0.5, 1].every((t) => {
    const p = pointAt(curve, t);
    return Number.isFinite(p.x) && Number.isFinite(p.y);
  });
}

function extent(pieces: Entity[]): number {
  let lo = { x: Infinity, y: Infinity };
  let hi = { x: -Infinity, y: -Infinity };
  for (const e of pieces) {
    for (const c of (exactPathOf(e) ?? { curves: [] }).curves) {
      for (const t of [0, 0.25, 0.5, 0.75, 1]) {
        const p = pointAt(c, t);
        lo = { x: Math.min(lo.x, p.x), y: Math.min(lo.y, p.y) };
        hi = { x: Math.max(hi.x, p.x), y: Math.max(hi.y, p.y) };
      }
    }
  }
  return Math.max(hi.x - lo.x, hi.y - lo.y, 0);
}

function flatten(runs: BoundaryRun[]): Point[] {
  return runs.flatMap((r) => r.points.slice(0, -1));
}

/** The middle of the widest stretch of region along a few horizontal lines: far from every edge, so a small edit does not lose it. */
function insidePoint(outline: Point[], holes: Point[][]): Point | null {
  const ys = outline.map((p) => p.y);
  const lo = Math.min(...ys);
  const hi = Math.max(...ys);
  let best: Point | null = null;
  let width = 0;
  for (let i = 1; i < 16; i++) {
    const y = lo + ((hi - lo) * (i + 0.137)) / 16.3;
    const xs: number[] = [];
    for (const ring of [outline, ...holes]) {
      for (let j = 0, k = ring.length - 1; j < ring.length; k = j++) {
        const p = ring[k];
        const q = ring[j];
        if (p.y > y !== q.y > y) xs.push(p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x));
      }
    }
    xs.sort((m, n) => m - n);
    for (let j = 0; j + 1 < xs.length; j += 2) {
      if (xs[j + 1] - xs[j] > width) {
        width = xs[j + 1] - xs[j];
        best = { x: (xs[j] + xs[j + 1]) / 2, y };
      }
    }
  }
  return best;
}
