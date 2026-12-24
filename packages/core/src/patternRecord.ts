/**
 * SK-09: an array that stays an array. The `patterns` table keeps what was
 * arrayed, how, and which entity is which copy, so the count and spacing can be
 * changed later without losing the copies' ids (and whatever refers to them),
 * and the copies follow edits to the originals.
 */
import { patternConstraints } from "./associative";
import type { Command } from "./commands";
import { constraintEntityIds } from "./constraints";
import type { SketchDocument } from "./document";
import { newEntityId, type Entity, type EntityId } from "./entities";
import { pathPatternPlacements, patternPlacements, type PathPattern, type PatternSpec } from "./pattern";
import type { TableRecord } from "./tables";

export const PATTERNS_TABLE = "patterns";

/** An array along a path as recorded: the originals are always kept (there would be nothing to follow otherwise). */
export type PathArraySpec = { kind: "path" } & Omit<PathPattern, "replaceSource">;

export type ArraySpec = PatternSpec | PathArraySpec;

export interface ArrayRecord extends TableRecord {
  spec: ArraySpec;
  sources: EntityId[];
  /** `key` names the instance (grid cell or step) and which source it repeats. */
  copies: { key: string; id: EntityId }[];
  /** Created in Sketch mode: the copies are also held by constraints. */
  constrained?: boolean;
}

export function patternRecords(doc: SketchDocument): ArrayRecord[] {
  return doc.records(PATTERNS_TABLE).filter(isArrayRecord);
}

function isArrayRecord(r: TableRecord): r is ArrayRecord {
  const kind = (r.spec as ArraySpec | undefined)?.kind;
  return (kind === "rectangular" || kind === "circular" || kind === "path") && Array.isArray(r.sources) && Array.isArray(r.copies);
}

/** The pattern an entity belongs to, as an original or a copy. */
export function patternOf(doc: SketchDocument, id: EntityId): ArrayRecord | null {
  const records = patternRecords(doc);
  return records.find((r) => r.copies.some((c) => c.id === id)) ?? records.find((r) => r.sources.includes(id)) ?? null;
}

function nextPatternName(doc: SketchDocument): string {
  let i = 1;
  while (doc.hasRecord(PATTERNS_TABLE, `P${i}`)) i += 1;
  return `P${i}`;
}

function sourcesOf(doc: SketchDocument, ids: readonly EntityId[]): Entity[] {
  return ids.map((id) => doc.get(id)).filter((e): e is Entity => !!e);
}

const placementsOf = (doc: SketchDocument, sources: Entity[], spec: ArraySpec): { key: string; entity: Entity }[] =>
  spec.kind === "path" ? pathPatternPlacements(doc, sources, spec) : patternPlacements(sources, spec);

// A path array has no constraint form: its copies follow through the record only.
const constraintsFor = (sources: Entity[], copies: Entity[], spec: ArraySpec): Command[] =>
  spec.kind === "path" ? [] : patternConstraints(sources, copies, spec).map((constraint) => ({ type: "add-constraint", constraint }));

/** The array as one batch: the copies, the record, and in Sketch mode the constraints that tie them. */
export function createPatternCommands(doc: SketchDocument, ids: readonly EntityId[], spec: ArraySpec, constrained = false): Command[] {
  const sources = sourcesOf(doc, spec.kind === "path" ? ids.filter((id) => id !== spec.path) : ids);
  if (sources.length === 0) return [];
  const placed = placementsOf(doc, sources, spec);
  if (placed.length === 0) return [];
  const copies = placed.map((p) => ({ ...p.entity, id: newEntityId(), name: undefined }) as Entity);
  const record: ArrayRecord = {
    name: nextPatternName(doc),
    spec,
    sources: sources.map((s) => s.id),
    copies: placed.map((p, i) => ({ key: p.key, id: copies[i].id })),
    ...(constrained ? { constrained: true } : {}),
  };
  return [
    ...copies.map((entity): Command => ({ type: "add-entity", entity })),
    { type: "put-table-record", table: PATTERNS_TABLE, record },
    ...(constrained ? constraintsFor(sources, copies, spec) : []),
  ];
}

/** A copy as its placement says, keeping what makes it itself (id, name, layer). */
const replaced = (placed: Entity, old: Entity): Entity => ({ ...placed, id: old.id, name: old.name, layer: old.layer }) as Entity;

