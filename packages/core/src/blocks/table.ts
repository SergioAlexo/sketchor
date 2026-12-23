import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import type { Entity, EntityId, InsertEntity, LineEntity, TextEntity } from "../entities";
import { newEntityId, textWidth } from "../entities";
import { attributeTable } from "./attributes";
import { blockFromEntities } from "./library";
import { makeInsert } from "./ops";
import type { BlockDefinition } from "./types";

/**
 * D-12: tables (parts lists, revision tables) - the way D-05 / D-07 reuse dimensions, a table reuses blocks: a
 * block definition carries the cell data (`BlockDefinition.table`) and a body of grid lines and texts regenerated
 * from it, and an insert places it. Grips, move / rotate / scale, selection, every exporter and the DXF "block
 * fallback" the plan asks for come for free; an edit is one `update-block`, so every instance follows. The
 * insertion point is the table's top-left corner and rows grow downwards, as in AutoCAD.
 */

export type TableAlign = "left" | "center" | "right";

export interface TableSpec {
  /** Optional title row spanning every column. */
  title?: string;
  headers: string[];
  rows: string[][];
  /** Text height (mm). */
  textHeight: number;
  /** Column widths (mm); absent or 0 entries are sized to their longest text. */
  colWidths?: number[];
  /** Row height (mm); absent = 2 x text height. */
  rowHeight?: number;
  /** Per-column alignment; absent = left (numbers are right-aligned when every body cell of the column is a number). */
  align?: TableAlign[];
}

const NUMBER = /^[-+]?\d+(?:[.,]\d+)?$/;

export function tableColumnCount(spec: TableSpec): number {
  return Math.max(1, spec.headers.length, ...spec.rows.map((r) => r.length));
}

/** Each column's width: the given one, else the longest text (header or cell) plus a margin each side. */
export function tableColumnWidths(spec: TableSpec): number[] {
  const n = tableColumnCount(spec);
  const h = spec.textHeight;
  const margin = 0.75 * h;
  return Array.from({ length: n }, (_, c) => {
    const given = spec.colWidths?.[c];
    if (given !== undefined && given > 0) return given;
    const texts = [spec.headers[c] ?? "", ...spec.rows.map((r) => r[c] ?? "")];
    return Math.max(4 * h, ...texts.map((t) => textWidth(t, h) + 2 * margin));
  });
}

function alignOf(spec: TableSpec, c: number): TableAlign {
  const a = spec.align?.[c];
  if (a) return a;
  const cells = spec.rows.map((r) => (r[c] ?? "").trim()).filter((t) => t !== "");
  return cells.length > 0 && cells.every((t) => NUMBER.test(t)) ? "right" : "left";
}

/** The table's drawing in block coordinates (top-left at the origin): the grid as lines, every cell as a middle-aligned text. */
export function tableBody(spec: TableSpec): Entity[] {
  const h = spec.textHeight > 0 ? spec.textHeight : 2.5;
  const rh = spec.rowHeight && spec.rowHeight > 0 ? spec.rowHeight : 2 * h;
  const widths = tableColumnWidths({ ...spec, textHeight: h });
  const xs = [0];
  for (const w of widths) xs.push(xs[xs.length - 1]! + w);
  const W = xs[xs.length - 1]!;
  const hasTitle = !!spec.title?.trim();
  const rowCount = (hasTitle ? 1 : 0) + 1 + spec.rows.length;
  const H = rowCount * rh;
  const margin = 0.75 * h;
  const out: Entity[] = [];
  let n = 0;
  const line = (ax: number, ay: number, bx: number, by: number) => out.push({ id: `tbl-l${n++}`, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } } as LineEntity);
  const text = (t: string, x: number, yMid: number, halign: TableAlign) => {
    if (!t) return;
    out.push({ id: `tbl-t${n++}`, type: "text", at: { x, y: yMid }, text: t, height: h, rotation: 0, valign: "middle", ...(halign !== "left" ? { halign } : {}) } as TextEntity);
  };
  // Outline, then every row line and the column lines below the title.
  line(0, 0, W, 0);
  line(W, 0, W, -H);
  line(W, -H, 0, -H);
  line(0, -H, 0, 0);
  for (let r = 1; r < rowCount; r++) line(0, -r * rh, W, -r * rh);
  const gridTop = hasTitle ? -rh : 0;
  for (let c = 1; c < widths.length; c++) line(xs[c]!, gridTop, xs[c]!, -H);
  let row = 0;
  if (hasTitle) {
    text(spec.title!.trim(), W / 2, -rh / 2, "center");
    row++;
  }
  const cellX = (c: number, a: TableAlign) => (a === "center" ? (xs[c]! + xs[c + 1]!) / 2 : a === "right" ? xs[c + 1]! - margin : xs[c]! + margin);
  widths.forEach((_, c) => text(spec.headers[c] ?? "", (xs[c]! + xs[c + 1]!) / 2, -(row + 0.5) * rh, "center"));
  row++;
  for (const cells of spec.rows) {
    widths.forEach((_, c) => {
      const a = alignOf(spec, c);
      text(cells[c] ?? "", cellX(c, a), -(row + 0.5) * rh, a);
    });
    row++;
  }
  return out;
}

