import type { Command } from "../commands";
import { constraintEntityIds } from "../constraints";
import type { SketchDocument } from "../document";
import type { DimensionEntity, Entity, EntityId } from "../entities";
import { spaceOf } from "../layouts/types";
import { PARAMS_TABLE, paramEnv } from "../expr";
import {
  entityOfCurve, FEATURES_TABLE, featureList, modelList, orderProblem, regionRef, regionsBySketch, regionsOfInput, sketchList, sketchShapes, SKETCHES_TABLE,
  type FeatureRecord, type FeatureValue, type ModelItem, type SketchRecord,
} from "./features";
import { planeFrame, sameFrame, type SketchPlane } from "./planes";
import { FIRST_SKETCH_ID, sketchIdOf, withSketch } from "./sketchOf";

/**
 * The commands of the feature list are macros over table and entity commands, as `layouts/ops.ts` and `blocks/ops.ts` are: one undo
 * step each, and the inverse logic stays in the primitives. `null` means "refused". Renaming is `rename-table-record`: nothing refers
 * to a sketch or a feature by its name.
 */

export interface FeatureChanges {
  /** Only the inputs named change; `null` removes one. */
  inputs?: Record<string, FeatureValue | null>;
  suppressed?: boolean;
}
export interface SketchChanges {
  /** `null` puts it back on the XY plane. */
  plane?: SketchPlane | null;
  hidden?: boolean;
}

const tableOf = (item: ModelItem): string => (item.kind === "sketch" ? SKETCHES_TABLE : FEATURES_TABLE);

/** The records that have to change for the list to stand in this order; a record not in the document yet is among them. */
function renumber(doc: SketchDocument, order: readonly ModelItem[]): Command[] {
  return order.flatMap((item, i) => {
    const table = tableOf(item);
    const record = doc.getRecord(table, item.record.name);
    return record?.order === i + 1 ? [] : [{ type: "put-table-record", table, record: { ...(record ?? item.record), order: i + 1 } } as Command];
  });
}

/** Puts `item` at `index` of the list; absent = at the end. */
function planAdd(doc: SketchDocument, item: ModelItem, index?: number): Command[] | null {
  const list = modelList(doc);
  if (!item.record.name || !item.id || doc.hasRecord(tableOf(item), item.record.name) || list.some((i) => i.id === item.id)) return null;
  const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, Math.floor(index)));
  const next = [...list.slice(0, at), item, ...list.slice(at)];
  return orderProblem(doc, next) ? null : renumber(doc, next);
}

/** `index`: the place among sketches and features, for a feature added above the rollback bar. */
export function planAddFeature(doc: SketchDocument, feature: FeatureRecord, index?: number): Command[] | null {
  return feature.type ? planAdd(doc, { kind: "feature", id: feature.id, record: feature }, index) : null;
}

export function planAddSketch(doc: SketchDocument, sketch: SketchRecord, index?: number): Command[] | null {
  // The list shows both by name, and the first sketch has one without a record.
  if (sketchList(doc).some((s) => s.name === sketch.name)) return null;
  return planAdd(doc, { kind: "sketch", id: sketch.id, record: sketch }, index);
}

export function planUpdateFeature(doc: SketchDocument, name: string, changes: FeatureChanges): Command[] | null {
  const record = doc.getRecord(FEATURES_TABLE, name) as FeatureRecord | undefined;
  if (!record) return null;
  const next: FeatureRecord = { ...record };
  if (changes.inputs) next.inputs = Object.fromEntries(Object.entries({ ...record.inputs, ...changes.inputs }).filter(([, v]) => v !== null && v !== undefined)) as FeatureRecord["inputs"];
  if (changes.suppressed === true) next.suppressed = true;
  if (changes.suppressed === false) delete next.suppressed;
  return putIfFits(doc, { kind: "feature", id: record.id, record: next });
}

export function planUpdateSketch(doc: SketchDocument, name: string, changes: SketchChanges): Command[] | null {
  const record = sketchList(doc).find((s) => s.name === name);
  if (!record) return null;
  const next: SketchRecord = { ...record };
  if (changes.plane) next.plane = changes.plane;
  if (changes.plane === null) delete next.plane;
  if (changes.hidden === true) next.hidden = true;
  if (changes.hidden === false) delete next.hidden;
  return putIfFits(doc, { kind: "sketch", id: record.id, record: next });
}

