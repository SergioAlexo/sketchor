import type { DimensionEntity } from "../entities";
import { newEntityId } from "../entities";
import { textToStrokes } from "../font";
import type { Point } from "../geometry";
import type { DimBuildOptions } from "./build";

/**
 * DR-03: weld symbols (ISO 2553 system B, which is also AWS A2.4: the symbol
 * below the reference line is for the arrow side, above it for the other
 * side). A symbol is a `DimensionEntity` of kind `weld` with `defPoints` =
 * arrow tip and the start of the reference line; its content is typeable text
 * in `textOverride`:
 *
 *     fillet 5 50-100 | v 3 | around field | MAG 135
 *     arrow side      | other side | marks | tail
 *
 * A side is `fillet`, `square` or `v`, then an optional size (left of the
 * symbol) and length/pitch (right of it). Either side may be empty.
 */

export type WeldShape = "fillet" | "square" | "v";

export interface WeldSide {
  shape: WeldShape;
  size: string;
  length: string;
}

export interface WeldSpec {
  arrow: WeldSide | null;
  other: WeldSide | null;
  around: boolean;
  field: boolean;
  tail: string;
}

const SHAPES: Record<string, WeldShape> = { fillet: "fillet", f: "fillet", square: "square", sq: "square", v: "v", "single-v": "v" };

function side(text: string): WeldSide | null {
  const [name = "", size = "", ...length] = text.trim().split(/\s+/);
  const shape = SHAPES[name.toLowerCase()];
  return shape ? { shape, size, length: length.join(" ") } : null;
}

/** Never throws; an unknown shape name leaves that side empty. */
export function parseWeld(content: string | undefined): WeldSpec {
  const [arrow = "", other = "", marks = "", ...tail] = (content ?? "").split("|");
  const words = marks.toLowerCase().split(/[\s,]+/);
  return { arrow: side(arrow), other: side(other), around: words.includes("around"), field: words.includes("field"), tail: tail.join("|").trim().slice(0, 200) };
}

/** Whether the text describes anything to draw beyond a bare reference line. */
export function isWeldContent(content: string): boolean {
  const w = parseWeld(content);
  return !!(w.arrow || w.other);
}

function words(text: string, x: number, y: number, h: number): { strokes: Point[][]; width: number } {
  const raw = textToStrokes(text, { x: 0, y: 0 }, h, 0);
  if (!raw.length) return { strokes: [], width: 0 };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const run of raw)
    for (const p of run) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  return { strokes: raw.map((run) => run.map((p) => ({ x: p.x - minX + x, y: p.y - (minY + maxY) / 2 + y }))), width: maxX - minX };
}

/**
 * The reference line, symbols, marks and tail as strokes, plus the leader from
 * the reference line to the tip (the arrow head is the caller's). `h` is the
 * lettering height.
 */
export function layoutWeld(content: string | undefined, tip: Point, start: Point, h: number): { lines: Point[][]; dots: Point[][] } {
  const w = parseWeld(content);
  const dir = start.x >= tip.x ? 1 : -1;
  const lines: Point[][] = [[tip, start]];
  const dots: Point[][] = [];
  const gap = h * 0.6;
  const symbol = h * 1.2;

  const measure = (s: WeldSide | null) => ({ size: s ? words(s.size, 0, 0, h).width : 0, length: s ? words(s.length, 0, 0, h).width : 0 });
  const a = measure(w.arrow);
  const o = measure(w.other);
  const sizeW = Math.max(a.size, o.size);
  const lengthW = Math.max(a.length, o.length);
  const total = gap + sizeW + gap + symbol + gap + lengthW + gap;
  const at = (d: number) => start.x + dir * d;
  const end: Point = { x: at(total), y: start.y };
  lines.push([start, end]);

  // Text and symbols always read left to right, whichever way the line runs.
  const left = dir > 0 ? start.x : end.x;
  const symbolLeft = left + gap + sizeW + gap;
  const draw = (s: WeldSide, up: number) => {
    const y = start.y;
    const top = y + up * symbol * 0.8;
    if (s.shape === "fillet") lines.push([{ x: symbolLeft, y }, { x: symbolLeft, y: top }, { x: symbolLeft + symbol * 0.8, y }]);
    else if (s.shape === "square") for (const f of [0.25, 0.65]) lines.push([{ x: symbolLeft + symbol * f, y }, { x: symbolLeft + symbol * f, y: top }]);
    else lines.push([{ x: symbolLeft, y: top }, { x: symbolLeft + symbol / 2, y }, { x: symbolLeft + symbol, y: top }]);
    const textY = y + up * h;
    if (s.size) lines.push(...words(s.size, left + gap, textY, h).strokes);
    if (s.length) lines.push(...words(s.length, symbolLeft + symbol + gap, textY, h).strokes);
  };
  if (w.arrow) draw(w.arrow, -1);
  if (w.other) draw(w.other, 1);

  if (w.around) {
    const r = h * 0.45;
    lines.push(Array.from({ length: 25 }, (_, i) => ({ x: start.x + r * Math.cos((i * Math.PI) / 12), y: start.y + r * Math.sin((i * Math.PI) / 12) })));
  }
  if (w.field) {
    const pole = { x: start.x, y: start.y + h * 2 };
    lines.push([start, pole]);
    dots.push([pole, { x: pole.x + dir * h, y: pole.y - h * 0.35 }, { x: pole.x, y: pole.y - h * 0.7 }, pole]);
  }
  if (w.tail) {
    const spread = h * 0.9;
    lines.push([{ x: end.x + dir * spread, y: end.y + spread }, end, { x: end.x + dir * spread, y: end.y - spread }]);
    const width = words(w.tail, 0, 0, h).width;
    lines.push(...words(w.tail, dir > 0 ? end.x + spread : end.x - spread - width, end.y, h).strokes);
  }
  return { lines, dots };
}

export function buildWeld(content: string, tip: Point, start: Point, o: DimBuildOptions = {}): DimensionEntity {
  return {
    id: o.id ?? newEntityId(),
    type: "dimension",
    kind: "weld",
    defPoints: [{ x: tip.x, y: tip.y }, { x: start.x, y: start.y }],
    driving: false,
    textOverride: content,
    ...(o.layer ? { layer: o.layer } : {}),
    ...(o.style ? { style: o.style } : {}),
  };
}
