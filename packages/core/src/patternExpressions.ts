import { evaluateValue, type ParamEnv } from "./expr";
import type { ArraySpec } from "./patternRecord";

/**
 * T-46: a recorded array's count, spacing or sweep can be an expression of the drawing's variables. The record keeps
 * the text beside the last number, so a changed variable re-spaces the array the way it re-drives a dimension.
 */
export type PatternField = "columns" | "rows" | "columnSpacing" | "rowSpacing" | "count" | "totalAngle" | "spacing";
export type PatternExpressions = Partial<Record<PatternField, string>>;

/** The numbers of a kind of array that may be expressions. */
export const PATTERN_FIELDS: Record<ArraySpec["kind"], readonly PatternField[]> = {
  rectangular: ["columns", "rows", "columnSpacing", "rowSpacing"],
  circular: ["count", "totalAngle"],
  path: ["count", "spacing"],
  mirror: [],
};

/** More instances than this is a slip in an expression (a gap that came out near zero), not a pattern. */
export const MAX_PATTERN_INSTANCES = 10_000;

const COUNTS: ReadonlySet<PatternField> = new Set(["columns", "rows", "count"]);

/**
 * What a field's text comes to: millimetres, radians (a bare number is degrees), or for a count a whole number,
 * rounded down so `length / pitch` gives as many as fit.
 */
export function patternFieldValue(field: PatternField, text: string, env: ParamEnv): { ok: true; value: number } | { ok: false; error: string } {
  const r = evaluateValue(text, env, field === "totalAngle" ? "angle" : "length");
  if (!r.ok) return r;
  if (COUNTS.has(field)) {
    const value = Math.floor(r.value + 1e-9);
    if (value < 1) return { ok: false, error: "At least 1 is needed" };
    if (value > MAX_PATTERN_INSTANCES) return { ok: false, error: "Too many copies" };
    return { ok: true, value };
  }
  if (field === "spacing" && !(r.value > 0)) return { ok: false, error: "The spacing must be more than 0" };
  return { ok: true, value: r.value };
}

/** Text that is only a number needs no expression kept for it. */
export const isPlainNumber = (text: string): boolean => text.trim() !== "" && Number.isFinite(Number(text));

/** The spec with its expressions evaluated; a field that fails, or a grid grown past the limit, keeps its last numbers. */
export function withPatternExpressions(spec: ArraySpec, expressions: PatternExpressions, env: ParamEnv): ArraySpec {
  const patch: Partial<Record<PatternField, number>> = {};
  for (const field of PATTERN_FIELDS[spec.kind]) {
    const text = expressions[field];
    const r = text === undefined ? null : patternFieldValue(field, text, env);
    if (r?.ok) patch[field] = r.value;
  }
  const next = { ...spec, ...patch } as ArraySpec;
  return next.kind === "rectangular" && next.columns * next.rows > MAX_PATTERN_INSTANCES ? spec : next;
}
