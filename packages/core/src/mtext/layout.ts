import { rotatePoint, type Point } from "../geometry";
import { textWidth } from "../entities";
import type { MTextEntity } from "../entities";
import { shownText } from "../dimensions/context";
import { stackOffsets, type MTextPart, type MTextSegment } from "./flow";
import { parseMtext, type MFmt, type MParagraph, type MTabStop } from "./parse";

/**
 * D-04: word-wrap layout of an MTEXT entity. Pure; text is measured by a
 * pluggable {@link MTextMetrics} (default: the stroke-font estimate used for
 * TEXT boxes, so node tests and exports agree; the canvas may install a real
 * font measure with {@link setMTextMetrics}).
 */

export type MTextMetrics = (text: string, height: number, fmt: MFmt) => number;

const defaultMetrics: MTextMetrics = (text, height, fmt) =>
  textWidth(text, height) * (fmt.bold ? 1.06 : 1) * (fmt.widthFactor ?? 1) + (fmt.tracking ? (fmt.tracking - 1) * 0.1 * height * text.length : 0);
let metrics: MTextMetrics = defaultMetrics;

/** Installs a different text measure (null restores the stroke-font default). */
export function setMTextMetrics(m: MTextMetrics | null): void {
  metrics = m ?? defaultMetrics;
}

/** One drawn piece of text: baseline-left anchor in world space. */
export interface MTextGlyphRun {
  text: string;
  at: Point;
  height: number;
  rotation: number;
  bold: boolean;
  italic: boolean;
  /** `#rrggbb` or `aci:N`; absent = the entity colour. */
  color?: string;
  font?: string;
  widthFactor?: number;
}

export interface MTextLayout {
  /** Word by word, at the estimated positions: what the exporters write. */
  runs: MTextGlyphRun[];
  /** The same text in stretches to be drawn as one, for a renderer with a font of its own (`flow.ts`). */
  segments: MTextSegment[];
  /** Underline / overline / strike / fraction-bar segments, world space. */
  lines: Point[][];
  /** The text box (rotated), counter-clockwise from bottom-left. */
  box: Point[];
  /** Box size in local units. */
  width: number;
  height: number;
  /** How many columns the box holds (1 without columns). */
  columns: number;
}

/** AutoCAD's single line spacing: 5/3 of the text height. */
export const LINE_PITCH = 5 / 3;
/** A hostile column break count must not make a box kilometres wide. */
const MAX_COLUMNS = 200;

interface Piece {
  text: string;
  fmt: MFmt;
  h: number;
  w: number;
  stack?: { top: string; bottom: string; bar: string; sh: number; tw: number; bw: number };
  space: boolean;
  tab?: boolean;
  /** Which part of the text after this tab sits on its stop (0 start, 0.5 middle, 1 end). */
  anchor?: number;
}

/** One laid-out line: pieces from `x0`, `w` wide, inside a paragraph area running `area` wide from the column's left edge. */
interface Line {
  items: Piece[];
  /** Left edge of the first piece, from the column's left edge. */
  x0: number;
  w: number;
  h: number;
  /** Right limit of the paragraph (Infinity when nothing wraps). */
  right: number;
  align: "l" | "c" | "r";
  /** Widen the blanks so the line reaches `right`. */
  stretch: boolean;
  column: boolean;
}

/** AutoCAD's tab stops where a paragraph sets none: every four text heights. */
const DEFAULT_TAB = 4;

const heightOf = (f: MFmt, base: number) => f.heightAbs ?? base * (f.heightScale ?? 1);

function piecesOf(para: MParagraph, base: number): Piece[] {
  const out: Piece[] = [];
  for (const r of para.runs) {
    const h = heightOf(r.fmt, base);
    if (r.kind === "tab") out.push({ text: "", fmt: r.fmt, h, w: 0, space: true, tab: true });
    else if (r.kind === "stack") {
      const sh = h * 0.7;
      const tw = metrics(r.top, sh, r.fmt);
      const bw = metrics(r.bottom, sh, r.fmt);
      out.push({ text: "", fmt: r.fmt, h, w: Math.max(tw, bw) + h * 0.1, stack: { top: r.top, bottom: r.bottom, bar: r.bar, sh, tw, bw }, space: false });
    } else {
      // Words and blanks separately so wrapping can break between them.
      for (const part of r.text.split(/( +)/)) {
        if (part === "") continue;
        out.push({ text: part, fmt: r.fmt, h, w: metrics(part, h, r.fmt), space: /^ +$/.test(part) });
      }
    }
  }
  return out;
}

/** The first set stop past `x`, if any. */
const stopAfter = (x: number, stops: readonly MTabStop[], base: number): MTabStop | undefined => stops.find((s) => s.at * base > x + base * 1e-6);

