import type { Entity } from "./entities";
import type { Point } from "./geometry";
import { registerRecordRefRewriter, type TableRecord } from "./tables";

/**
 * X-09: an entity the importer doesn't model (PROXY, 3DSOLID, an unreadable ACAD_TABLE,
 * anything unknown), kept as its raw group-code pairs in the `foreign`
 * table so opening and re-saving a colleague's DXF doesn't silently delete
 * it. It is invisible and untouchable in Sketchor; the AC1032 writer puts it
 * back unchanged (new handle, owner = model space; XDICTIONARY / reactor /
 * cross-object handle references are dropped, as they can't be remapped).
 * Coordinates stay in the source file's unit (`units`, an `$INSUNITS` code):
 * in another output unit the writer rescales the types whose length groups are
 * known ({@link foreignFactor}) and leaves the rest out, since opaque geometry
 * cannot be rescaled; {@link foreignLossMessage} says what that costs.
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
  /** The layout it is drawn on (then `units` is that sheet's plot unit); absent = model space. */
  space?: string;
  /** What the anonymous block it names (`2 *D5`) draws, in mm: such a name means nothing in the next file, so the writer gives it a new block. */
  body?: { basePoint: Point; entities: Entity[] };
  /** The CLASSES-section entry this type needs (group pairs), carried on the first record of its type. */
  cls?: [number, string][];
}

/** Group codes that hold handles pointing at other objects: dropped on write (they cannot be remapped). */
function isRefCode(code: number): boolean {
  return code >= 330 && code <= 369;
}

/** `x`, `y` and `z` groups of the points with these x codes. */
const P = (...codes: number[]): number[] => codes.flatMap((c) => [c, c + 10, c + 20]);

/** The dimension kinds Sketchor has no entity for, or could not read, share AcDbDimension's points; their sizes come from the DIMSTYLE. */
const DIMENSION_LENGTHS: Record<string, readonly number[]> = {
  AcDbDimension: P(10, 11, 12),
  AcDbAlignedDimension: P(12, 13, 14),
  AcDbRotatedDimension: [],
  AcDbRadialDimension: [...P(15), 40],
  AcDbDiametricDimension: [...P(15), 40],
  AcDb2LineAngularDimension: P(13, 14, 15, 16),
  AcDb3PointAngularDimension: P(13, 14, 15),
  AcDbOrdinateDimension: P(13, 14),
  AcDbArcDimension: P(13, 14, 15, 16, 17),
  AcDbRadialDimensionLarge: P(13, 14, 15),
};

/**
 * The unmodelled types that can be rescaled: for every subclass they are made of, the groups that hold lengths or
 * positions (everything else there is a count, a flag, an angle, a ratio or a direction). A type that is not here, or a
 * record with a subclass that is not, is opaque.
 */
const LENGTH_GROUPS: Record<string, Record<string, readonly number[]>> = {
  RAY: { AcDbRay: P(10) },
  XLINE: { AcDbXline: P(10) },
  // 40 multiplies the MLINESTYLE's own offsets, which stay as they are; 41 / 42 are the distances along each miter.
  MLINE: { AcDbMline: [...P(10, 11), 40, 41, 42] },
  MESH: { AcDbSubDMesh: P(10) },
  WIPEOUT: { AcDbWipeout: P(10, 11, 12) },
  SHAPE: { AcDbShape: [...P(10), 39, 40] },
  HELIX: { AcDbSpline: [...P(10, 11), 42, 43, 44], AcDbHelix: [...P(10, 11), 40, 42] },
  DIMENSION: DIMENSION_LENGTHS,
  ARC_DIMENSION: DIMENSION_LENGTHS,
  LARGE_RADIAL_DIMENSION: DIMENSION_LENGTHS,
};

/** XDATA groups AutoCAD itself scales with an entity: world positions and displacements, distances and scale factors. */
const XDATA_LENGTHS = new Set([1011, 1021, 1031, 1012, 1022, 1032, 1041, 1042]);
/** DIMSTYLE variables that are lengths, and those that multiply one (`1070 <code>`, `1040 <value>` in a DSTYLE override list). */
const DSTYLE_LENGTHS = new Set([41, 42, 43, 44, 46, 49, 140, 141, 142, 147]);
const DSTYLE_FACTORS = new Set([143, 144]);

const isDimension = (type: string): boolean => LENGTH_GROUPS[type] === DIMENSION_LENGTHS;

/**
 * What a record's lengths must be multiplied by to be written into a file in `insUnits`: 1 = as it is (same unit, or one
 * of the two is unitless), null = it cannot be written (another unit, and nobody knows which of its numbers are lengths).
 */
export function foreignFactor(rec: ForeignRecord, insUnits: number, mmPerUnit: Readonly<Record<number, number>>): number | null {
  if (rec.units === insUnits || rec.units === 0 || insUnits === 0) return 1;
  const from = mmPerUnit[rec.units];
  const to = mmPerUnit[insUnits];
  const known = LENGTH_GROUPS[rec.type.toUpperCase()];
  if (!from || !to || !known) return null;
  let sawOwn = false;
  for (const [code, value] of rec.pairs) {
    if (code >= 1000) break;
    if (code !== 100) continue;
    const sub = value.trim();
    if (sub === "AcDbEntity") continue;
    if (!known[sub]) return null;
    sawOwn = true;
  }
  return sawOwn ? from / to : null;
}

