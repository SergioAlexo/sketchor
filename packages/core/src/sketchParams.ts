import type { Command } from "./commands";
import { paramNameError, resolveParams, validateParam } from "./expr";
import type { TableRecord } from "./tables";

/**
 * T-45: named parameters in sketch code - `param width = 40 + 2  # comment`. The code lists the drawing's whole
 * parameter set, so editing it adds, redefines and removes parameters. Code with no `param` line at all leaves the
 * parameters alone: a snippet that only draws something must not wipe the drawing's variables.
 */

export interface ParsedParam {
  name: string;
  expression: string;
  comment?: string;
}

const PARAM_LINE = /^param\s+([A-Za-z_]\w*)\s*=\s*([^#]*?)\s*(?:#\s*(.*?))?$/;

/** The `param` lines of a drawing, each after the ones it refers to. */
export function paramCodeLines(records: readonly TableRecord[]): string[] {
  const order = [...resolveParams(records).keys()]; // resolution order = dependencies first
  const byName = new Map(records.map((r) => [r.name, r]));
  return order.map((name) => {
    const r = byName.get(name)!;
    const comment = typeof r.comment === "string" ? r.comment.replace(/\s+/g, " ").trim() : "";
    return `param ${name} = ${String(r.expression ?? "").replace(/\s+/g, " ").trim()}${comment ? `  # ${comment}` : ""}`;
  });
}

/** One row beginning with `param`: the parameter, or why it cannot be read. */
export function parseParamLine(row: string): ParsedParam | { error: string } {
  const m = PARAM_LINE.exec(row);
  if (!m || !m[2]) return { error: "expected: param name = expression" };
  const nameError = paramNameError(m[1]);
  if (nameError) return { error: nameError };
  return { name: m[1], expression: m[2], ...(m[3] ? { comment: m[3] } : {}) };
}

/** Problems that only show once all lines are known: duplicates, unknown names, cycles, bad syntax. By parameter index. */
export function paramSetErrors(params: readonly ParsedParam[]): { index: number; message: string }[] {
  const out: { index: number; message: string }[] = [];
  const seen = new Set<string>();
  params.forEach((p, index) => {
    if (seen.has(p.name)) out.push({ index, message: `parameter '${p.name}' is defined twice` });
    seen.add(p.name);
  });
  const resolved = resolveParams(params.map((p) => ({ name: p.name, expression: p.expression })));
  params.forEach((p, index) => {
    const error = resolved.get(p.name)?.error;
    if (error && !out.some((o) => o.index === index)) out.push({ index, message: `${p.name}: ${error}` });
  });
  return out.sort((a, b) => a.index - b.index);
}

/**
 * The commands that make the drawing's parameters match `params`: removals first, then every addition or change in
 * an order in which each is valid when applied. Nothing when `params` is empty (see the module note).
 */
export function paramCommands(records: readonly TableRecord[], params: readonly ParsedParam[]): Command[] {
  if (params.length === 0) return [];
  const wanted = new Map(params.map((p) => [p.name, p]));
  const commands: Command[] = [];
  let now = [...records];
  for (const r of records) {
    if (wanted.has(r.name)) continue;
    commands.push({ type: "delete-param", name: r.name });
    now = now.filter((x) => x.name !== r.name);
  }
  let pending = [...wanted.values()].filter((p) => {
    const r = records.find((x) => x.name === p.name);
    return !r || r.expression !== p.expression || (r.comment ?? "") !== (p.comment ?? "");
  });
  while (pending.length) {
    const later: ParsedParam[] = [];
    for (const p of pending) {
      if (validateParam(now, p.name, p.expression) !== null) {
        later.push(p);
        continue;
      }
      commands.push({ type: "put-param", name: p.name, expression: p.expression, ...(p.comment ? { comment: p.comment } : {}) });
      now = [...now.filter((x) => x.name !== p.name), { name: p.name, expression: p.expression }];
    }
    if (later.length === pending.length) break; // what is left can never be valid (reported by paramSetErrors)
    pending = later;
  }
  return commands;
}