function putIfFits(doc: SketchDocument, item: ModelItem): Command[] | null {
  const list = modelList(doc);
  const before = list.find((i) => i.id === item.id);
  if (!before || JSON.stringify(before.record) === JSON.stringify(item.record)) return null;
  const next = list.map((i) => (i === before ? item : i));
  // A change may not break the order, but one that was broken already can still be edited.
  if (orderProblem(doc, next) && !orderProblem(doc, list)) return null;
  return [{ type: "put-table-record", table: tableOf(item), record: item.record }];
}

/** `ids` of sketches and features in their new order; those it omits keep their relative order after it. */
export function planReorderFeatures(doc: SketchDocument, ids: readonly string[]): Command[] | null {
  const list = modelList(doc);
  const order = reordered(list, ids);
  if (order.every((f, i) => f === list[i]) || orderProblem(doc, order)) return null;
  return renumber(doc, order);
}

export function reordered(list: readonly ModelItem[], ids: readonly string[]): ModelItem[] {
  const first = [...new Set(ids)].flatMap((id) => list.find((i) => i.id === id) ?? []);
  return [...first, ...list.filter((i) => !first.includes(i))];
}

export function planDeleteFeature(doc: SketchDocument, name: string): Command[] | null {
  return doc.hasRecord(FEATURES_TABLE, name) ? [{ type: "delete-table-record", table: FEATURES_TABLE, name }] : null;
}

/** With everything drawn in it. The last sketch stays. */
export function planDeleteSketch(doc: SketchDocument, name: string): Command[] | null {
  const list = sketchList(doc);
  const sketch = list.find((s) => s.name === name);
  if (!sketch || list.length < 2) return null;
  const ids = shapesOf(doc, sketch.id).map((e) => e.id);
  return [...leaveBehind(doc, splitLosses(doc, ids)), ...(ids.length > 0 ? [{ type: "delete-entities", ids } as Command] : []), { type: "delete-table-record", table: SKETCHES_TABLE, name }];
}

const shapesOf = (doc: SketchDocument, sketch: string): Entity[] => doc.all().filter((e) => !spaceOf(e) && sketchIdOf(e) === sketch);

/* --------------------------- moving between sketches --------------------------- */

/** What joins shapes that go with shapes that stay. */
export interface SplitLosses {
  constraints: string[];
  dimensions: EntityId[];
  /** Groups the moved shapes leave. */
  groups: string[];
}

const dimensionRefs = (d: DimensionEntity): EntityId[] => [...new Set([...(d.refs ?? []).flatMap((r) => (r ? [r.entityId] : [])), ...(d.target ? [d.target] : []), ...(d.targets ?? [])])];

/** The shapes with the dimensions that measure nothing but them, which go along. */
export function withTheirDimensions(doc: SketchDocument, ids: readonly EntityId[]): EntityId[] {
  const moving = new Set(ids);
  for (const e of doc.all()) {
    if (e.type !== "dimension" || moving.has(e.id)) continue;
    const refs = dimensionRefs(e);
    if (refs.length > 0 && refs.every((id) => moving.has(id))) moving.add(e.id);
  }
  return [...moving];
}

/** Constraints, dimensions and groups that would be cut in two if `ids` went to another sketch. */
export function splitLosses(doc: SketchDocument, ids: readonly EntityId[]): SplitLosses {
  const moving = new Set(ids);
  const cut = (refs: readonly EntityId[]): boolean => refs.some((id) => moving.has(id)) && refs.some((id) => !moving.has(id) && doc.get(id) !== undefined);
  return {
    constraints: doc.constraints().filter((c) => cut(constraintEntityIds(c))).map((c) => c.id),
    dimensions: doc.all().flatMap((e) => (e.type === "dimension" && !spaceOf(e) && cut([e.id, ...dimensionRefs(e)]) && dimensionRefs(e).length > 0 ? [e.id] : [])),
    groups: doc.groups().filter((g) => cut(doc.groupEntityIds(g.id))).map((g) => g.id),
  };
}

function leaveBehind(doc: SketchDocument, losses: SplitLosses): Command[] {
  return [
    ...losses.constraints.map((id) => ({ type: "remove-constraint", id }) as Command),
    ...(losses.dimensions.length > 0 ? [{ type: "delete-entities", ids: losses.dimensions } as Command] : []),
    ...losses.groups.filter((id) => doc.getGroup(id)).map((groupId) => ({ type: "ungroup", groupId }) as Command),
  ];
}