/** A block definition for `spec` (body regenerated, cell data kept on the record). */
export function tableBlock(name: string, spec: TableSpec): BlockDefinition {
  return { ...blockFromEntities(name, tableBody(spec), spec.title?.trim() || "Table"), table: normalizeTable(spec) };
}

/** A spec with rows padded / trimmed to the column count and finite sizes (what is stored). */
export function normalizeTable(spec: TableSpec): TableSpec {
  const n = tableColumnCount(spec);
  const pad = (r: readonly string[]) => Array.from({ length: n }, (_, i) => String(r[i] ?? ""));
  const out: TableSpec = { headers: pad(spec.headers), rows: spec.rows.map(pad), textHeight: spec.textHeight > 0 && Number.isFinite(spec.textHeight) ? spec.textHeight : 2.5 };
  if (spec.title?.trim()) out.title = spec.title.trim();
  if (spec.colWidths?.some((w) => w > 0)) out.colWidths = Array.from({ length: n }, (_, i) => (spec.colWidths![i]! > 0 ? spec.colWidths![i]! : 0));
  if (spec.rowHeight && spec.rowHeight > 0 && Number.isFinite(spec.rowHeight)) out.rowHeight = spec.rowHeight;
  if (spec.align?.length) out.align = spec.align.slice(0, n);
  return out;
}

/** The cell data of a block that is a table, else undefined. */
export function tableOf(def: BlockDefinition | undefined): TableSpec | undefined {
  const t = (def as { table?: unknown } | undefined)?.table;
  if (!t || typeof t !== "object") return undefined;
  const s = t as Partial<TableSpec>;
  if (!Array.isArray(s.headers) || !Array.isArray(s.rows)) return undefined;
  return normalizeTable({ ...s, headers: s.headers.map(String), rows: s.rows.filter(Array.isArray).map((r) => r.map(String)), textHeight: Number(s.textHeight) } as TableSpec);
}

/* ------------------------------------ edits ------------------------------------ */

export function withCell(spec: TableSpec, row: number, col: number, value: string): TableSpec {
  if (row === -1) return { ...spec, headers: spec.headers.map((h, c) => (c === col ? value : h)) };
  return { ...spec, rows: spec.rows.map((r, i) => (i === row ? r.map((v, c) => (c === col ? value : v)) : r)) };
}

export function withRowAdded(spec: TableSpec, at = spec.rows.length): TableSpec {
  const rows = spec.rows.slice();
  rows.splice(Math.max(0, Math.min(at, rows.length)), 0, Array.from({ length: tableColumnCount(spec) }, () => ""));
  return { ...spec, rows };
}

export function withRowRemoved(spec: TableSpec, row: number): TableSpec {
  return { ...spec, rows: spec.rows.filter((_, i) => i !== row) };
}

