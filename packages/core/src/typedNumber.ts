import { evaluateExpr, evaluateValue, type ParamEnv } from "./expr";

/**
 * What a numeric field of the Properties panel makes of the text typed into it: a number, a sum, units, or the
 * drawing's variables. The field keeps the result, not the expression (as in AutoCAD); only dimensions, constraints
 * and arrays go on following a variable.
 *
 *  - `length`: mm. A text with no unit and no variable in it is in the display unit (`unitToMm` mm each); a variable
 *    is in mm, and so is a bare number next to one, exactly as in a dimension's value (`parseDimValue`).
 *  - `degrees`: degrees, whatever unit was typed.
 *  - `number`: a plain number (a count, a factor, a percentage).
 */
export type TypedNumberKind = "length" | "degrees" | "number";

export function typedNumber(text: string, kind: TypedNumberKind, env: ParamEnv = new Map(), unitToMm = 1): { ok: true; value: number } | { ok: false; error: string } {
  const src = text.trim();
  if (!src) return { ok: false, error: "Type a value" };
  const plain = Number(src);
  // Exactly the number typed: 30 degrees must not come back as 29.999999999999996.
  if (Number.isFinite(plain)) return { ok: true, value: kind === "length" ? plain * unitToMm : plain };
  if (kind === "degrees") {
    const r = evaluateValue(src, env, "angle");
    return r.ok ? { ok: true, value: Math.round(((r.value * 180) / Math.PI) * 1e9) / 1e9 } : r;
  }
  const r = evaluateExpr(src, env);
  if (!r.ok) return r;
  return { ok: true, value: kind === "length" && !r.usesUnit ? r.value * unitToMm : r.value };
}
