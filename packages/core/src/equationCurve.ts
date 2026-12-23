import { evaluateExpr, type ParamEnv } from "./expr";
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
