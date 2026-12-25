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

/** A block of cells drawn as one: top-left cell and size. Row -1 is the header row; the title is not part of the grid. */
export interface TableMerge {
  row: number;
  col: number;
  rows: number;
  cols: number;
}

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
  /** Rows that differ: height and text height (mm) of each, header row first; absent or 0 entries take `rowHeight` / `textHeight`. */
  rowHeights?: number[];
  rowTextHeights?: number[];
  /** The same two for the title row. */
  titleHeight?: number;
  titleTextHeight?: number;
  /** Per-column alignment; absent = left (numbers are right-aligned when every body cell of the column is a number). */
  align?: TableAlign[];
  /** Merged cells; the text of the block is the top-left cell's. */
  merges?: TableMerge[];
}

const NUMBER = /^[-+]?\d+(?:[.,]\d+)?$/;

export function tableColumnCount(spec: TableSpec): number {
  return Math.max(1, spec.headers.length, ...spec.rows.map((r) => r.length));
}

const positive = (v: number | undefined): number | undefined => (v !== undefined && v > 0 && Number.isFinite(v) ? v : undefined);

/** Height of a grid row (-1 = the header). */
export function tableRowHeight(spec: TableSpec, row: number): number {
  return positive(spec.rowHeights?.[row + 1]) ?? positive(spec.rowHeight) ?? 2 * spec.textHeight;
}

/** Text height of a grid row (-1 = the header). */
export function tableTextHeight(spec: TableSpec, row: number): number {
  return positive(spec.rowTextHeights?.[row + 1]) ?? spec.textHeight;
}

/** Width of a cell's text: its longest line. */
const cellWidth = (text: string, h: number): number => Math.max(...text.split("\n").map((l) => textWidth(l, h)));
/** Baseline-to-baseline distance of the lines of one cell, in text heights. */
const CELL_LINE_PITCH = 5 / 3;

const covers = (m: TableMerge, row: number, col: number): boolean => row >= m.row && row < m.row + m.rows && col >= m.col && col < m.col + m.cols;

const overlaps = (a: TableMerge, b: TableMerge): boolean => a.row < b.row + b.rows && b.row < a.row + a.rows && a.col < b.col + b.cols && b.col < a.col + a.cols;

/** The merged block holding a cell, if any. */
export function mergeAt(spec: TableSpec, row: number, col: number): TableMerge | undefined {
  return spec.merges?.find((m) => covers(m, row, col));
}

/** Merges clipped to the grid; single cells and blocks overlapping an earlier one are dropped. */
function validMerges(spec: TableSpec): TableMerge[] {
  const n = tableColumnCount(spec);
  const out: TableMerge[] = [];
  for (const m of spec.merges ?? []) {
    if (![m?.row, m?.col, m?.rows, m?.cols].every(Number.isInteger)) continue;
    const row = Math.max(-1, m.row);
    const col = Math.max(0, m.col);
    const rows = Math.min(spec.rows.length, m.row + m.rows) - row;
    const cols = Math.min(n, m.col + m.cols) - col;
    const clipped = { row, col, rows, cols };
    if (rows < 1 || cols < 1 || rows * cols < 2 || out.some((o) => overlaps(o, clipped))) continue;
    out.push(clipped);
  }
  return out;
}

