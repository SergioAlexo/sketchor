import type { Command } from "./commands";
import type { Constraint } from "./constraints";
import { parseDimValue } from "./dimensions/drivingEdit";
import type { ParamEnv } from "./expr";

/**
 * T-45: editing a distance / radius / angle constraint's value in the Constraints panel. The text is read the way a
 * driving dimension's is (`parseDimValue`): a bare number is in the display unit (lengths) or degrees (angles), a
 * unit suffix wins, and a value that names a parameter is kept as the constraint's `expression`, so changing the
 * parameter later moves the geometry again. The edit is one undoable step: the bus re-solves after it.
 */

export type ConstraintValueKind = "length" | "angle";

type Valued = Extract<Constraint, { type: "distance" | "radius" | "angle" }>;
const isValued = (c: Constraint): c is Valued => c.type === "distance" || c.type === "radius" || c.type === "angle";

/** Which kind of value a constraint carries, or null for the geometric ones (parallel, coincident, ...). */
export function constraintValueKind(c: Constraint): ConstraintValueKind | null {
  if (c.type === "distance" || c.type === "radius") return "length";
  if (c.type === "angle") return "angle";
  return null;
}

/** What the value field shows: the expression when there is one, else the value in the display unit / degrees. */
export function constraintValueText(c: Constraint, unitToMm = 1): string {
  const kind = constraintValueKind(c);
  if (!kind || !isValued(c)) return "";
  if (c.expression) return c.expression;
  const v = kind === "angle" ? (c.value * 180) / Math.PI : c.value / unitToMm;
  return String(Math.round(v * 1e6) / 1e6);
}

/** The constraint with the typed value (and expression, or none), or why the text cannot be used. */
export function withConstraintValue(c: Constraint, text: string, env: ParamEnv = new Map(), unitToMm = 1): { constraint: Constraint } | { error: string } {
  const kind = constraintValueKind(c);
  if (!kind || !isValued(c)) return { error: "This constraint has no value" };
  const r = parseDimValue(text, kind, env, unitToMm);
  if (!r.ok) return { error: r.error };
  const { expression: _old, ...rest } = c;
  void _old;
  return { constraint: { ...rest, value: r.value, ...(r.expression ? { expression: r.expression } : {}) } as Constraint };
}

/** One command replacing the constraint with its edited copy (same id), so a single undo restores the old value and geometry. */
export function constraintValueCommand(c: Constraint, text: string, env: ParamEnv = new Map(), unitToMm = 1): { command: Command } | { error: string } {
  const r = withConstraintValue(c, text, env, unitToMm);
  if ("error" in r) return r;
  return { command: { type: "batch", commands: [{ type: "remove-constraint", id: c.id }, { type: "add-constraint", constraint: r.constraint }] } };
}