/** What saving in `insUnits` leaves out of the file, as one sentence for the user; null when nothing. `"r12"`: R12 has no record for any of them. */
export function foreignLossMessage(records: readonly ForeignRecord[], insUnits: number | "r12", mmPerUnit: Readonly<Record<number, number>>, paperUnits?: number): string | null {
  const lost = records.filter((r) => !r.objects && (insUnits === "r12" || foreignFactor(r, r.space !== undefined ? (paperUnits ?? insUnits) : insUnits, mmPerUnit) === null));
  if (lost.length === 0) return null;
  const counts = new Map<string, number>();
  for (const r of lost) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  const list = [...counts].sort((a, b) => b[1] - a[1]).map(([type, n]) => `${n} ${type}`);
  const shown = list.length > 4 ? [...list.slice(0, 4), "..."] : list;
  const why = insUnits === "r12" ? "DXF R12 cannot hold them" : "they cannot be converted to another unit; save in the unit the file was opened in to keep them";
  return `${lost.length} ${lost.length === 1 ? "object" : "objects"} from the opened file ${lost.length === 1 ? "was" : "were"} left out (${shown.join(", ")}): ${why}`;
}

const scaledText = (value: string, k: number): string => {
  const v = Number(value);
  // 15 digits: the last one or two of a float product are noise ("25.400000000000002").
  return Number.isFinite(v) ? String(Number((v * k).toPrecision(15))) : value;
};

/** The record as AC1032 text with a fresh handle, for the given owner; `factor` rescales its lengths ({@link foreignFactor}) and `block` is the name its anonymous block got. */
export function foreignEntityText(rec: ForeignRecord, handle: string, owner: string, factor = 1, block?: string): string {
  let out = `0\n${rec.type}\n5\n${handle}\n330\n${owner}\n`;
  const type = rec.type.toUpperCase();
  let skipGroup = false;
  let sub = "";
  let inXdata = false;
  let dstyleCode = 0;
  for (const [code, raw] of rec.pairs) {
    let value = raw;
    if (code === 102) {
      // `102 {APP_NAME ... 102 }` reactor / xdictionary blocks reference other objects.
      skipGroup = value.trim().startsWith("{");
      continue;
    }
    if (skipGroup) continue;
    if (code === 0 || code === 5 || isRefCode(code)) continue;
    if (code >= 1000) inXdata = true;
    else if (code === 100) sub = value.trim();
    // The writer marks paper space itself.
    if (rec.space !== undefined && !inXdata && (code === 67 || code === 410)) continue;
    // An anonymous block is renumbered with every file: the old name would show some other dimension's picture.
    if (code === 2 && isDimension(type) && value.trim().startsWith("*")) {
      if (!block) continue;
      value = block;
    }
    if (factor !== 1) {
      // A cached preview picture and a cached measurement: both are recomputed by the reader.
      if (sub === "AcDbEntity" && !inXdata && (code === 92 || code === 160 || code === 310)) continue;
      if (sub === "AcDbDimension" && !inXdata && code === 42) continue;
      if (inXdata) {
        if (code === 1070) dstyleCode = isDimension(type) ? parseInt(value, 10) : 0;
        else {
          if (XDATA_LENGTHS.has(code) || (code === 1040 && DSTYLE_LENGTHS.has(dstyleCode))) value = scaledText(value, factor);
          else if (code === 1040 && DSTYLE_FACTORS.has(dstyleCode)) value = scaledText(value, 1 / factor);
          dstyleCode = 0;
        }
      } else if (LENGTH_GROUPS[type]?.[sub]?.includes(code)) value = scaledText(value, factor);
    }
    out += `${code}\n${value}\n`;
  }
  return out;
}

// A record on a sheet names its layout.
registerRecordRefRewriter("layouts", "foreign", (record, from, to) => (record.space === from ? { ...record, space: to } : null));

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

const KEEP_OBJECT_TYPES = new Set(["XRECORD", "DICTIONARY", "DICTIONARYVAR"]);
const MAX_KEPT_OBJECTS = 10_000;

/** Root-dictionary keys Sketchor writes or regenerates itself (never kept as foreign). */
function ownsEntry(name: string, ownKeys: ReadonlySet<string>): boolean {
  const n = name.toUpperCase();
  return n.startsWith("ACAD_") || n.startsWith("ACDB") || n.startsWith("ACAD") || ownKeys.has(n);
}

/**
 * The root-dictionary entries of an OBJECTS section that belong to another
 * application and consist only of XRECORDs, DICTIONARYs and DICTIONARYVARs (an entry whose
 * tree reaches any other object type is left out whole — it may depend on
 * entities or tables we cannot re-link, and is named in `omitted`). Never throws; cycle- and size-capped.
 */
export function collectForeignObjects(records: readonly { type: string; pairs: readonly { code: number; value: string }[] }[], ownKeys: readonly string[] = [], omitted: string[] = []): ForeignObjects[] {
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
    if (!ok || tree.length === 0) {
      omitted.push(e.name);
      continue;
    }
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
