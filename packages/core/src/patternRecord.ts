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
import type { Point } from "./geometry";
import { mirrored } from "./mirror";
import { newEntityId, type Entity, type EntityId } from "./entities";
import { pathPatternCommands, pathPatternPlacements, patternPlacements, type PathPattern, type PatternSpec } from "./pattern";
import { PARAMS_TABLE, paramEnv } from "./expr";
import { withPatternExpressions, type PatternExpressions } from "./patternExpressions";
import type { TableRecord } from "./tables";

export const PATTERNS_TABLE = "patterns";

/** An array along a path as recorded: the originals are always kept (there would be nothing to follow otherwise). */
export type PathArraySpec = { kind: "path" } & Omit<PathPattern, "replaceSource">;

/** A mirror kept linked to its originals. With `line`, the axis follows that line; `a`/`b` record where it was picked. */
export interface MirrorSpec {
  kind: "mirror";
  a: Point;
  b: Point;
  line?: EntityId;
}

export type ArraySpec = PatternSpec | PathArraySpec | MirrorSpec;

export interface ArrayRecord extends TableRecord {
  spec: ArraySpec;
  sources: EntityId[];
  /** `key` names the instance (grid cell or step) and which source it repeats. */
  copies: { key: string; id: EntityId }[];
  /** Created in Sketch mode: the copies are also held by constraints. */
  constrained?: boolean;
  /** T-46: numbers of the spec that follow the drawing's variables; the spec holds what they last came to. */
  expressions?: PatternExpressions;
}

export function patternRecords(doc: SketchDocument): ArrayRecord[] {
  return doc.records(PATTERNS_TABLE).filter(isArrayRecord);
}