/** How wide the tab at `pieces[i]` is when it starts at `x` (from the column's left edge). */
function tabWidth(pieces: readonly Piece[], i: number, x: number, stops: readonly MTabStop[], base: number): number {
  const eps = base * 1e-6;
  const stop = stopAfter(x, stops, base);
  if (!stop) return (Math.floor((x + eps) / (DEFAULT_TAB * base)) + 1) * DEFAULT_TAB * base - x;
  let w = stop.at * base - x;
  if (stop.type) {
    // What stands before the next tab is what the stop centres or right-aligns.
    let group = 0;
    for (let k = i + 1; k < pieces.length && !pieces[k].tab; k++) group += pieces[k].w;
    w -= stop.type === "r" ? group : group / 2;
  }
  return Math.max(0, w);
}

function breakLines(paras: readonly MParagraph[], base: number, wrap: number, entityAlign: "l" | "c" | "r"): Line[] {
  const lines: Line[] = [];
  for (const para of paras) {
    const p = para.props ?? {};
    const left = (p.left ?? 0) * base;
    const right = Number.isFinite(wrap) ? Math.max(left + base, wrap - (p.right ?? 0) * base) : Infinity;
    const align = p.align === "l" || p.align === "c" || p.align === "r" ? p.align : p.align ? "l" : entityAlign;
    const stops = [...(p.tabs ?? [])].sort((a, b) => a.at - b.at);
    const pieces = piecesOf(para, base);
    let first = true;
    let x0 = Math.max(0, left + (p.indent ?? 0) * base);
    let cur: Piece[] = [];
    let w = 0;
    const push = (last: boolean) => {
      while (cur.length && cur[cur.length - 1].space) w -= cur.pop()!.w; // trailing blanks do not count
      lines.push({
        items: cur,
        x0,
        w: Math.max(0, w),
        h: cur.reduce((m, q) => Math.max(m, q.h), cur.length ? 0 : base),
        right,
        align,
        stretch: Number.isFinite(right) && ((p.align === "j" && !last) || p.align === "d"),
        column: first && !!para.column,
      });
      first = false;
      x0 = left;
      cur = [];
      w = 0;
    };
    const tabbed = (q: Piece, i: number, x: number): Piece => {
      const type = stopAfter(x, stops, base)?.type;
      return { ...q, w: tabWidth(pieces, i, x, stops, base), anchor: type === "r" ? 1 : type ? 0.5 : 0 };
    };
    pieces.forEach((q, i) => {
      let piece = q.tab ? tabbed(q, i, x0 + w) : q;
      if (x0 + w + piece.w > right && cur.length && (!piece.space || piece.tab)) {
        push(false);
        if (q.tab) piece = tabbed(q, i, x0);
      }
      if (piece.space && !piece.tab && cur.length === 0 && !first) return; // no leading blanks after a wrap
      cur.push(piece);
      w += piece.w;
    });
    push(true);
  }
  return lines;
}

const sameLook = (a: MTextPart, b: MTextPart): boolean =>
  !a.stack && !b.stack && String(a.rules) === String(b.rules) && a.height === b.height && a.bold === b.bold && a.italic === b.italic && a.color === b.color && a.font === b.font && a.widthFactor === b.widthFactor;