/**
 * New parameters for a pattern. Copies that still exist keep their ids; a copy
 * the user deleted stays deleted; instances the pattern no longer has go.
 */
export function updatePatternCommands(doc: SketchDocument, name: string, spec: ArraySpec): Command[] {
  const record = patternRecords(doc).find((r) => r.name === name);
  if (!record) return [];
  const sources = sourcesOf(doc, record.sources);
  if (sources.length !== record.sources.length) return [];
  const placed = placementsOf(doc, sources, spec);
  // A path that is gone or too short places nothing: keep the pattern rather than delete every copy.
  if (placed.length === 0 && spec.kind === "path") return [];
  const known = new Map(record.copies.map((c) => [c.key, c.id]));
  const commands: Command[] = [];
  const copies: ArrayRecord["copies"] = [];
  const now: Entity[] = [];
  const fresh: Command[] = [];
  for (const p of placed) {
    const id = known.get(p.key);
    const old = id ? doc.get(id) : undefined;
    if (id && !old) {
      copies.push({ key: p.key, id });
      continue;
    }
    const entity = old ? replaced(p.entity, old) : ({ ...p.entity, id: newEntityId(), name: undefined } as Entity);
    (old ? commands : fresh).push(old ? { type: "update-entity", entity } : { type: "add-entity", entity });
    copies.push({ key: p.key, id: entity.id });
    now.push(entity);
  }
  const kept = new Set(copies.map((c) => c.id));
  const gone = record.copies.map((c) => c.id).filter((id) => !kept.has(id) && doc.get(id));

  // The old ties describe the old spacing: drop every constraint that reaches a copy from inside the pattern.
  const ours = new Set([...record.sources, ...record.copies.map((c) => c.id)]);
  const copyIds = new Set(record.copies.map((c) => c.id));
  const drop: Command[] = record.constrained
    ? doc
        .constraints()
        .filter((c) => {
          const ids = constraintEntityIds(c);
          return ids.some((id) => copyIds.has(id)) && ids.every((id) => ours.has(id));
        })
        .map((c) => ({ type: "remove-constraint", id: c.id }))
    : [];
  // Constraints are made per whole instance, so only an unbroken grid can be tied again.
  const tie = record.constrained && now.length === placed.length ? constraintsFor(sources, now, spec) : [];
  return [
    ...drop,
    ...(gone.length ? [{ type: "delete-entities", ids: gone } as Command] : []),
    ...commands,
    ...fresh,
    { type: "put-table-record", table: PATTERNS_TABLE, record: { ...record, spec, copies } },
    ...tie,
  ];
}

/** Forgets the pattern; the copies stay as ordinary entities. */
export function explodePatternCommands(name: string): Command[] {
  return [{ type: "delete-table-record", table: PATTERNS_TABLE, name }];
}

/** What a pattern's copies are computed from. */
const inputsOf = (r: ArrayRecord): EntityId[] => (r.spec.kind === "path" ? [...r.sources, r.spec.path] : r.sources);

/** Every pattern's inputs as they are now (for the bus to see what a command changed). */
export function patternSnapshot(doc: SketchDocument): Map<EntityId, Entity> {
  const out = new Map<EntityId, Entity>();
  for (const r of patternRecords(doc)) for (const e of sourcesOf(doc, inputsOf(r))) out.set(e.id, e);
  return out;
}

/** Updated copies for patterns whose originals a command changed. */
export function followPatternSources(doc: SketchDocument, before: ReadonlyMap<EntityId, Entity>): Entity[] {
  if (before.size === 0) return [];
  const out: Entity[] = [];
  for (const record of patternRecords(doc)) {
    if (!inputsOf(record).some((id) => before.has(id) && doc.get(id) !== before.get(id))) continue;
    const sources = sourcesOf(doc, record.sources);
    if (sources.length !== record.sources.length) continue;
    const ids = new Map(record.copies.map((c) => [c.key, c.id]));
    for (const p of placementsOf(doc, sources, record.spec)) {
      const old = doc.get(ids.get(p.key) ?? "");
      if (old && !record.sources.includes(old.id)) out.push(replaced(p.entity, old));
    }
  }
  return out;
}