/**
 * Shapes keep their id and their coordinates, so what was built from them follows. A feature made of a whole sketch that loses shapes
 * is pinned to the regions it has now. What {@link splitLosses} lists is removed; whoever asks should have shown it first.
 */
export function planMoveToSketch(doc: SketchDocument, ids: readonly EntityId[], sketch: string): Command[] | null {
  if (!sketchList(doc).some((s) => s.id === sketch)) return null;
  const all = withTheirDimensions(doc, ids.filter((id) => doc.get(id) && !spaceOf(doc.get(id)!)));
  const moving = all.filter((id) => sketchIdOf(doc.get(id)!) !== sketch);
  if (moving.length === 0) return null;
  const losses = splitLosses(doc, all);
  const lost = new Set(losses.dimensions);
  const commands: Command[] = [
    ...pinned(doc, new Set(moving)),
    ...leaveBehind(doc, losses),
    ...moving.filter((id) => !lost.has(id)).map((id) => ({ type: "update-entity", entity: withSketch(doc.get(id)!, sketch) }) as Command),
  ];
  return movedAbove(doc, new Set(moving), sketch) ? null : commands;
}

/** A feature that stands above `sketch` and is made from shapes about to move there. */
export function movedAbove(doc: SketchDocument, moving: ReadonlySet<EntityId>, sketch: string): ModelItem | null {
  const list = modelList(doc);
  const to = list.findIndex((i) => i.id === sketch);
  const wholes = new Set([...moving].map((id) => sketchIdOf(doc.get(id)!)));
  return (
    list.slice(0, to).find(
      (item) =>
        item.kind === "feature" &&
        Object.values(item.record.inputs).some((v) => {
          if (Array.isArray(v)) return v.some((ref) => typeof ref === "object" && (ref as { curves: string[] }).curves.some((c) => moving.has(entityOfCurve(c))));
          const whole = wholeSketch(v);
          return whole !== null && wholes.has(whole);
        }),
    ) ?? null
  );
}

const wholeSketch = (v: FeatureValue): string | null => (v === "all" ? FIRST_SKETCH_ID : typeof v === "object" && "sketch" in v ? v.sketch : null);

function pinned(doc: SketchDocument, moving: ReadonlySet<EntityId>): Command[] {
  const from = new Set([...moving].map((id) => sketchIdOf(doc.get(id)!)));
  const features = featureList(doc).filter((f) => Object.values(f.inputs).some((v) => from.has(wholeSketch(v) ?? "")));
  if (features.length === 0) return [];
  const regions = [...regionsBySketch(sketchShapes(doc)).values()].flatMap((r) => r ?? []);
  return features.flatMap((f) => {
    const inputs: Record<string, FeatureValue> = {};
    for (const [key, v] of Object.entries(f.inputs)) {
      const whole = wholeSketch(v);
      const now = whole !== null && from.has(whole) ? regionsOfInput(v, regions) : null;
      if (now && "regions" in now && now.regions.length > 0) inputs[key] = now.regions.map(regionRef);
    }
    return Object.keys(inputs).length > 0 ? [{ type: "update-feature", name: f.name, changes: { inputs } } as Command] : [];
  });
}

/** Whether two sketches lie on one plane, as far as the document alone can tell: on the same face counts, two faces that happen to agree do not. */
export function samePlane(doc: SketchDocument, a: SketchRecord, b: SketchRecord): boolean {
  if (JSON.stringify(a.plane) === JSON.stringify(b.plane)) return true;
  const env = paramEnv(doc.records(PARAMS_TABLE));
  const [f, g] = [a, b].map((s) => planeFrame(s.plane, env, null));
  return "frame" in f && "frame" in g && sameFrame(f.frame, g.frame);
}

/** All of `from` goes into `into`, on the same plane; then `from` is gone. */
export function planMergeSketches(doc: SketchDocument, from: string, into: string): Command[] | null {
  const list = sketchList(doc);
  const [a, b] = [list.find((s) => s.name === from), list.find((s) => s.name === into)];
  if (!a || !b || a === b || !samePlane(doc, a, b)) return null;
  const ids = shapesOf(doc, a.id).map((e) => e.id);
  const move = ids.length > 0 ? planMoveToSketch(doc, ids, b.id) : [];
  if (!move) return null;
  return [...move, { type: "delete-table-record", table: SKETCHES_TABLE, name: a.name }];
}
