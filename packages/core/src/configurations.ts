import type { Command } from "./commands";
import type { SketchDocument } from "./document";
import { PARAMS_TABLE, resolveParams } from "./expr";
import { paramCommands } from "./sketchParams";
import type { TableRecord } from "./tables";

/**
 * SK-12: configurations - named rows of parameter values, so one drawing makes
 * a part in several sizes. A row is a record of the `configurations` table;
 * activating one rewrites the parameters it names, which re-drives the sketch.
 */

export const CONFIGURATIONS_TABLE = "configurations";

export interface ConfigurationRecord extends TableRecord {
  /** Parameter name → expression. */
  values: Record<string, string>;
}

export const configurations = (doc: SketchDocument): ConfigurationRecord[] => doc.records(CONFIGURATIONS_TABLE) as ConfigurationRecord[];

const find = (doc: SketchDocument, name: string): ConfigurationRecord | undefined => configurations(doc).find((c) => c.name === name);

/** Saves the current parameter values as a row (replacing one of that name). */
export function captureConfiguration(doc: SketchDocument, name: string): Command[] {
  const params = doc.records(PARAMS_TABLE);
  if (!name.trim() || params.length === 0) return [];
  const values = Object.fromEntries(params.map((p) => [p.name, String(p.expression ?? "")]));
  return [{ type: "put-table-record", table: CONFIGURATIONS_TABLE, record: { name: name.trim(), values } }];
}

/** The commands that give the parameters a row's values, or why they cannot. Parameters the row does not name stay. */
export function activateConfiguration(doc: SketchDocument, name: string): { commands: Command[] } | { error: string } {
  const row = find(doc, name);
  if (!row) return { error: `no configuration '${name}'` };
  const records = doc.records(PARAMS_TABLE);
  const next = records.map((r) => ({
    name: r.name,
    expression: Object.hasOwn(row.values, r.name) ? row.values[r.name] : String(r.expression ?? ""),
    ...(typeof r.comment === "string" ? { comment: r.comment } : {}),
  }));
  const resolved = resolveParams(next);
  const bad = next.find((p) => resolved.get(p.name)?.error);
  if (bad) return { error: `${bad.name}: ${resolved.get(bad.name)!.error}` };
  return { commands: paramCommands(records, next) };
}

/** Whether the parameters still have the row's values. */
export function matchesConfiguration(doc: SketchDocument, name: string): boolean {
  const row = find(doc, name);
  if (!row) return false;
  const current = new Map(doc.records(PARAMS_TABLE).map((p) => [p.name, String(p.expression ?? "")]));
  return Object.entries(row.values).every(([param, expression]) => !current.has(param) || current.get(param) === expression);
}
