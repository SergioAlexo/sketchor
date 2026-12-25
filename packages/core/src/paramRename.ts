import type { BlockDefinition } from "./blocks/types";
import { CONFIGURATIONS_TABLE } from "./configurations";
import type { Constraint } from "./constraints";
import type { SketchDocument } from "./document";
import type { Entity } from "./entities";
import type { CurveSpec } from "./equationCurve";
import { exprRefs, PARAMS_TABLE, parseExpr, paramNameError } from "./expr";
import { PATTERNS_TABLE } from "./patternRecord";
import { registerConstraintRefRewriter, registerEntityRefRewriter, registerRecordRefRewriter, type TableRecord } from "./tables";

/**
 * T-46: renaming a variable (`rename-table-record` on `params`) rewrites every expression that reads it: other
 * variables, dimensions, constraints, recorded arrays, curves drawn from formulas, saved configurations and the
 * `{{param:NAME}}` fields of title blocks. A new place that stores an expression must register its rewriter here,
 * or a rename quietly freezes it at its last value.
 */

/** Numbers first, so the `e5` of `1e5` is never taken for a name; the same number grammar as the tokenizer in `expr.ts`. */
const TOKEN = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+(?![a-zA-Z_]))?|[A-Za-z_][A-Za-z0-9_]*/g;

/** `src` reading `to` where it read `from`; everything else, spacing included, stays as typed. */
export function renameInExpression(src: string, from: string, to: string): string {
  return src.replace(TOKEN, (token) => (token === from ? to : token));
}

/** The same for the `{{param:NAME}}` fields of a text. */
export function renameInFields(text: string, from: string, to: string): string {
  return text.replace(/(\{\{\s*param:)([A-Za-z_]\w*)(\s*\}\})/gi, (whole, open: string, name: string, close: string) => (name === from ? open + to + close : whole));
}

/** `values` with `fn` applied to each string, or null when that changes nothing. */
function mapStrings<T extends object>(values: T, fn: (text: string, key: string) => string): T | null {
  let changed = false;
  const next = Object.fromEntries(
    Object.entries(values).map(([key, v]) => {
      const now: unknown = typeof v === "string" ? fn(v, key) : v;
      if (now !== v) changed = true;
      return [key, now];
    }),
  ) as T;
  return changed ? next : null;
}

/** `t` is the curve's own variable inside x(t) and y(t), whatever the drawing calls `t`. */
const inCurve = <S extends CurveSpec>(spec: S, from: string, to: string): S | null =>
  mapStrings(spec, (text, key) => (from === "t" && (key === "x" || key === "y") ? text : renameInExpression(text, from, to)));

function inEntity(e: Entity, from: string, to: string): Entity | null {
  if (e.type === "dimension" && e.expression) {
    const expression = renameInExpression(e.expression, from, to);
    return expression === e.expression ? null : { ...e, expression };
  }
  if (e.type === "spline" && e.equation) {
    const equation = inCurve(e.equation, from, to);
    return equation && { ...e, equation };
  }
  if (e.type === "insert") {
    const attributes = mapStrings(e.attributes, (text) => renameInFields(text, from, to));
    return attributes && { ...e, attributes };
  }
  return null;
}

function inConstraint(c: Constraint, from: string, to: string): Constraint | null {
  if (!("expression" in c) || !c.expression) return null;
  const expression = renameInExpression(c.expression, from, to);
  return expression === c.expression ? null : { ...c, expression };
}

registerEntityRefRewriter(PARAMS_TABLE, inEntity);
registerConstraintRefRewriter(PARAMS_TABLE, inConstraint);
registerRecordRefRewriter(PARAMS_TABLE, PARAMS_TABLE, (record, from, to) => mapStrings(record, (text, key) => (key === "expression" ? renameInExpression(text, from, to) : text)));
registerRecordRefRewriter(PARAMS_TABLE, PATTERNS_TABLE, (record, from, to) => {
  const expressions = record.expressions && typeof record.expressions === "object" ? mapStrings(record.expressions, (text) => renameInExpression(text, from, to)) : null;
  return expressions && { ...record, expressions };
});
registerRecordRefRewriter(PARAMS_TABLE, CONFIGURATIONS_TABLE, (record, from, to) => {
  const values = record.values as Record<string, string> | undefined;
  if (!values || typeof values !== "object") return null;
  const next = Object.fromEntries(Object.entries(values).map(([name, text]) => [name === from ? to : name, renameInExpression(String(text), from, to)]));
  return JSON.stringify(next) === JSON.stringify(values) ? null : { ...record, values: next };
});
registerRecordRefRewriter(PARAMS_TABLE, "blocks", (record, from, to) => {
  const def = record as BlockDefinition;
  let changed = false;
  const entities = (def.entities ?? []).map((e) => {
    const next = inEntity(e, from, to);
    if (next) changed = true;
    return next ?? e;
  });
  const attributeDefs = (def.attributeDefs ?? []).map((a) => {
    const next = mapStrings(a, (text, key) => (key === "default" || key === "fieldExpr" ? renameInFields(text, from, to) : text));
    if (next) changed = true;
    return next ?? a;
  });
  const constraints = def.constraints?.map((c) => {
    const next = inConstraint(c, from, to);
    if (next) changed = true;
    return next ?? c;
  });
  return changed ? ({ ...record, entities, attributeDefs, ...(constraints ? { constraints } : {}) } as TableRecord) : null;
});

/** Why the variable `from` cannot be called `to`, or null. */
export function renameParamError(doc: SketchDocument, from: string, to: string): string | null {
  const bad = paramNameError(to);
  if (bad) return bad;
  if (!doc.hasRecord(PARAMS_TABLE, from)) return "No such variable";
  if (doc.hasRecord(PARAMS_TABLE, to)) return "That name is already used";
  if (to !== "t") return null;
  // Inside x(t) and y(t) the new name would stop meaning the variable.
  const reads = (src: string): boolean => {
    try {
      return exprRefs(parseExpr(src)).has(from);
    } catch {
      return false;
    }
  };
  const curves = [...doc.all(), ...doc.records("blocks").flatMap((b) => (b as BlockDefinition).entities ?? [])];
  return curves.some((e) => e.type === "spline" && e.equation && (reads(e.equation.x) || reads(e.equation.y))) ? "A curve's formulas use t for their own range" : null;
}
