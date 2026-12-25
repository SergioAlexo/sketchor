import type { SketchDocument } from "../document";
import type { InsertEntity } from "../entities";
import { attributeAt, attributeValue, getBlock, insertMatrix, mapPoint } from "./evaluate";
import type { Point } from "../geometry";
import { invertAffine } from "./refedit";
import type { AttributeDef, BlockDefinition } from "./types";

/**
 * B-05: attribute extraction (title blocks, parts lists). One row per insert
 * in the drawing; columns are block, handle (the insert's id), layer, x, y,
 * rotation, then one column per tag (the union over the blocks listed, in
 * first-seen order). Values are what the instance *shows* (fields expanded).
 */
export interface AttributeTable {
  headers: string[];
  rows: string[][];
}

export interface AttributeTableOptions {
  /** Only inserts of these blocks. */
  blocks?: readonly string[];
  /** Only these inserts (default: every top-level insert). */
  inserts?: readonly InsertEntity[];
}

const FIXED = ["Block", "Handle", "Layer", "X", "Y", "Rotation"];

function num(n: number): string {
  return String(Math.round(n * 1e6) / 1e6);
}

export function attributeTable(doc: SketchDocument, opts: AttributeTableOptions = {}): AttributeTable {
  const inserts = (opts.inserts ?? doc.all().filter((e): e is InsertEntity => e.type === "insert")).filter(
    (i) => !opts.blocks || opts.blocks.includes(i.block),
  );
  const tags: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    if (!seen.has(t)) {
      seen.add(t);
      tags.push(t);
    }
  };
  for (const i of inserts) for (const a of (getBlock(doc, i.block)?.attributeDefs ?? []) as AttributeDef[]) add(a.tag);
  const rows = inserts.map((i) => {
    const defs = new Map(((getBlock(doc, i.block)?.attributeDefs ?? []) as AttributeDef[]).map((a) => [a.tag, a]));
    return [
      i.block,
      i.id,
      i.layer ?? "0",
      num(i.insert.x),
      num(i.insert.y),
      num((i.rotation * 180) / Math.PI),
      ...tags.map((t) => {
        const d = defs.get(t);
        return d ? attributeValue(d, i) : "";
      }),
    ];
  });
  return { headers: [...FIXED, ...tags], rows };
}

function csvCell(v: string): string {
  return /[",\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v;
}

/** RFC 4180 CSV (CRLF line ends, quotes doubled). */
export function attributeCsv(table: AttributeTable): string {
  return [table.headers, ...table.rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** A copy of `insert` with `values` merged into its attributes; an empty string removes the tag (back to the default). */
export function withAttributeValues(insert: InsertEntity, values: Record<string, string>): InsertEntity {
  const attributes = { ...insert.attributes };
  for (const [k, v] of Object.entries(values)) {
    if (v === "") delete attributes[k];
    else attributes[k] = v;
  }
  return { ...insert, attributes };
}

/** Attribute defs a user may edit on an instance (constant ones are fixed by the definition). */
export function editableAttributes(doc: SketchDocument, insert: InsertEntity): AttributeDef[] {
  return ((getBlock(doc, insert.block)?.attributeDefs ?? []) as AttributeDef[]).filter((a) => !a.flags?.constant);
}

/** One attribute as a file writer needs it: the value an instance shows, at its world position (first array cell). */
export interface AttribRecord {
  tag: string;
  value: string;
  at: Point;
  height: number;
  rotation: number;
  /** DXF group 70 bits: 1 invisible, 2 constant, 4 verify, 8 preset. */
  flags: number;
}

export function attribFlags(a: AttributeDef): number {
  const f = a.flags ?? {};
  return (f.invisible ? 1 : 0) | (f.constant ? 2 : 0) | (f.verify ? 4 : 0) | (f.preset ? 8 : 0);
}

/** The ATTRIB records an INSERT of `def` carries. Constant attributes live only in the definition (no ATTRIB). */
export function insertAttribRecords(def: BlockDefinition, insert: InsertEntity): AttribRecord[] {
  const m = insertMatrix(insert, def.basePoint);
  const rot = Math.atan2(m[1], m[0]);
  const k = Math.hypot(m[2], m[3]);
  return def.attributeDefs
    .filter((a) => !a.flags?.constant)
    .map((a) => ({ tag: a.tag, value: attributeValue(a, insert), at: mapPoint(m, attributeAt(a, insert)), height: a.height * k, rotation: a.rotation + rot, flags: attribFlags(a) }));
}

// ------------------------------------------------------------ B-10 attribute grips

/** One grip per attribute text this instance shows (visible, non-empty), at the text's insertion point in the world (first array cell). */
export function attributeGrips(def: BlockDefinition, insert: InsertEntity): { index: number; tag: string; point: Point }[] {
  const m = insertMatrix(insert, def.basePoint);
  const out: { index: number; tag: string; point: Point }[] = [];
  def.attributeDefs.forEach((a, index) => {
    if (a.flags?.invisible || attributeValue(a, insert) === "") return;
    out.push({ index, tag: a.tag, point: mapPoint(m, attributeAt(a, insert)) });
  });
  return out;
}

/** The instance with attribute `index` moved so its text starts at `world`; dragging it back onto the definition's spot clears the override. */
export function withAttributePosition(def: BlockDefinition, insert: InsertEntity, index: number, world: Point): InsertEntity {
  const a = def.attributeDefs[index];
  const inv = invertAffine(insertMatrix(insert, def.basePoint));
  if (!a || !inv || !Number.isFinite(world.x) || !Number.isFinite(world.y)) return insert;
  const local = mapPoint(inv, world);
  const rest = { ...(insert.attributePositions ?? {}) };
  if (Math.hypot(local.x - a.at.x, local.y - a.at.y) <= 1e-9 * Math.max(1, Math.hypot(a.at.x, a.at.y))) delete rest[a.tag];
  else rest[a.tag] = local;
  const out: InsertEntity = { ...insert, attributePositions: rest };
  if (Object.keys(rest).length === 0) delete out.attributePositions;
  return out;
}

/** Every attribute back at its definition's position (ATTSYNC-style reset of dragged texts). */
export function resetAttributePositions(insert: InsertEntity): InsertEntity {
  if (!insert.attributePositions) return insert;
  const { attributePositions: _gone, ...rest } = insert;
  void _gone;
  return rest;
}
