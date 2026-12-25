import { evaluateExpr, type ParamEnv } from "./expr";
import type { SplineEntity } from "./entities";
import type { Point } from "./geometry";
import { interpolateNurbs, type NurbsData } from "./nurbs";

/**
 * SK-14: a curve from formulas - x(t) and y(t) over a range of t, sampled and
 * fitted with one spline. The expressions are the parameter language (`expr.ts`),
 * so they may use the drawing's variables; lengths are mm and angles radians.
 */

export interface CurveSpec {
  x: string;
  y: string;
  from: string;
  to: string;
  samples?: number;
}

export const CURVE_SAMPLES = 64;
const MAX_SAMPLES = 500;

/** The typed form `x(t) ; y(t) ; from ; to [; samples]`, or why it cannot be read. */
export function parseCurveText(text: string): CurveSpec | { error: string } {
  const parts = text.split(";").map((p) => p.trim());
  if (parts.length < 4 || parts.length > 5 || parts.some((p) => !p)) return { error: "expected: x(t) ; y(t) ; from ; to [; samples]" };
  const [x, y, from, to, samples] = parts;
  const n = samples === undefined ? CURVE_SAMPLES : Number(samples);
  if (!Number.isInteger(n) || n < 4 || n > MAX_SAMPLES) return { error: `samples must be a whole number from 4 to ${MAX_SAMPLES}` };
  return { x, y, from, to, samples: n };
}

/**
 * The map (as a function) that carries `from` onto `to` point for point: a
 * direct or mirrored similarity, else any affine map. Null when none does.
 */
function mapBetween(from: readonly Point[], to: readonly Point[]): ((p: Point) => Point) | null {
  const n = from.length;
  if (n !== to.length || n < 2) return null;
  const mean = (ps: readonly Point[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / n, y: ps.reduce((s, p) => s + p.y, 0) / n });
  const cf = mean(from);
  const ct = mean(to);
  const a = from.map((p) => ({ x: p.x - cf.x, y: p.y - cf.y }));
  const b = to.map((p) => ({ x: p.x - ct.x, y: p.y - ct.y }));
  const sum = (f: (i: number) => number) => a.reduce((s, _, i) => s + f(i), 0);
  const sxx = sum((i) => a[i].x * a[i].x);
  const syy = sum((i) => a[i].y * a[i].y);
  const sxy = sum((i) => a[i].x * a[i].y);
  const size = sxx + syy;
  if (size === 0) return null;
  const xx = sum((i) => a[i].x * b[i].x);
  const xy = sum((i) => a[i].x * b[i].y);
  const yx = sum((i) => a[i].y * b[i].x);
  const yy = sum((i) => a[i].y * b[i].y);
  const det = sxx * syy - sxy * sxy;
  const candidates: [number, number, number, number][] = [
    [(xx + yy) / size, -(xy - yx) / size, (xy - yx) / size, (xx + yy) / size],
    [(xx - yy) / size, (xy + yx) / size, (xy + yx) / size, -(xx - yy) / size],
  ];
  if (det > 1e-9 * size * size) {
    candidates.push([(xx * syy - yx * sxy) / det, (yx * sxx - xx * sxy) / det, (xy * syy - yy * sxy) / det, (yy * sxx - xy * sxy) / det]);
  }
  const spread = Math.sqrt(b.reduce((s, p) => Math.max(s, p.x * p.x + p.y * p.y), 0));
  const tolerance = 1e-6 * Math.max(1, spread);
  for (const [m11, m12, m21, m22] of candidates) {
    const map = (p: Point): Point => ({ x: ct.x + m11 * (p.x - cf.x) + m12 * (p.y - cf.y), y: ct.y + m21 * (p.x - cf.x) + m22 * (p.y - cf.y) });
    if (from.every((p, i) => Math.hypot(map(p).x - to[i].x, map(p).y - to[i].y) <= tolerance)) return map;
  }
  return null;
}

