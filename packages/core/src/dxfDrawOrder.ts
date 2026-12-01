import type { Entity, EntityId } from "./entities";
import { withDrawOrder } from "./drawOrder";

/**
 * H-08: AutoCAD's DRAWORDER. A file keeps it in `SORTENTSTABLE` objects: pairs of (331 entity handle, 5 sort
 * handle). Entities paint in ascending sort-handle order, one that is not listed using its own handle. Sketchor
 * paints in document order, so an import simply puts the entities in that order.
 */

interface RawRecord {
  type: string;
  pairs: readonly { code: number; value: string }[];
}

const key = (handle: string): string => handle.toUpperCase().padStart(16, "0");

/** Entity handle -> sort handle, from every SORTENTSTABLE among the OBJECTS records. */
export function readSortents(objects: readonly RawRecord[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of objects) {
    if (r.type !== "SORTENTSTABLE") continue;
    // The pairs follow the subclass marker; before it, 5 is the table's own handle.
    const start = r.pairs.findIndex((p) => p.code === 100 && p.value.trim() === "AcDbSortentsTable");
    if (start < 0) continue;
    for (let i = start + 1; i + 1 < r.pairs.length; i++) {
      const a = r.pairs[i];
      const b = r.pairs[i + 1];
      if (a.code !== 331 || b.code !== 5) continue;
      const entity = a.value.trim().toUpperCase();
      const sort = b.value.trim().toUpperCase();
      if (/^[0-9A-F]{1,16}$/.test(entity) && /^[0-9A-F]{1,16}$/.test(sort)) out.set(entity, sort);
      i++;
    }
  }
  return out;
}

/**
 * `entities` in the order the table paints them. Unchanged (the same array) when the table names none of them.
 * When it does, the file's table is the current truth, so any stored `drawOrder` is dropped.
 */
export function sortByDrawOrderTable(entities: Entity[], handleToId: ReadonlyMap<string, EntityId>, table: ReadonlyMap<string, string>): Entity[] {
  if (table.size === 0) return entities;
  const handleOf = new Map<EntityId, string>();
  for (const [handle, id] of handleToId) handleOf.set(id, handle);
  if (!entities.some((e) => table.has(handleOf.get(e.id) ?? ""))) return entities;
  // An entity without a handle of its own (one of several made from a record) stays with the one before it.
  let last = key("0");
  const keyed = entities.map((e) => {
    const handle = handleOf.get(e.id);
    if (handle !== undefined) last = key(table.get(handle) ?? handle);
    return { e, k: last };
  });
  keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  return keyed.map((x) => withDrawOrder(x.e, 0));
}