/** Each column's width: the given one, else the longest text (header or cell) plus a margin each side. */
export function tableColumnWidths(spec: TableSpec): number[] {
  const n = tableColumnCount(spec);
  const h = spec.textHeight;
  const margin = 0.75 * h;
  const merges = validMerges(spec);
  const textAt = (row: number, c: number) => (row < 0 ? spec.headers[c] : spec.rows[row]?.[c]) ?? "";
  const spread = (row: number, c: number) => merges.some((m) => m.cols > 1 && covers(m, row, c));
  const widths = Array.from({ length: n }, (_, c) => {
    const given = spec.colWidths?.[c];
    if (given !== undefined && given > 0) return given;
    const rows = [-1, ...spec.rows.map((_r, i) => i)].filter((row) => !spread(row, c));
    return Math.max(4 * h, ...rows.map((row) => cellWidth(textAt(row, c), tableTextHeight(spec, row)) + 2 * margin));
  });
  // Text spanning several columns widens the last automatic one when the block is too narrow for it.
  for (const m of merges) {
    if (m.cols < 2) continue;
    let last = m.col + m.cols - 1;
    while (last >= m.col && (spec.colWidths?.[last] ?? 0) > 0) last--;
    if (last < m.col) continue;
    const have = widths.slice(m.col, m.col + m.cols).reduce((a, b) => a + b, 0);
    const need = cellWidth(textAt(m.row, m.col), tableTextHeight(spec, m.row)) + 2 * margin;
    if (need > have) widths[last] = widths[last]! + need - have;
  }
  return widths;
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
  spec = { ...spec, textHeight: h };
  const widths = tableColumnWidths(spec);
  const xs = [0];
  for (const w of widths) xs.push(xs[xs.length - 1]! + w);
  const W = xs[xs.length - 1]!;
  const hasTitle = !!spec.title?.trim();
  const titleH = hasTitle ? (positive(spec.titleHeight) ?? positive(spec.rowHeight) ?? 2 * h) : 0;
  // Top edge of every grid row, the header's first, and the bottom of the last.
  const tops = [-titleH];
  for (let row = -1; row < spec.rows.length; row++) tops.push(tops[tops.length - 1]! - tableRowHeight(spec, row));
  const H = -tops[tops.length - 1]!;
  const margin = 0.75 * h;
  const out: Entity[] = [];
  let n = 0;
  const line = (ax: number, ay: number, bx: number, by: number) => out.push({ id: `tbl-l${n++}`, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } } as LineEntity);
  const text = (t: string, x: number, yMid: number, halign: TableAlign, height: number) => {
    const lines = t.split("\n");
    // A cell of several lines is a stack centred on the cell.
    lines.forEach((l, i) => l && out.push(textLine(l, x, yMid + ((lines.length - 1) / 2 - i) * CELL_LINE_PITCH * height, halign, height)));
  };
  const textLine = (t: string, x: number, y: number, halign: TableAlign, height: number): Entity =>
    ({ id: `tbl-t${n++}`, type: "text", at: { x, y }, text: t, height, rotation: 0, valign: "middle", ...(halign !== "left" ? { halign } : {}) }) as TextEntity;
  // Outline, then every row line and the column lines below the title.
  line(0, 0, W, 0);
  line(W, 0, W, -H);
  line(W, -H, 0, -H);
  line(0, -H, 0, 0);
  const merges = validMerges(spec);
  // Grid rows are counted from the header (-1); `yTop` is the top edge of one.
  const yTop = (row: number) => tops[row + 1]!;
  /** Draws the stretches of 0..count that no merged block covers, one line each. */
  const runs = (count: number, hidden: (i: number) => boolean, draw: (from: number, to: number) => void) => {
    let from = 0;
    for (let i = 0; i <= count; i++) {
      if (i < count && !hidden(i)) continue;
      if (i > from) draw(from, i);
      from = i + 1;
    }
  };
  if (hasTitle) line(0, -titleH, W, -titleH);
  for (let below = 0; below < spec.rows.length; below++) {
    runs(
      widths.length,
      (c) => merges.some((m) => covers(m, below - 1, c) && covers(m, below, c)),
      (a, b) => line(xs[a]!, yTop(below), xs[b]!, yTop(below)),
    );
  }
  for (let c = 1; c < widths.length; c++) {
    runs(
      spec.rows.length + 1,
      (i) => merges.some((m) => covers(m, i - 1, c - 1) && covers(m, i - 1, c)),
      (a, b) => line(xs[c]!, yTop(a - 1), xs[c]!, b === spec.rows.length + 1 ? -H : yTop(b - 1)),
    );
  }
  if (hasTitle) text(spec.title!.trim(), W / 2, -titleH / 2, "center", positive(spec.titleTextHeight) ?? h);
  const cellX = (c: number, a: TableAlign) => (a === "center" ? (xs[c]! + xs[c + 1]!) / 2 : a === "right" ? xs[c + 1]! - margin : xs[c]! + margin);
  for (let r = -1; r < spec.rows.length; r++) {
    widths.forEach((_, c) => {
      const m = merges.find((o) => covers(o, r, c));
      if (m && (m.row !== r || m.col !== c)) return;
      const value = (r < 0 ? spec.headers[c] : spec.rows[r]![c]) ?? "";
      const a = r < 0 || (m && m.cols > 1) ? "center" : alignOf(spec, c);
      const x = m && m.cols > 1 ? (xs[c]! + xs[c + m.cols]!) / 2 : r < 0 ? (xs[c]! + xs[c + 1]!) / 2 : cellX(c, a);
      text(value, x, (yTop(r) + yTop(r + (m?.rows ?? 1))) / 2, a, tableTextHeight(spec, r));
    });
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
  const usual = { rowHeights: out.rowHeight ?? 2 * out.textHeight, rowTextHeights: out.textHeight };
  for (const key of ["rowHeights", "rowTextHeights"] as const) {
    const list = Array.isArray(spec[key]) ? Array.from({ length: out.rows.length + 1 }, (_, i) => positive(spec[key]![i]) ?? 0) : [];
    // A list that says nothing the common height does not is left out.
    if (list.some((v) => v > 0 && Math.abs(v - usual[key]) > 1e-9 * usual[key])) out[key] = list;
  }
  if (out.title !== undefined) {
    if (positive(spec.titleHeight)) out.titleHeight = spec.titleHeight!;
    if (positive(spec.titleTextHeight)) out.titleTextHeight = spec.titleTextHeight!;
  }
  if (spec.align?.length) out.align = spec.align.slice(0, n);
  if (Array.isArray(spec.merges)) {
    const merges = validMerges({ ...out, merges: spec.merges });
    if (merges.length) out.merges = merges;
  }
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
  // A covered cell of a merged block is not there to write in: the text is the block's.
  const block = mergeAt(spec, row, col);
  if (block) ({ row, col } = block);
  if (row === -1) return { ...spec, headers: spec.headers.map((h, c) => (c === col ? value : h)) };
  return { ...spec, rows: spec.rows.map((r, i) => (i === row ? r.map((v, c) => (c === col ? value : v)) : r)) };
}

