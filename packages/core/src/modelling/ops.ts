import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import { featureList, FEATURES_TABLE, type FeatureRecord, type FeatureValue } from "./features";

/**
 * The feature commands are macros over table commands, as `layouts/ops.ts` and `blocks/ops.ts` are: one undo step each, and
 * the inverse logic stays in the primitives. `null` means "refused". Renaming is `rename-table-record`: nothing refers
 * to a feature by its name.
 */

export interface FeatureChanges {
  /** Only the inputs named change; `null` removes one. */
  inputs?: Record<string, FeatureValue | null>;
  suppressed?: boolean;
}

/** The records that have to change for the features to stand in this order. */
function renumber(doc: SketchDocument, order: readonly FeatureRecord[]): Command[] {
  return order.flatMap((feature, i) => {
    const record = doc.getRecord(FEATURES_TABLE, feature.name) ?? feature;
    return record.order === i + 1 && record !== feature ? [] : [{ type: "put-table-record", table: FEATURES_TABLE, record: { ...record, order: i + 1 } } as Command];
  });
}

/** `index`: the place in the list, for a feature added above the rollback bar; absent = at the end. */
export function planAddFeature(doc: SketchDocument, feature: FeatureRecord, index?: number): Command[] | null {
  const list = featureList(doc);
  if (!feature.name || !feature.id || !feature.type || list.some((f) => f.name === feature.name || f.id === feature.id)) return null;
  const at = index === undefined ? list.length : Math.max(0, Math.min(list.length, Math.floor(index)));
  return renumber(doc, [...list.slice(0, at), feature, ...list.slice(at)]);
}

export function planUpdateFeature(doc: SketchDocument, name: string, changes: FeatureChanges): Command[] | null {
  const record = doc.getRecord(FEATURES_TABLE, name) as FeatureRecord | undefined;
  if (!record) return null;
  const next: FeatureRecord = { ...record };
  if (changes.inputs) next.inputs = Object.fromEntries(Object.entries({ ...record.inputs, ...changes.inputs }).filter(([, v]) => v !== null && v !== undefined)) as FeatureRecord["inputs"];
  if (changes.suppressed === true) next.suppressed = true;
  if (changes.suppressed === false) delete next.suppressed;
  return JSON.stringify(next) === JSON.stringify(record) ? null : [{ type: "put-table-record", table: FEATURES_TABLE, record: next }];
}

/** `names` is the new order; features it omits keep their relative order after it. */
export function planReorderFeatures(doc: SketchDocument, names: readonly string[]): Command[] | null {
  const list = featureList(doc);
  const first = [...new Set(names)].flatMap((n) => list.find((f) => f.name === n) ?? []);
  const order = [...first, ...list.filter((f) => !first.includes(f))];
  if (order.every((f, i) => f === list[i])) return null;
  return renumber(doc, order);
}

export function planDeleteFeature(doc: SketchDocument, name: string): Command[] | null {
  return doc.hasRecord(FEATURES_TABLE, name) ? [{ type: "delete-table-record", table: FEATURES_TABLE, name }] : null;
}