/**
 * The spline redrawn for the new variable values, or null when nothing changes:
 * the formulas do not use a changed value, they fail with the new one, or the
 * curve is no longer the formula's.
 */
export function followEquation(spline: SplineEntity, before: ParamEnv, after: ParamEnv): SplineEntity | null {
  const spec = spline.equation;
  if (!spec || !spline.fitPoints) return null;
  const old = equationCurve(spec, before);
  const next = equationCurve(spec, after);
  if (!("spline" in old) || !("spline" in next)) return null;
  const was = old.spline.fitPoints;
  const now = next.spline.fitPoints;
  if (was.length === now.length && was.every((p, i) => p.x === now[i].x && p.y === now[i].y)) return null;
  const map = mapBetween(was, spline.fitPoints);
  if (!map) return null;
  const fitPoints = now.map(map);
  const nurbs = interpolateNurbs(fitPoints);
  if (!nurbs) return null;
  const { weights: _weights, startTangent: _start, endTangent: _end, ...rest } = spline;
  return { ...rest, ...nurbs, fitPoints };
}

/** The typed form of a spec, which {@link parseCurveText} reads back. */
export function curveText(spec: CurveSpec): string {
  return [spec.x, spec.y, spec.from, spec.to, spec.samples ?? CURVE_SAMPLES].join(" ; ");
}

/**
 * The spline redrawn from new formulas, standing where the old curve stands
 * (moved, turned, scaled or mirrored the same way). A hand-edited curve is
 * refused: there is no telling where the new one belongs.
 */
export function changeEquation(spline: SplineEntity, text: string, env: ParamEnv = new Map()): { spline: SplineEntity } | { error: string } {
  const spec = parseCurveText(text);
  if ("error" in spec) return spec;
  const old = spline.equation && spline.fitPoints ? equationCurve(spline.equation, env) : null;
  const map = old && "spline" in old ? mapBetween(old.spline.fitPoints, spline.fitPoints!) : null;
  if (!map) return { error: "the curve was edited by hand, so its formulas no longer describe it" };
  const next = equationCurve(spec, env);
  if ("error" in next) return next;
  const fitPoints = next.spline.fitPoints.map(map);
  const nurbs = interpolateNurbs(fitPoints);
  if (!nurbs) return { error: "the formulas give a single point" };
  const { weights: _weights, startTangent: _start, endTangent: _end, ...rest } = spline;
  return { spline: { ...rest, ...nurbs, fitPoints, equation: { ...spec, samples: spec.samples ?? CURVE_SAMPLES } } };
}

/** The spline through the curve's points, offset by `origin`; never throws. */
export function equationCurve(spec: CurveSpec, env: ParamEnv = new Map(), origin: Point = { x: 0, y: 0 }): { spline: NurbsData & { fitPoints: Point[] } } | { error: string } {
  const value = (source: string, t?: number): number => {
    const r = evaluateExpr(source, t === undefined ? env : new Map([...env, ["t", t]]));
    if (!r.ok) throw new Error(t === undefined ? `${source}: ${r.error}` : `${source} at t = ${Number(t.toPrecision(6))}: ${r.error}`);
    return r.value;
  };
  try {
    const from = value(spec.from);
    const to = value(spec.to);
    if (from === to) return { error: "the range of t is empty" };
    const n = Math.min(MAX_SAMPLES, Math.max(4, spec.samples ?? CURVE_SAMPLES));
    const fitPoints = Array.from({ length: n + 1 }, (_, i) => {
      const t = from + ((to - from) * i) / n;
      const p = { x: origin.x + value(spec.x, t), y: origin.y + value(spec.y, t) };
      if (Math.abs(p.x) > 1e9 || Math.abs(p.y) > 1e9) throw new Error("the curve runs off to infinity");
      return p;
    });
    const nurbs = interpolateNurbs(fitPoints);
    return nurbs ? { spline: { ...nurbs, fitPoints } } : { error: "the formulas give a single point" };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