export function withRowAdded(spec: TableSpec, at = spec.rows.length): TableSpec {
  const rows = spec.rows.slice();
  const index = Math.max(0, Math.min(at, rows.length));
  rows.splice(index, 0, Array.from({ length: tableColumnCount(spec) }, () => ""));
  // A row inserted inside a merged block joins it; one inserted above pushes it down.
  const merges = spec.merges?.map((m) => (index <= m.row ? { ...m, row: m.row + 1 } : index < m.row + m.rows ? { ...m, rows: m.rows + 1 } : m));
  // It takes the heights of the row above it (the header's only when there is no other).
  const like = Math.min(Math.max(index, 1), spec.rows.length);
  return { ...spec, rows, ...(merges ? { merges } : {}), ...perRow(spec, (list) => [...list.slice(0, index + 1), list[like] ?? 0, ...list.slice(index + 1)]) };
}

/** The per-row height lists after `edit` (index 0 is the header). */
function perRow(spec: TableSpec, edit: (list: number[]) => number[]): Pick<TableSpec, "rowHeights" | "rowTextHeights"> {
  return { ...(spec.rowHeights ? { rowHeights: edit(spec.rowHeights) } : {}), ...(spec.rowTextHeights ? { rowTextHeights: edit(spec.rowTextHeights) } : {}) };
}

export function withRowRemoved(spec: TableSpec, row: number): TableSpec {
  if (row < 0 || row >= spec.rows.length) return spec;
  const rows = spec.rows.map((r) => r.slice());
  // The text of a block that starts on the removed row moves down with the block.
  for (const m of spec.merges ?? []) if (m.row === row && m.rows > 1) rows[row + 1]![m.col] = rows[row]![m.col]!;
  rows.splice(row, 1);
  const merges = spec.merges?.map((m) => (row < m.row ? { ...m, row: m.row - 1 } : row < m.row + m.rows ? { ...m, rows: m.rows - 1 } : m));
  return normalizeMerged({ ...spec, rows, ...perRow(spec, (list) => list.filter((_, i) => i !== row + 1)) }, merges);
}

/** `spec` with `merges` cleaned up (none left = no field). */
function normalizeMerged(spec: TableSpec, merges: TableMerge[] | undefined): TableSpec {
  const { merges: _old, ...rest } = spec;
  const valid = merges ? validMerges({ ...rest, merges }) : [];
  return valid.length ? { ...rest, merges: valid } : rest;
}

