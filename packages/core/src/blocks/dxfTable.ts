import { unescapeDxfText } from "../dxfText";
import { textWidth } from "../entities";
import type { Point } from "../geometry";
import { mtextPlain } from "../mtext/parse";
import { normalizeTable, type TableAlign, type TableMerge, type TableSpec } from "./table";

/**
 * D-12: reading another CAD program's ACAD_TABLE as table data (file units). The record is a header (rows, columns,
 * row heights 141, column widths 142, table-wide overrides) and one run of groups per cell, each starting with 171,
 * row by row. Text height and alignment come from the cell, else from the text the table's anonymous block draws there
 * (what the author saw), else from the TABLESTYLE. Colours, fills and per-cell borders have no place in a table block.
 *
 * Null means "not usable as cells" (block cells, a table growing upwards, counts that do not add up): the caller then
 * shows the block's geometry instead.
 */

interface Pair {
  code: number;
  value: string;
}
interface Rec {
  type: string;
  pairs: readonly Pair[];
}

const MAX_CELLS = 50_000;

const numOf = (v: string | undefined): number => (v === undefined ? NaN : parseFloat(v));
const first = (pairs: readonly Pair[], code: number): string | undefined => pairs.find((p) => p.code === code)?.value;

export interface DxfTable {
  spec: TableSpec;
  /** Top-left corner and direction of the rows (radians). */
  at: Point;
  rotation: number;
}

/** Cell alignment code (1 top-left ... 9 bottom-right) as a horizontal one. */
const alignFrom = (code: number): TableAlign | undefined => (code >= 1 && code <= 9 ? (["left", "center", "right"] as const)[(code - 1) % 3] : undefined);

interface RowStyle {
  height?: number;
  align?: TableAlign;
}

/** The TABLESTYLE's defaults; it lists data, title and header rows in that order, each starting with its text style (7). */
function styleRows(style: Rec | undefined): { data: RowStyle; title: RowStyle; header: RowStyle; up: boolean } {
  const parts: Pair[][] = [];
  for (const p of style?.pairs ?? []) {
    if (p.code === 7) parts.push([]);
    parts[parts.length - 1]?.push(p);
  }
  const row = (i: number): RowStyle => {
    const h = numOf(first(parts[i] ?? [], 140));
    const align = alignFrom(numOf(first(parts[i] ?? [], 170)));
    return { ...(h > 0 ? { height: h } : {}), ...(align ? { align } : {}) };
  };
  return { data: row(0), title: row(1), header: row(2), up: numOf(first(style?.pairs ?? [], 70)) === 1 };
}

/** The text of one cell's groups: the formatted string (302) of newer files, else the chunks 2 / 3 ... 1 of older ones. */
function cellText(cell: readonly Pair[]): string {
  const shown = first(cell, 302);
  const raw = shown !== undefined && shown !== "" ? shown : cell.filter((p) => p.code >= 1 && p.code <= 3).map((p) => p.value).join("");
  return mtextPlain(unescapeDxfText(raw)).split(/\r?\n/).map((l) => l.trim()).join("\n").trim();
}

/**
 * `text` broken at spaces so that no line is wider than `width` (AutoCAD wraps a cell's text to its column). Our widths
 * are estimates, so a cell without the room for the extra lines keeps its text as it is.
 */
function wrapped(text: string, height: number, width: number, room: number): string {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    let cur = "";
    for (const word of line.split(/\s+/)) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && textWidth(next, height) > width) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
    out.push(cur);
  }
  return ((out.length - 1) * 5) / 3 * height + height <= room ? out.join("\n") : text;
}

