import type { Command } from "../commands";
import type { DimensionEntity, Entity } from "../entities";
import type { TableRecord } from "../tables";
import { DIM_STYLE_PRESETS, dimStyleOf, dimStyleRecord, type DimFamily, type DimStyle } from "./style";

/**
 * Pure helpers behind the dimension style manager: every edit is a new table
 * record handed to `put-table-record` (one command, so one undo step restyles
 * every dimension that uses it).
 */

export type StyleScope = "parent" | DimFamily;

/** The record with `key` set to `value` for the whole style (`parent`) or for one family's child style. */
export function withStyleField(record: TableRecord, key: string, value: unknown, scope: StyleScope = "parent"): TableRecord {
  if (scope === "parent") return dimStyleRecord(dimStyleOf({ ...record, [key]: value }, undefined));
  const kids = { ...((record.children as DimStyle["children"]) ?? {}) };
  kids[scope] = { ...(kids[scope] ?? {}), [key]: value };
  return { ...dimStyleRecord(dimStyleOf(record)), children: kids };
}

/** The record with a child-style field removed (it falls back to the parent again). */
export function withoutChildField(record: TableRecord, key: string, scope: DimFamily): TableRecord {
  const kids = { ...((record.children as DimStyle["children"]) ?? {}) };
  const fam = { ...(kids[scope] ?? {}) };
  delete fam[key];
  if (Object.keys(fam).length) kids[scope] = fam;
  else delete kids[scope];
  const base = dimStyleRecord(dimStyleOf(record));
  delete base.children;
  if (Object.keys(kids).length) base.children = kids;
  return base;
}

/** "New from…": a copy of `source` under `name` (null when the name is empty or already taken). */
export function newStyleCommand(existing: readonly TableRecord[], source: TableRecord | undefined, name: string): Command | null {
  const n = name.trim();
  if (!n || existing.some((r) => r.name === n)) return null;
  const copy = dimStyleRecord(dimStyleOf(source));
  if (copy.mleader) {
    // D-05: the copy of a leader style goes by its own name.
    const { name: _old, ...extras } = copy.mleader as Record<string, unknown>;
    copy.mleader = extras;
  }
  return { type: "put-table-record", table: "dimStyles", record: { ...copy, name: n } };
}

/**
 * D-03 "Import from file": the dimension styles of another drawing (e.g. `parseDxf(text).dimStyles`) as one batch.
 * A style whose name is already here is skipped, never overwritten (renaming would orphan nothing but surprise the
 * user); "Standard" is skipped too. Returns the command (null when nothing is new) and what was added / skipped.
 */
export function importStylesCommand(existing: readonly TableRecord[], incoming: readonly TableRecord[]): { command: Command | null; added: string[]; skipped: string[] } {
  const have = new Set(existing.map((r) => r.name.toUpperCase()));
  const added: string[] = [];
  const skipped: string[] = [];
  const commands: Command[] = [];
  for (const r of incoming) {
    const key = r.name.trim().toUpperCase();
    if (!key || key === "STANDARD" || have.has(key)) {
      if (key) skipped.push(r.name);
      continue;
    }
    have.add(key);
    added.push(r.name);
    commands.push({ type: "put-table-record", table: "dimStyles", record: { ...r } });
  }
  const command: Command | null = commands.length === 0 ? null : commands.length === 1 ? commands[0] : { type: "batch", commands };
  return { command, added, skipped };
}

/** Commands that bring the built-in preset `name` into a drawing (nothing when it is missing or already there). */
export function presetCommand(existing: readonly TableRecord[], name: string): Command | null {
  const preset = DIM_STYLE_PRESETS.find((p) => p.name === name);
  if (!preset || existing.some((r) => r.name === name)) return null;
  return { type: "put-table-record", table: "dimStyles", record: dimStyleRecord(preset) };
}

/** How many dimensions use `name` (the unnamed ones use "Standard"). */
export function styleUsage(entities: Iterable<Entity>, name: string): number {
  let n = 0;
  for (const e of entities) if (e.type === "dimension" && ((e as DimensionEntity).style ?? "Standard") === name) n += 1;
  return n;
}