function isArrayRecord(r: TableRecord): r is ArrayRecord {
  const kind = (r.spec as ArraySpec | undefined)?.kind;
  return (kind === "rectangular" || kind === "circular" || kind === "path" || kind === "mirror") && Array.isArray(r.sources) && Array.isArray(r.copies);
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

function mirrorPlacements(doc: SketchDocument, sources: Entity[], spec: MirrorSpec): { key: string; entity: Entity }[] {
  const line = spec.line ? doc.get(spec.line) : undefined;
  // A deleted axis line leaves the copies where they are.
  if (spec.line && line?.type !== "line") return [];
  const { a, b } = line?.type === "line" ? line : spec;
  return sources.map((source, i) => ({ key: `m:${i}`, entity: mirrored(source, a, b) }));
}

function placementsOf(doc: SketchDocument, sources: Entity[], spec: ArraySpec): { key: string; entity: Entity; onSource?: boolean }[] {
  if (spec.kind === "path") return pathPatternPlacements(doc, sources, spec);
  if (spec.kind === "mirror") return mirrorPlacements(doc, sources, spec);
  if (spec.kind === "rectangular" && spec.direction) {
    const line = doc.get(spec.direction);
    if (line?.type !== "line") return [];
    return patternPlacements(sources, { ...spec, angle: Math.atan2(line.b.y - line.a.y, line.b.x - line.a.x) });
  }
  return patternPlacements(sources, spec);
}

/** The line, other than one being mirrored, whose ends are the two picked points. */
export function mirrorAxisLine(doc: SketchDocument, a: Point, b: Point, exclude: readonly EntityId[]): EntityId | undefined {
  const at = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6;
  return doc.all().find((e) => e.type === "line" && !exclude.includes(e.id) && ((at(e.a, a) && at(e.b, b)) || (at(e.a, b) && at(e.b, a))))?.id;
}

// A path array or linked mirror has no constraint form here: its copies follow through the record only.
const constraintsFor = (sources: Entity[], copies: Entity[], spec: ArraySpec): Command[] =>
  // Nor has a grid that follows a line: its ties would hold the old direction.
  spec.kind === "path" || spec.kind === "mirror" || (spec.kind === "rectangular" && spec.direction) ? [] : patternConstraints(sources, copies, spec).map((constraint) => ({ type: "add-constraint", constraint }));

/** The entity a spec follows besides its originals. */
const guideOf = (spec: ArraySpec): EntityId | undefined => (spec.kind === "path" ? spec.path : spec.kind === "mirror" ? spec.line : spec.kind === "rectangular" ? spec.direction : undefined);

const hasAny = (expressions?: PatternExpressions): boolean => !!expressions && Object.keys(expressions).length > 0;

/** The array as one batch: the copies, the record, and in Sketch mode the constraints that tie them. */
export function createPatternCommands(doc: SketchDocument, ids: readonly EntityId[], spec: ArraySpec, constrained = false, expressions?: PatternExpressions): Command[] {
  const guide = guideOf(spec);
  const sources = sourcesOf(doc, ids.filter((id) => id !== guide));
  if (sources.length === 0) return [];
  const placed = placementsOf(doc, sources, spec).filter((p) => !p.onSource);
  if (placed.length === 0) return [];
  const copies = placed.map((p) => ({ ...p.entity, id: newEntityId(), name: undefined }) as Entity);
  const record: ArrayRecord = {
    name: nextPatternName(doc),
    spec,
    sources: sources.map((s) => s.id),
    copies: placed.map((p, i) => ({ key: p.key, id: copies[i].id })),
    ...(constrained ? { constrained: true } : {}),
    ...(hasAny(expressions) ? { expressions } : {}),
  };
  return [
    ...copies.map((entity): Command => ({ type: "add-entity", entity })),
    { type: "put-table-record", table: PATTERNS_TABLE, record },
    ...(constrained ? constraintsFor(sources, copies, spec) : []),
  ];
}

/**
 * T-35: an array along a path, as its tool and the Pattern panel both make it.
 * `linked` records it (SK-09) and so always keeps the originals; otherwise the
 * copies are plain entities and `replaceSource` may delete the originals.
 */
export function pathArrayCommands(doc: SketchDocument, ids: readonly EntityId[], spec: PathPattern, linked: boolean, expressions?: PatternExpressions): Command[] {
  if (!linked) return pathPatternCommands(doc, [...ids], spec);
  const { replaceSource: _dropped, ...path } = spec;
  return createPatternCommands(doc, ids, { kind: "path", ...path }, false, expressions);
}

/** A copy as its placement says, keeping what makes it itself (id, name, layer). */
const replaced = (placed: Entity, old: Entity): Entity => ({ ...placed, id: old.id, name: old.name, layer: old.layer }) as Entity;

/**
 * New parameters for a pattern. Copies that still exist keep their ids; a copy
 * the user deleted stays deleted; instances the pattern no longer has go.
 * `expressions` replaces the recorded ones; left out, they stay. `newId` names
 * what is added (by default a fresh random id).
 */
export function updatePatternCommands(doc: SketchDocument, name: string, spec: ArraySpec, expressions?: PatternExpressions, newId?: (part: string) => string): Command[] {
  const record = patternRecords(doc).find((r) => r.name === name);
  if (!record) return [];
  const sources = sourcesOf(doc, record.sources);
  if (sources.length !== record.sources.length) return [];
  const placed = placementsOf(doc, sources, spec);
  // A path that is gone or too short places nothing: keep the pattern rather than delete every copy.
  if (placed.length === 0 && guideOf(spec)) return [];
  const known = new Map(record.copies.map((c) => [c.key, c.id]));
  const commands: Command[] = [];
  const copies: ArrayRecord["copies"] = [];
  const now: Entity[] = [];
  const fresh: Command[] = [];
  for (const p of placed) {
    const id = known.get(p.key);
    if (!id && p.onSource) continue;
    const old = id ? doc.get(id) : undefined;
    if (id && !old) {
      copies.push({ key: p.key, id });
      continue;
    }
    const entity = old ? replaced(p.entity, old) : ({ ...p.entity, id: newId?.(p.key) ?? newEntityId(), name: undefined } as Entity);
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
  if (newId) tie.forEach((c, i) => c.type === "add-constraint" && (c.constraint = { ...c.constraint, id: newId(`tie${i}`) }));
  const { expressions: recorded, ...rest } = record;
  const formulas = expressions ?? recorded;
  return [
    ...drop,
    ...(gone.length ? [{ type: "delete-entities", ids: gone } as Command] : []),
    ...commands,
    ...fresh,
    { type: "put-table-record", table: PATTERNS_TABLE, record: { ...rest, spec, copies, ...(hasAny(formulas) ? { expressions: formulas } : {}) } },
    ...tie,
  ];
}

/** The recorded arrays that follow variables. */
export const patternsWithExpressions = (doc: SketchDocument): string[] => patternRecords(doc).filter((r) => hasAny(r.expressions)).map((r) => r.name);

/**
 * T-46: what brings a pattern up to date with the variables; empty when its numbers have not changed. The bus runs
 * this inside the command that changed the variable, and again on redo, so new copies get ids made from the pattern
 * and the instance: a later step in the redo history that names a copy must still find it.
 */
export function followPatternParams(doc: SketchDocument, name: string): Command[] {
  const record = patternRecords(doc).find((r) => r.name === name);
  if (!record?.expressions) return [];
  const spec = withPatternExpressions(record.spec, record.expressions, paramEnv(doc.records(PARAMS_TABLE)));
  if (JSON.stringify(spec) === JSON.stringify(record.spec)) return [];
  return updatePatternCommands(doc, name, spec, undefined, (part) => {
    let id = `${name}-${record.sources[0]}-${part}`;
    while (doc.get(id) || doc.getConstraint(id)) id += "_";
    return id;
  });
}

/** Forgets the pattern; the copies stay as ordinary entities. */
export function explodePatternCommands(name: string): Command[] {
  return [{ type: "delete-table-record", table: PATTERNS_TABLE, name }];
}

/** What a pattern's copies are computed from. */
const inputsOf = (r: ArrayRecord): EntityId[] => {
  const guide = guideOf(r.spec);
  return guide ? [...r.sources, guide] : r.sources;
};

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
