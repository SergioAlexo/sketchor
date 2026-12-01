import type { TableRecord } from "./tables";

/**
 * X-09: an entity the importer doesn't model (PROXY, 3DSOLID, ACAD_TABLE,
 * anything unknown), kept as its raw group-code pairs in the `foreign`
 * table so opening and re-saving a colleague's DXF doesn't silently delete
 * it. It is invisible and untouchable in Sketchor; the AC1032 writer puts it
 * back unchanged (new handle, owner = model space; XDICTIONARY / reactor /
 * cross-object handle references are dropped, as they can't be remapped).
 * Coordinates stay in the source file's unit (`units`, an `$INSUNITS` code):
 * the writer only emits a record when the output unit matches, since opaque
 * geometry cannot be rescaled.
 */
export interface ForeignRecord extends TableRecord {
  /** Set for kept document data from the OBJECTS section (then `type` is "OBJECTS" and `pairs` is empty). */
  objects?: ForeignObjects;
  /** DXF record type, e.g. "PROXY_ENTITY". */
  type: string;
  layer: string;
  pairs: [number, string][];
  /** `$INSUNITS` the pairs are expressed in. */
  units: number;
  /** The CLASSES-section entry this type needs (group pairs), carried on the first record of its type. */
  cls?: [number, string][];
}

/** Group codes that hold handles pointing at other objects: dropped on write (they cannot be remapped). */
function isRefCode(code: number): boolean {
  return code >= 330 && code <= 369;
}

/** The record as AC1032 text with a fresh handle and model-space owner. */
export function foreignEntityText(rec: ForeignRecord, handle: string, owner: string): string {
  let out = `0\n${rec.type}\n5\n${handle}\n330\n${owner}\n`;
  let skipGroup = false;
  for (const [code, value] of rec.pairs) {
    if (code === 102) {
      // `102 {APP_NAME ... 102 }` reactor / xdictionary blocks reference other objects.
      skipGroup = value.trim().startsWith("{");
      continue;
    }
    if (skipGroup) continue;
    if (code === 0 || code === 5 || isRefCode(code)) continue;
    out += `${code}\n${value}\n`;
  }
  return out;
}

export function foreignClassText(rec: ForeignRecord): string {
  return rec.cls ? "0\nCLASS\n" + rec.cls.map(([c, v]) => `${c}\n${v}\n`).join("") : "";
}

// ------------------------------------------------------------ OBJECTS (X-09)

/** One OBJECTS-section record of a kept tree: its handle in the source file, its type, and its raw pairs. */
export interface ForeignObject {
  handle: string;
  type: string;
  pairs: [number, string][];
}

/**
 * Another application's document data: one entry of the root (named object)
 * dictionary that Sketchor does not write itself, with the XRECORD /
 * DICTIONARY tree under it. Stored as a `foreign` record with `objects` set
 * (and no geometry), so it rides the same table and is written back by the
 * AC1032 writer under a fresh handle. Unit-independent: no coordinates.
 */
export interface ForeignObjects {
  /** The root dictionary key, e.g. "MYAPP_SETTINGS". */
  entry: string;
  /** Hard-owner (360) rather than soft-owner (350) entry in the root dictionary. */
  hardOwner?: boolean;
  /** The tree, root first. */
  records: ForeignObject[];
}

const KEEP_OBJECT_TYPES = new Set(["XRECORD", "DICTIONARY"]);
const MAX_KEPT_OBJECTS = 10_000;

/** Root-dictionary keys Sketchor writes or regenerates itself (never kept as foreign). */
function ownsEntry(name: string, ownKeys: ReadonlySet<string>): boolean {
  const n = name.toUpperCase();
  return n.startsWith("ACAD_") || n.startsWith("ACDB") || n.startsWith("ACAD") || ownKeys.has(n);
}

/**
 * The root-dictionary entries of an OBJECTS section that belong to another
 * application and consist only of XRECORDs and DICTIONARYs (an entry whose
 * tree reaches any other object type is left out whole — it may depend on
 * entities or tables we cannot re-link). Never throws; cycle- and size-capped.
 */
