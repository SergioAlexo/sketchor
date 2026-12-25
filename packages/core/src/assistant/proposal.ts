import type { Command, CommandBus } from "../commands";
import type { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { replay } from "./scratch";

/** Something other than an entity that a proposal changes: a constraint, a group, a table record, a document setting. */
export interface RecordChange {
  /** `constraints`, `groups`, `settings`, or the table's name. */
  where: string;
  name: string;
  before?: unknown;
  after?: unknown;
}

export interface DocumentDiff {
  added: Entity[];
  changed: { before: Entity; after: Entity }[];
  removed: Entity[];
  records: RecordChange[];
}

/** What the assistant suggests: commands that run as one undo step, and what they do to the drawing. */
export interface Proposal {
  commands: Command[];
  /** The sheet new entities go on, whatever tab is showing when it is accepted. */
  space: string | null;
  diff: DocumentDiff;
  /** The drawing with the proposal applied, for drawing blocks and dimensions that only exist there. */
  result: SketchDocument;
}

/** Deep equality of plain data; a field set to `undefined` counts as absent, and the order of fields does not matter. */
export function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameData(x[key], y[key])) return false;
  return true;
}

function named(doc: SketchDocument): Map<string, { where: string; name: string; value: unknown }> {
  const out = new Map<string, { where: string; name: string; value: unknown }>();
  const put = (where: string, name: string, value: unknown) => out.set(`${where}\n${name}`, { where, name, value });
  for (const c of doc.constraints()) put("constraints", c.id, c);
  for (const g of doc.groups()) put("groups", g.id, g);
  for (const table of doc.tableNames()) for (const r of doc.records(table)) put(table, r.name, r);
  for (const [name, value] of Object.entries(doc.settings)) put("settings", name, value);
  return out;
}

export function diffDocuments(before: SketchDocument, after: SketchDocument): DocumentDiff {
  const diff: DocumentDiff = { added: [], changed: [], removed: [], records: [] };
  for (const e of after.all()) {
    const old = before.get(e.id);
    if (!old) diff.added.push(e);
    else if (!sameData(old, e)) diff.changed.push({ before: old, after: e });
  }
  for (const e of before.all()) if (!after.has(e.id)) diff.removed.push(e);
  const a = named(before);
  const b = named(after);
  for (const [key, { where, name, value }] of b) {
    const old = a.get(key);
    if (!old) diff.records.push({ where, name, after: value });
    else if (!sameData(old.value, value)) diff.records.push({ where, name, before: old.value, after: value });
  }
  for (const [key, { where, name, value }] of a) if (!b.has(key)) diff.records.push({ where, name, before: value });
  return diff;
}

export const isEmptyDiff = (d: DocumentDiff): boolean => !d.added.length && !d.changed.length && !d.removed.length && !d.records.length;

/** The proposal `commands` make on `doc` as it is now, or null when they change nothing. */
export function buildProposal(doc: SketchDocument, commands: readonly Command[], space: string | null): Proposal | null {
  if (!commands.length) return null;
  const result = replay(doc, commands, space);
  const diff = diffDocuments(doc, result);
  // `result` is the only document that keeps moving on in the caller's hands; what was removed belongs to the live one.
  return isEmptyDiff(diff) ? null : { commands: [...commands], space, result, diff: JSON.parse(JSON.stringify(diff)) };
}

/**
 * Whether accepting `proposal` on `doc` as it is now does exactly what was previewed. Edits elsewhere in the drawing do
 * not matter; an edit to something the proposal touches (or that changes where the solver puts it) does.
 */
export function proposalStillHolds(proposal: Proposal, doc: SketchDocument): boolean {
  try {
    return sameData(diffDocuments(doc, replay(doc, proposal.commands, proposal.space)), proposal.diff);
  } catch {
    return false;
  }
}

/** Applies a proposal as one undo step, or says why not. The drawing is only touched when the answer is "applied". */
export function acceptProposal(proposal: Proposal, bus: CommandBus): "applied" | "locked" | "stale" {
  if (bus.locked) return "locked";
  if (!proposalStillHolds(proposal, bus.doc)) return "stale";
  const space = bus.activeSpace;
  bus.activeSpace = proposal.space;
  try {
    bus.execute({ type: "batch", commands: proposal.commands });
  } finally {
    bus.activeSpace = space;
  }
  return "applied";
}
