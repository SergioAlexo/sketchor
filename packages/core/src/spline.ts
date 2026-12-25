import type { SplineEntity } from "./entities";
import type { Grip } from "./grips";
import { dist, type Point } from "./geometry";
import { distToNurbs, interpolateNurbs, nurbsDomain, nurbsEval, nurbsPointAt, type NurbsData } from "./nurbs";
import type { Affine, KindSnap } from "./kinds/registry";

/**
 * Spline-entity behaviour on top of `nurbs.ts`: the affine map, the snap
 * points and the grips. Fit points, when the spline has them, are what the
 * user edits (control points are derived); otherwise the control points are.
 */

const mapPoint = (m: Affine, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

const mapVec = (m: Affine, v: Point): Point => ({ x: m[0] * v.x + m[2] * v.y, y: m[1] * v.x + m[3] * v.y });

/** A NURBS curve is affine-invariant: mapping its control points maps the curve; weights and knots stay. Null for a singular map. */
export function splineTransform(e: SplineEntity, m: Affine): SplineEntity | null {
  if (Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-12) return null;
  return {
    ...e,
    controlPoints: e.controlPoints.map((p) => mapPoint(m, p)),
    ...(e.fitPoints ? { fitPoints: e.fitPoints.map((p) => mapPoint(m, p)) } : {}),
    // Tangent handles are vectors: only the linear part of the map applies.
    ...(e.startTangent ? { startTangent: mapVec(m, e.startTangent) } : {}),
    ...(e.endTangent ? { endTangent: mapVec(m, e.endTangent) } : {}),
  };
}

export function splineSnaps(e: SplineEntity): KindSnap[] {
  const [lo, hi] = nurbsDomain(e);
  const out: KindSnap[] = [
    { point: nurbsPointAt(e, lo), kind: "endpoint" },
    { point: nurbsPointAt(e, hi), kind: "endpoint" },
  ];
  for (const p of e.fitPoints ?? []) out.push({ point: p, kind: "node" });
  return out;
}

/** View preference, not document data: also show a fit spline's control vertices as grips (properties "Show CVs"). */
let showControlVertices = false;
export function setSplineShowCvs(on: boolean): void {
  showControlVertices = on;
}
export const splineShowCvs = (): boolean => showControlVertices;

const vecOf = (a: Point, b: Point): Point => ({ x: b.x - a.x, y: b.y - a.y });

/** A fit spline refitted through `fit` honouring its end tangents (a closed spline ignores them). Null when degenerate. */
export function refitSpline(e: SplineEntity, fit: Point[]): SplineEntity | null {
  const fitted = interpolateNurbs(fit, e.degree, e.closed ? undefined : { start: e.startTangent, end: e.endTangent });
  return fitted ? { ...e, ...fitted, weights: undefined, fitPoints: fit } : null;
}

/** The tangent handle at an end: the stored vector, else the curve's own direction there (a third of its end derivative). */
export function splineEndHandle(e: SplineEntity, which: "start" | "end"): Point {
  const stored = which === "start" ? e.startTangent : e.endTangent;
  if (stored) return stored;
  const [lo, hi] = nurbsDomain(e);
  const d = nurbsEval(e, which === "start" ? lo : hi).tangent;
  // The stored scale is per unit of a 0..1 parameter; the entity's knots may span another range.
  const span = hi - lo || 1;
  return { x: (d.x * span) / 3, y: (d.y * span) / 3 };
}

/** The handles: fit points when present (on the curve) plus end-tangent handles, else control points (the control polygon's corners). */
export function splineGrips(e: SplineEntity): Grip[] {
  if (!e.fitPoints) return e.controlPoints.map((point, index) => ({ point, kind: "vertex" as const, index }));
  const out: Grip[] = e.fitPoints.map((point, index) => ({ point, kind: "vertex" as const, index }));
  if (!e.closed && e.fitPoints.length >= 2) {
    const s = e.fitPoints[0];
    const t = e.fitPoints[e.fitPoints.length - 1];
    const hs = splineEndHandle(e, "start");
    const he = splineEndHandle(e, "end");
    out.push({ point: { x: s.x + hs.x, y: s.y + hs.y }, kind: "tangent", index: 0 });
    // The end handle points back along the curve so the two handles read the same way.
    out.push({ point: { x: t.x - he.x, y: t.y - he.y }, kind: "tangent", index: 1 });
  }
  if (showControlVertices) e.controlPoints.forEach((point, index) => out.push({ point, kind: "cv", index }));
  return out;
}

export function applySplineGrip(e: SplineEntity, grip: Grip, to: Point): SplineEntity {
  if (grip.kind === "cv") {
    // Pulling a control vertex of a fit spline edits it as a control-point spline: the fit data no longer describes the curve.
    const { fitPoints: _f, startTangent: _s, endTangent: _t, ...rest } = e;
    return { ...rest, controlPoints: e.controlPoints.map((p, i) => (i === grip.index ? to : p)) };
  }
  if (grip.kind === "tangent" && e.fitPoints) {
    const fit = e.fitPoints;
    const next = grip.index === 0 ? { ...e, startTangent: vecOf(fit[0], to) } : { ...e, endTangent: vecOf(to, fit[fit.length - 1]) };
    // A zero-length handle would be ignored by the solve; keep the previous curve instead of silently dropping it.
    const h = grip.index === 0 ? next.startTangent! : next.endTangent!;
    if (Math.hypot(h.x, h.y) < 1e-9) return e;
    return refitSpline(next, fit) ?? e;
  }
  if (e.fitPoints) {
    const fit = e.fitPoints.map((p, i) => (i === grip.index ? to : p));
    // A degenerate edit (two fit points on top of each other) is ignored rather than corrupting the curve.
    return refitSpline(e, fit) ?? e;
  }
  return { ...e, controlPoints: e.controlPoints.map((p, i) => (i === grip.index ? to : p)) };
}

export interface SplineFitOptions {
  /** How far the curve may pass from a point other than its ends (0 = through every point). */
  tolerance?: number;
  /** Directions the curve leaves its first point and leaves its last point in; only the direction counts. */
  start?: Point | null;
  end?: Point | null;
}

/**
 * C-06: a fit spline through `points`, or - with a tolerance - through only as many of them as it takes for the curve
 * to pass within the tolerance of the rest. The points it keeps are ordinary fit points, so the result is edited,
 * saved and exported like any other fit spline. A first point repeated at the end makes a closed run. Null when
 * there are fewer than two distinct points.
 */
export function fitSpline(points: readonly Point[], options: SplineFitOptions = {}): (NurbsData & { fitPoints: Point[]; startTangent?: Point; endTangent?: Point }) | null {
  const pts = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-9);
  const n = pts.length;
  if (n < 2) return null;
  let length = 0;
  for (let i = 1; i < n; i++) length += dist(pts[i - 1], pts[i]);
  // The handle that lets the curve run at its natural speed: the end derivative (three times it) is the whole length.
  const handle = (d?: Point | null): Point | undefined => {
    const l = d ? Math.hypot(d.x, d.y) : 0;
    return d && l > 1e-12 ? { x: (d.x / l) * (length / 3), y: (d.y / l) * (length / 3) } : undefined;
  };
  const startTangent = handle(options.start);
  const endTangent = handle(options.end);
  const through = (keep: ReadonlySet<number>) => {
    const fitPoints = pts.filter((_, i) => keep.has(i));
    const curve = interpolateNurbs(fitPoints, 3, { start: startTangent, end: endTangent });
    return curve && { ...curve, fitPoints, ...(startTangent ? { startTangent } : {}), ...(endTangent ? { endTangent } : {}) };
  };
  const all = new Set(pts.keys());
  const tolerance = options.tolerance ?? 0;
  if (!(tolerance > 0)) return through(all);

  const keep = new Set([0, n - 1]);
  // Grow from the ends, each time through the point the curve misses by most, until it misses none by too much.
  while (keep.size < n) {
    const curve = through(keep);
    let worst = -1;
    let miss = curve ? tolerance : -1;
    for (let i = 1; i < n - 1; i++) {
      if (keep.has(i)) continue;
      const d = curve ? distToNurbs(curve, pts[i]) : dist(pts[0], pts[i]);
      if (d > miss) [worst, miss] = [i, d];
    }
    if (worst < 0) return curve;
    keep.add(worst);
  }
  return through(all);
}