export function withColumnAdded(spec: TableSpec, header = ""): TableSpec {
  const n = tableColumnCount(spec);
  const pad = (r: string[]) => [...r, ...Array.from({ length: Math.max(0, n - r.length) }, () => "")];
  return { ...spec, headers: [...pad(spec.headers), header], rows: spec.rows.map((r) => [...pad(r), ""]), ...(spec.colWidths ? { colWidths: [...spec.colWidths, 0] } : {}) };
}

export function withColumnRemoved(spec: TableSpec, col: number): TableSpec {
  const drop = <T>(a: T[] | undefined) => a?.filter((_, i) => i !== col);
  return { ...spec, headers: drop(spec.headers)!, rows: spec.rows.map((r) => drop(r)!), ...(spec.colWidths ? { colWidths: drop(spec.colWidths) } : {}), ...(spec.align ? { align: drop(spec.align) } : {}) };
}

/* ------------------------------- parts list (BOM) ------------------------------- */

/**
 * A parts list from attribute extraction (B-05): one row per distinct block + attribute values, with a quantity,
 * numbered. `inserts` limits it (default every top-level insert that has attributes or is a block at all).
 */
export function partsListSpec(doc: SketchDocument, opts: { inserts?: readonly InsertEntity[]; title?: string; textHeight?: number } = {}): TableSpec | null {
  const t = attributeTable(doc, opts.inserts ? { inserts: opts.inserts } : {});
  if (t.rows.length === 0) return null;
  const tagStart = 6; // Block, Handle, Layer, X, Y, Rotation, then the tags
  const tags = t.headers.slice(tagStart);
  const groups = new Map<string, { block: string; values: string[]; qty: number }>();
  for (const r of t.rows) {
    const values = r.slice(tagStart);
    const key = JSON.stringify([r[0], values]);
    const g = groups.get(key);
    if (g) g.qty++;
    else groups.set(key, { block: r[0]!, values, qty: 1 });
  }
  const rows = [...groups.values()]
    .sort((a, b) => a.block.localeCompare(b.block) || a.values.join("\u0000").localeCompare(b.values.join("\u0000")))
    .map((g, i) => [String(i + 1), String(g.qty), g.block, ...g.values]);
  return normalizeTable({ ...(opts.title !== undefined ? { title: opts.title } : { title: "Parts list" }), headers: ["Item", "Qty", "Block", ...tags], rows, textHeight: opts.textHeight ?? 2.5 });
}

/* ----------------------------------- commands ----------------------------------- */

/** A free block name `TABLE<n>`. */
export function nextTableName(doc: SketchDocument): string {
  for (let i = 1; ; i++) if (!doc.hasRecord("blocks", `TABLE${i}`)) return `TABLE${i}`;
}

/** Defines the table's block and places it with its top-left corner at `at` (one undo step). */
export function placeTableCommands(doc: SketchDocument, spec: TableSpec, at: { x: number; y: number }, opts: { name?: string; id?: EntityId } = {}): { commands: Command[]; name: string; id: EntityId } {
  const name = opts.name && !doc.hasRecord("blocks", opts.name) ? opts.name : nextTableName(doc);
  const id = opts.id ?? newEntityId();
  return {
    name,
    id,
    commands: [{ type: "batch", commands: [{ type: "put-table-record", table: "blocks", record: tableBlock(name, spec) }, { type: "add-entity", entity: makeInsert(id, name, at) }] }],
  };
}

/** Rewrites a table block from new cell data: one `update-block`, so every instance follows. Null when `name` is not a table. */
export function updateTableCommand(doc: SketchDocument, name: string, spec: TableSpec): Command | null {
  if (!tableOf(doc.getRecord("blocks", name) as BlockDefinition | undefined)) return null;
  return { type: "update-block", name, changes: { entities: tableBody(spec), table: normalizeTable(spec) } as Partial<BlockDefinition> };
}
