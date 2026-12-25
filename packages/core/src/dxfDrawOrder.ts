import type { Entity, EntityId } from "./entities";
import { drawOrderOf, withDrawOrder } from "./drawOrder";

/**
 * H-08: AutoCAD's DRAWORDER. A file keeps it in `SORTENTSTABLE` objects: pairs of (331 entity handle, 5 sort
 * handle). Entities paint in ascending sort-handle order, one that is not listed using its own handle. Sketchor
 * paints in document order, so an import simply puts the entities in that order.
 *
 * The writer already puts entities in the file in paint order, for programs that know no such table. The table it adds
 * says the same, so AutoCAD keeps the arrangement when it (or another program) gives the entities new handles.
 */

/** One space's (or block's) SORTENTSTABLE and the extension dictionary that holds it; `handles` are its entities in paint order. */
export function sortentsText(dict: string, tableHandle: string, blockRecord: string, handles: readonly string[]): string {
  return (
    `0\nDICTIONARY\n5\n${dict}\n330\n${blockRecord}\n100\nAcDbDictionary\n280\n1\n281\n1\n3\nACAD_SORTENTS\n360\n${tableHandle}\n` +
    `0\nSORTENTSTABLE\n5\n${tableHandle}\n102\n{ACAD_REACTORS\n330\n${dict}\n102\n}\n330\n${dict}\n100\nAcDbSortentsTable\n330\n${blockRecord}\n` +
    handles.map((h) => `331\n${h}\n5\n${h}\n`).join("")
  );
}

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
 * When it does, the file's table is the current truth: a stored `drawOrder` stays only while the table agrees with it.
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
  const agrees = keyed.every((x, i) => i === 0 || drawOrderOf(keyed[i - 1].e) <= drawOrderOf(x.e));
  return keyed.map((x) => (agrees ? x.e : withDrawOrder(x.e, 0)));
}