export function tableFromDxf(rec: Rec, body: readonly Rec[], styleOf: (handle: string) => Rec | undefined = () => undefined): DxfTable | null {
  const start = rec.pairs.findIndex((p) => p.code === 100 && p.value.trim() === "AcDbTable");
  if (start < 0) return null;
  const xdata = rec.pairs.findIndex((p, i) => i > start && p.code >= 1000);
  const pairs = rec.pairs.slice(start + 1, xdata < 0 ? undefined : xdata);
  const firstCell = pairs.findIndex((p) => p.code === 171);
  if (firstCell < 0) return null;
  const head = pairs.slice(0, firstCell);
  const rows = numOf(first(head, 91));
  const cols = numOf(first(head, 92));
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1 || rows * cols > MAX_CELLS) return null;
  const sizes = (code: number) => head.filter((p) => p.code === code).map((p) => numOf(p.value));
  const heights = sizes(141);
  const widths = sizes(142);
  if (heights.length !== rows || widths.length !== cols || ![...heights, ...widths].every((v) => v > 0 && Number.isFinite(v))) return null;

  const cells: Pair[][] = [];
  for (let i = firstCell; i < pairs.length; i++) {
    if (pairs[i].code === 171) cells.push([]);
    cells[cells.length - 1].push(pairs[i]);
  }
  if (cells.length !== rows * cols || cells.some((c) => Math.round(numOf(c[0].value)) === 2)) return null;

  const style = styleRows(styleOf((first(head, 342) ?? "").trim().toUpperCase()));
  const flow = numOf(first(head, 70));
  if (flow === 1 || (Number.isNaN(flow) && style.up)) return null;

  const at = { x: numOf(first(rec.pairs, 10)), y: numOf(first(rec.pairs, 20)) };
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) return null;
  const dx = numOf(first(head, 11));
  const dy = numOf(first(head, 21));
  const rotation = Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) > 1e-12 ? Math.atan2(dy, dx) : 0;

  // Merged blocks: the top-left cell says how far it spans (175 columns, 176 rows); the cells under it are not there.
  const merges: TableMerge[] = [];
  const covered = new Uint8Array(rows * cols);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      if (covered[r * cols + c]) continue;
      const cell = cells[r * cols + c];
      const w = Math.min(cols - c, Math.max(1, Math.round(numOf(first(cell, 175))) || 1));
      const h = Math.min(rows - r, Math.max(1, Math.round(numOf(first(cell, 176))) || 1));
      if (w * h < 2) continue;
      merges.push({ row: r, col: c, rows: h, cols: w });
      for (let i = r; i < r + h; i++) for (let j = c; j < c + w; j++) covered[i * cols + j] = i === r && j === c ? 0 : 1;
    }

  // Heights of the texts the block draws, by grid row (the first in each).
  const ys = [0];
  for (const h of heights) ys.push(ys[ys.length - 1] + h);
  const drawn = new Map<number, number>();
  for (const t of body) {
    if (t.type !== "MTEXT" && t.type !== "TEXT") continue;
    const h = numOf(first(t.pairs, 40));
    const x = numOf(first(t.pairs, 10));
    const y = numOf(first(t.pairs, 20));
    const down = x * Math.sin(rotation) - y * Math.cos(rotation);
    const row = ys.findIndex((top, i) => i < rows && down >= top && down < ys[i + 1]);
    if (h > 0 && Number.isFinite(h) && row >= 0 && !drawn.has(row)) drawn.set(row, h);
  }

  const wide = (r: number) => cols > 1 && merges.some((m) => m.row === r && m.rows === 1 && m.cols === cols);
  const titled = rows > 1 && wide(0) && cellText(cells[0]) !== "";
  const attrs = (cell: readonly Pair[]) => {
    const end = cell.findIndex((p) => p.code === 301); // a typed value follows, with groups of its own
    return end < 0 ? cell : cell.slice(0, end);
  };
  const heightOf = (r: number): number => {
    for (let c = 0; c < cols; c++) {
      const h = numOf(first(attrs(cells[r * cols + c]), 140));
      if (!covered[r * cols + c] && h > 0) return h;
    }
    const kind = titled && r === 0 ? style.title : r === (titled ? 1 : 0) ? style.header : style.data;
    const h = drawn.get(r) ?? kind.height;
    return Math.min(h ?? heights[r] / 2, heights[r]);
  };
  const textHeights = heights.map((_, r) => heightOf(r));
  const text = (r: number, c: number): string => {
    if (covered[r * cols + c]) return "";
    const m = merges.find((o) => o.row === r && o.col === c);
    let width = 0;
    for (let j = c; j < c + (m?.cols ?? 1); j++) width += widths[j];
    return wrapped(cellText(cells[r * cols + c]), textHeights[r], width - textHeights[r], ys[r + (m?.rows ?? 1)] - ys[r]);
  };
  const grid = heights.map((_, r) => widths.map((_w, c) => text(r, c)));
  const top = titled ? 1 : 0;
  const align = widths.map((_, c): TableAlign => {
    for (let r = top + 1; r < rows; r++) {
      if (covered[r * cols + c]) continue;
      const a = alignFrom(numOf(first(attrs(cells[r * cols + c]), 170)));
      if (a) return a;
    }
    return style.data.align ?? "center"; // the default of AutoCAD's data rows (top centre)
  });
  const base = textHeights[rows - 1];
  const spec = normalizeTable({
    ...(titled ? { title: grid[0][0], titleHeight: heights[0], titleTextHeight: textHeights[0] } : {}),
    headers: grid[top],
    rows: grid.slice(top + 1),
    textHeight: base,
    colWidths: widths,
    rowHeight: heights[rows - 1],
    rowHeights: heights.slice(top),
    rowTextHeights: textHeights.slice(top),
    align,
    merges: merges.filter((m) => m.row >= top).map((m) => ({ ...m, row: m.row - top - 1 })),
  });
  return { spec, at, rotation };
}

/** `spec` with every length multiplied by `k`. */
export function scaleTable(spec: TableSpec, k: number): TableSpec {
  const by = (v: number) => v * k;
  return {
    ...spec,
    textHeight: by(spec.textHeight),
    ...(spec.colWidths ? { colWidths: spec.colWidths.map(by) } : {}),
    ...(spec.rowHeight ? { rowHeight: by(spec.rowHeight) } : {}),
    ...(spec.rowHeights ? { rowHeights: spec.rowHeights.map(by) } : {}),
    ...(spec.rowTextHeights ? { rowTextHeights: spec.rowTextHeights.map(by) } : {}),
    ...(spec.titleHeight ? { titleHeight: by(spec.titleHeight) } : {}),
    ...(spec.titleTextHeight ? { titleTextHeight: by(spec.titleTextHeight) } : {}),
  };
}