export function collectForeignObjects(records: readonly { type: string; pairs: readonly { code: number; value: string }[] }[], ownKeys: readonly string[] = []): ForeignObjects[] {
  const own = new Set(ownKeys.map((k) => k.toUpperCase()));
  const byHandle = new Map<string, { type: string; pairs: readonly { code: number; value: string }[] }>();
  for (const r of records) {
    const h = r.pairs.find((p) => p.code === 5)?.value.trim().toUpperCase();
    if (h && !byHandle.has(h)) byHandle.set(h, r);
  }
  const root = records.find((r) => r.type === "DICTIONARY");
  if (!root) return [];
  const rootHandle = root.pairs.find((p) => p.code === 5)?.value.trim().toUpperCase() ?? "";
  const entries = (pairs: readonly { code: number; value: string }[]): { name: string; handle: string; hard: boolean }[] => {
    const out: { name: string; handle: string; hard: boolean }[] = [];
    for (let i = 0; i + 1 < pairs.length; i++) {
      if (pairs[i].code !== 3) continue;
      const next = pairs[i + 1];
      if (next.code === 350 || next.code === 360) out.push({ name: pairs[i].value, handle: next.value.trim().toUpperCase(), hard: next.code === 360 });
    }
    return out;
  };
  const out: ForeignObjects[] = [];
  let total = 0;
  for (const e of entries(root.pairs)) {
    if (!e.name.trim() || ownsEntry(e.name, own)) continue;
    const seen = new Set<string>([rootHandle]);
    const tree: ForeignObject[] = [];
    const queue = [e.handle];
    let ok = true;
    while (queue.length > 0 && ok) {
      const h = queue.shift()!;
      if (seen.has(h)) continue;
      seen.add(h);
      const r = byHandle.get(h);
      if (!r || !KEEP_OBJECT_TYPES.has(r.type) || total + tree.length >= MAX_KEPT_OBJECTS) {
        ok = false;
        break;
      }
      tree.push({ handle: h, type: r.type, pairs: r.pairs.map((p) => [p.code, p.value] as [number, string]) });
      if (r.type === "DICTIONARY") for (const c of entries(r.pairs)) queue.push(c.handle);
    }
    if (!ok || tree.length === 0) continue;
    total += tree.length;
    out.push({ entry: e.name, ...(e.hard ? { hardOwner: true } : {}), records: tree });
  }
  return out;
}

/**
 * The kept tree as AC1032 OBJECTS text under fresh handles. Owners and
 * dictionary entries inside the tree are remapped; any other handle reference
 * (a pointer to an entity or table record of the source file) is dropped, as
 * is a dictionary entry whose target is not in the tree. Returns the root's new
 * handle for the root dictionary entry.
 */
export function foreignObjectsText(objs: ForeignObjects, alloc: () => string, rootDict: string): { handle: string; text: string } {
  const map = new Map<string, string>();
  for (const r of objs.records) map.set(r.handle, alloc());
  let text = "";
  objs.records.forEach((r, idx) => {
    // The root's owner is the root dictionary; others keep their (remapped) owner or fall back to the tree root.
    const ownerOld = r.pairs.find(([c]) => c === 330)?.[1].trim().toUpperCase();
    const owner = idx === 0 ? rootDict : (ownerOld && map.get(ownerOld)) || map.get(objs.records[0].handle)!;
    text += `0\n${r.type}\n5\n${map.get(r.handle)}\n330\n${owner}\n`;
    let skipGroup = false;
    let ownerSkipped = false;
    for (let i = 0; i < r.pairs.length; i++) {
      const [code, value] = r.pairs[i];
      if (code === 102) {
        skipGroup = value.trim().startsWith("{");
        continue;
      }
      if (skipGroup || code === 0 || code === 5) continue;
      if (code === 330 && !ownerSkipped) {
        ownerSkipped = true;
        continue;
      }
      if (r.type === "DICTIONARY" && code === 3) {
        const next = r.pairs[i + 1];
        const target = next && (next[0] === 350 || next[0] === 360) ? map.get(next[1].trim().toUpperCase()) : undefined;
        if (target) text += `3\n${value}\n${next[0]}\n${target}\n`;
        if (next && (next[0] === 350 || next[0] === 360)) i++;
        continue;
      }
      if (isRefCode(code) || (code >= 320 && code <= 329) || (code >= 390 && code <= 399) || (code >= 480 && code <= 481) || code === 1005) {
        const m = map.get(value.trim().toUpperCase());
        if (m) text += `${code}\n${m}\n`;
        continue;
      }
      text += `${code}\n${value}\n`;
    }
  });
  return { handle: map.get(objs.records[0].handle)!, text };
}