/** Lays an MTEXT entity out. `width` 0 = no wrapping; with `columns`, `width` is one column's. */
export function layoutMText(e: MTextEntity): MTextLayout {
  const base = e.height > 0 ? e.height : 1;
  const wrap = e.width > 0 ? e.width : Infinity;
  const spacing = e.lineSpacing && e.lineSpacing > 0 ? e.lineSpacing : 1;
  const att = Math.min(9, Math.max(1, Math.round(e.attachment || 1)));
  const col = (att - 1) % 3; // 0 left, 1 centre, 2 right
  const row = Math.floor((att - 1) / 3); // 0 top, 1 middle, 2 bottom
  const lines = breakLines(parseMtext(shownText(e.text)), base, wrap, col === 0 ? "l" : col === 1 ? "c" : "r");

  // Into columns: a line goes to the next column at a column break, or when it would end below its column's height.
  const cols = e.columns;
  const room = (i: number): number => {
    if (!cols) return Infinity;
    if (cols.type === "dynamic" && !cols.autoHeight) {
      const h = cols.heights?.[i] ?? 0;
      return h > 0 && i < (cols.heights?.length ?? 0) - 1 ? h : Infinity;
    }
    const isLast = cols.type === "static" && i >= Math.max(1, cols.count) - 1;
    return !isLast && cols.height && cols.height > 0 ? cols.height : Infinity;
  };
  const at: { column: number; y: number }[] = [];
  const bottoms: number[] = [];
  let c = 0;
  let y = 0;
  let prev: Line | null = null;
  for (const l of lines) {
    const next: number = prev ? y + LINE_PITCH * Math.max(l.h, prev.h) * spacing : l.h;
    if (cols && prev && (l.column || next > room(c) * (1 + 1e-9)) && c < MAX_COLUMNS - 1) {
      c++;
      y = l.h;
    } else y = next;
    at.push({ column: c, y });
    bottoms[c] = y + l.h * 0.25;
    prev = l;
  }
  const natural = lines.reduce((m, l) => Math.max(m, l.x0 + l.w), 0);
  const colW = e.width > 0 ? e.width : natural;
  const count = cols ? Math.max(c + 1, cols.type === "static" ? Math.min(MAX_COLUMNS, Math.max(1, Math.round(cols.count))) : 1) : 1;
  const gutter = cols?.gutter ?? 0;
  const boxW = colW * count + gutter * (count - 1);
  const boxH = Math.max(...bottoms);
  const left = col === 0 ? 0 : col === 1 ? -boxW / 2 : -boxW;
  const top = row === 0 ? 0 : row === 1 ? boxH / 2 : boxH;

  const to = (lx: number, ly: number): Point => rotatePoint({ x: e.at.x + lx, y: e.at.y + ly }, e.at, e.rotation);
  const run = (text: string, lx: number, ly: number, h: number, f: MFmt): MTextGlyphRun => ({
    text,
    at: to(lx, ly),
    height: h,
    rotation: e.rotation,
    bold: !!f.bold,
    italic: !!f.italic || (f.oblique !== undefined && f.oblique > 0),
    ...(f.color ? { color: f.color } : {}),
    ...(f.font ? { font: f.font } : {}),
    ...(f.widthFactor ? { widthFactor: f.widthFactor } : {}),
  });
  const runs: MTextGlyphRun[] = [];
  const segs: Point[][] = [];
  const segments: MTextSegment[] = [];
  lines.forEach((l, i) => {
    const by = top - at[i].y;
    const slot = cols?.reversed ? count - 1 - at[i].column : at[i].column;
    const limit = Number.isFinite(l.right) ? l.right : colW;
    const slack = limit - l.x0 - l.w;
    let x = left + slot * (colW + gutter) + l.x0 + (l.align === "l" ? 0 : l.align === "c" ? slack / 2 : slack);
    // Justified: the blanks after the last tab share what is left of the line.
    const lastTab = l.items.reduce((k, q, j) => (q.tab ? j : k), -1);
    const blanks = l.stretch && slack > 0 ? l.items.filter((q, j) => q.space && j > lastTab) : [];
    // What is drawn as one (flow.ts): the line, or the text between two tabs.
    let open: MTextSegment | null = null;
    let anchor = l.align === "l" ? 0 : l.align === "c" ? 0.5 : 1;
    const drawn = (part: MTextPart, x: number, w: number) => {
      if (!open) segments.push((open = { at: to(x, by), rotation: e.rotation, width: 0, fit: false, anchor, parts: [] }));
      open.width += w;
      const tail = open.parts[open.parts.length - 1];
      if (tail && sameLook(tail, part)) tail.text += part.text;
      else open.parts.push(part);
    };
    l.items.forEach((item) => {
      const p = blanks.includes(item) ? { ...item, w: item.w + slack / blanks.length } : item;
      const f = p.fmt;
      const { at: _at, rotation: _rot, ...look } = run(p.text, x, by, p.h, f);
      void _at;
      void _rot;
      if (p.tab) {
        open = null;
        anchor = p.anchor ?? 0;
      } else if (p.stack) drawn({ ...look, stack: { top: p.stack.top, bottom: p.stack.bottom, bar: p.stack.bar, sh: p.stack.sh } }, x, p.w);
      else {
        const rules = [...(f.underline ? [-p.h * 0.15] : []), ...(f.overline ? [p.h * 1.1] : []), ...(f.strike ? [p.h * 0.35] : [])];
        drawn(rules.length ? { ...look, rules } : look, x, p.w);
        if (p !== item) open!.fit = true;
      }
      if (p.stack) {
        const s = p.stack;
        const cx = x + p.w / 2;
        const off = stackOffsets(p.h, s.sh, s.bar);
        runs.push(run(s.top, cx - s.tw / 2, by + off.top, s.sh, f));
        runs.push(run(s.bottom, cx - s.bw / 2, by + off.bottom, s.sh, f));
        if (off.bar !== null) segs.push([to(x, by + off.bar), to(x + p.w, by + off.bar)]);
      } else {
        if (!p.space) runs.push(run(p.text, x, by, p.h, f));
        if (f.underline) segs.push([to(x, by - p.h * 0.15), to(x + p.w, by - p.h * 0.15)]);
        if (f.overline) segs.push([to(x, by + p.h * 1.1), to(x + p.w, by + p.h * 1.1)]);
        if (f.strike) segs.push([to(x, by + p.h * 0.35), to(x + p.w, by + p.h * 0.35)]);
      }
      x += p.w;
    });
  });
  const box = [to(left, top - boxH), to(left + boxW, top - boxH), to(left + boxW, top), to(left, top)];
  return { runs, segments, lines: segs, box, width: boxW, height: boxH, columns: count };
}