/**
 * Merges the cells from (`row`, `col`) over `rows` x `cols`, growing the block to take in any merged block it
 * touches. The texts of the covered cells move into the top-left one, so nothing typed is lost.
 */
export function withMerge(spec: TableSpec, row: number, col: number, rows: number, cols: number): TableSpec {
  const n = tableColumnCount(spec);
  let box: TableMerge = { row: Math.max(-1, row), col: Math.max(0, col), rows: Math.max(1, rows), cols: Math.max(1, cols) };
  const rest = (spec.merges ?? []).slice();
  for (let i = 0; i < rest.length; i++) {
    const m = rest[i]!;
    if (!overlaps(box, m)) continue;
    const r = Math.min(box.row, m.row);
    const c = Math.min(box.col, m.col);
    box = { row: r, col: c, rows: Math.max(box.row + box.rows, m.row + m.rows) - r, cols: Math.max(box.col + box.cols, m.col + m.cols) - c };
    rest.splice(i, 1);
    i = -1;
  }
  box = { ...box, rows: Math.min(spec.rows.length, box.row + box.rows) - box.row, cols: Math.min(n, box.col + box.cols) - box.col };
  if (box.rows < 1 || box.cols < 1 || box.rows * box.cols < 2) return spec;
  const headers = spec.headers.slice();
  const body = spec.rows.map((r) => r.slice());
  const line = (r: number) => (r < 0 ? headers : body[r]!);
  const texts: string[] = [];
  for (let r = box.row; r < box.row + box.rows; r++)
    for (let c = box.col; c < box.col + box.cols; c++) {
      const t = (line(r)[c] ?? "").trim();
      if (t) texts.push(t);
      line(r)[c] = "";
    }
  line(box.row)[box.col] = texts.join(" ");
  return { ...spec, headers, rows: body, merges: [...rest, box] };
}

/** Splits the merged block holding a cell back into single cells; the text stays in the top-left one. */
export function withUnmerge(spec: TableSpec, row: number, col: number): TableSpec {
  const m = mergeAt(spec, row, col);
  return m ? normalizeMerged(spec, spec.merges!.filter((o) => o !== m)) : spec;
}

export function withColumnAdded(spec: TableSpec, header = ""): TableSpec {
  const n = tableColumnCount(spec);
  const pad = (r: string[]) => [...r, ...Array.from({ length: Math.max(0, n - r.length) }, () => "")];
  return { ...spec, headers: [...pad(spec.headers), header], rows: spec.rows.map((r) => [...pad(r), ""]), ...(spec.colWidths ? { colWidths: [...spec.colWidths, 0] } : {}) };
}

export function withColumnRemoved(spec: TableSpec, col: number): TableSpec {
  const drop = <T>(a: T[] | undefined) => a?.filter((_, i) => i !== col);
  const headers = spec.headers.slice();
  const rows = spec.rows.map((r) => r.slice());
  // The text of a block that starts in the removed column moves right with the block.
  for (const m of spec.merges ?? []) {
    if (m.col !== col || m.cols < 2) continue;
    const line = m.row < 0 ? headers : rows[m.row]!;
    line[col + 1] = line[col]!;
  }
  const merges = spec.merges?.map((m) => (col < m.col ? { ...m, col: m.col - 1 } : col < m.col + m.cols ? { ...m, cols: m.cols - 1 } : m));
  return normalizeMerged({ ...spec, headers: drop(headers)!, rows: rows.map((r) => drop(r)!), ...(spec.colWidths ? { colWidths: drop(spec.colWidths) } : {}), ...(spec.align ? { align: drop(spec.align) } : {}) }, merges);
}

/* ------------------------------- parts list (BOM) ------------------------------- */

/**
 * A parts list from attribute extraction (B-05): one row per distinct block + attribute values, with a quantity,
 * numbered. Tables are not parts. `inserts` limits it (default every top-level insert that has attributes or is a block at all).
 */
export function partsListSpec(doc: SketchDocument, opts: { inserts?: readonly InsertEntity[]; title?: string; textHeight?: number } = {}): TableSpec | null {
  const parts = (opts.inserts ?? doc.all().filter((e): e is InsertEntity => e.type === "insert")).filter((i) => !tableOf(doc.getRecord("blocks", i.block) as BlockDefinition | undefined));
  const t = attributeTable(doc, { inserts: parts });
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
