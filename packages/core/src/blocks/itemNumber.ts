import type { SketchDocument } from "../document";
import type { DimensionEntity, EntityId, InsertEntity } from "../entities";
import { setItemNumberSource, type DimHost } from "../dimensions/context";
import { dimStyleFor, resolveGeometry } from "../dimensions/resolve";
import { kindBounds, kindHitDistance } from "../kinds/registry";
import { surfaceOf } from "../modelling/sketchOf";
import { withBlocks } from "./context";
import { attributeValue, getBlock } from "./evaluate";
import { partsListSpec, tableOf, type TableSpec } from "./table";
import type { BlockDefinition } from "./types";

/**
 * D-05: the item number of a placed block, as its parts list shows it. A
 * balloon reads it through the `{{obj:<insert id>.item}}` field, so it follows
 * the list: renumber or reorder the rows and every balloon changes.
 *
 * The list is the parts list placed in the drawing (a table with "Item" and
 * "Block" columns). When none is placed, the numbers are the ones a new list
 * of the whole drawing would give. A part missing from a placed list has no
 * number (the balloon shows `?`), because a made-up one would be read as real.
 */

const column = (spec: TableSpec, name: string): number => spec.headers.findIndex((h) => h.trim().toLowerCase() === name);

const defOf = (doc: SketchDocument, name: string): BlockDefinition | undefined => getBlock(doc, name);

const isTableInsert = (doc: SketchDocument, i: InsertEntity): boolean => !!tableOf(defOf(doc, i.block));

/** The parts lists placed in the drawing, in document order. */
export function placedPartsLists(doc: SketchDocument): TableSpec[] {
  const names = new Set<string>();
  for (const e of doc.all()) if (e.type === "insert") names.add(e.block);
  return [...names].map((n) => tableOf(defOf(doc, n))).filter((t): t is TableSpec => !!t && column(t, "item") >= 0 && column(t, "block") >= 0);
}

/** The item cell of `insert`'s row in `list`, or null when it has none. */
export function itemInList(doc: SketchDocument, list: TableSpec, insert: InsertEntity): string | null {
  const block = column(list, "block");
  const rows = list.rows.filter((r) => r[block]?.trim() === insert.block);
  const defs = new Map((defOf(doc, insert.block)?.attributeDefs ?? []).map((a) => [a.tag, a]));
  // Only columns named after one of this block's own attributes tell its rows apart; the user may have added others.
  const exact = rows.filter((r) => list.headers.every((tag, c) => {
    const def = defs.get(tag);
    return !def || (r[c] ?? "").trim() === attributeValue(def, insert).trim();
  }));
  // A corrected description must not unlink the only row this block has.
  const row = exact[0] ?? (rows.length === 1 ? rows[0] : undefined);
  return row?.[column(list, "item")]?.trim() || null;
}

const cache = new WeakMap<SketchDocument, { revision: number; lists: TableSpec[]; items: Map<EntityId, string | null> }>();

/** The item number of the block instance `id`, or null (not an insert, a table, or not on the list). */
export function itemNumberOf(doc: SketchDocument, id: EntityId): string | null {
  let c = cache.get(doc);
  if (!c || c.revision !== doc.revision) {
    const placed = placedPartsLists(doc);
    const fresh = placed.length ? null : partsListSpec(doc);
    c = { revision: doc.revision, lists: fresh ? [fresh] : placed, items: new Map() };
    cache.set(doc, c);
  }
  const known = c.items.get(id);
  if (known !== undefined) return known;
  const e = doc.get(id);
  let item: string | null = null;
  if (e?.type === "insert" && !isTableInsert(doc, e)) {
    for (const list of c.lists) {
      item = itemInList(doc, list, e);
      if (item !== null) break;
    }
  }
  c.items.set(id, item);
  return item;
}

/** The text of a balloon that follows the parts list. */
export function itemField(id: EntityId): string {
  return `{{obj:${id}.item}}`;
}

const isDocument = (host: DimHost): host is SketchDocument => "all" in host && "revision" in host;

setItemNumberSource((host, id) => (isDocument(host) ? itemNumberOf(host, id) : null));

/**
 * An existing balloon made to follow the parts list: its number becomes the
 * field of the block whose drawn geometry is nearest the arrow tip (within one
 * arrow length, or the tip inside the block's box). Null when no block with a
 * number is there.
 */
export function linkBalloon(doc: SketchDocument, d: DimensionEntity): DimensionEntity | null {
  if (d.kind !== "leader" || !d.balloon || d.defPoints.length < 2) return null;
  return withBlocks(doc, () => {
    const tip = resolveGeometry(d, (id) => doc.get(id)).pts[0];
    const reach = dimStyleFor(d, doc).arrowSize * (d.scale ?? 1);
    let best: { id: EntityId; distance: number; area: number } | null = null;
    for (const e of doc.all()) {
      if (e.type !== "insert" || surfaceOf(e) !== surfaceOf(d) || itemNumberOf(doc, e.id) === null) continue;
      const box = kindBounds(e);
      if (!box || tip.x < box.minX - reach || tip.x > box.maxX + reach || tip.y < box.minY - reach || tip.y > box.maxY + reach) continue;
      const distance = kindHitDistance(e, tip);
      const area = (box.maxX - box.minX) * (box.maxY - box.minY);
      if (!best || distance < best.distance - 1e-9 || (Math.abs(distance - best.distance) <= 1e-9 && area < best.area)) best = { id: e.id, distance, area };
    }
    return best ? { ...d, textOverride: itemField(best.id) } : null;
  });
}
