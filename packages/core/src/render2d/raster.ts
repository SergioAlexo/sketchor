import type { RgbaImage } from "../eps/tiff";
import { textToStrokes } from "../font";
import type { Point } from "../geometry";

/**
 * AG-02: the part of the Canvas 2D API the shared renderer (`drawEntities`) uses, in plain TypeScript, so a drawing
 * can be turned into pixels where there is no canvas (the CLI, the MCP server) without a native module or a package.
 * It draws what the app draws, anti-aliased; the differences are that lettering is always the built-in single-stroke
 * font (there are no system fonts to ask) and that a line's corners are rounded rather than mitred.
 */

type Rgba = readonly [number, number, number, number];
type Matrix = readonly [number, number, number, number, number, number];
type Shade = (x: number, y: number) => Rgba;

interface Gradient {
  stops: { t: number; color: Rgba }[];
  at: (x: number, y: number) => number;
  addColorStop(t: number, color: string): void;
}

/** Which part of the canvas may be painted: coverage 0..1 inside the box, nothing outside. */
interface Mask {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  data: Float32Array;
}

interface State {
  m: Matrix;
  clip: Mask | null;
  fillStyle: string | Gradient;
  strokeStyle: string | Gradient;
  globalAlpha: number;
  lineWidth: number;
  dash: readonly number[];
  font: string;
  textAlign: string;
  textBaseline: string;
}

/** Sub-scanlines per pixel row; across a row coverage is exact. */
const SUB = 8;
/** Width of a character in em: what the text layouts measure with (`textWidth`), so lettering fills the room it was given. */
const ADVANCE = 0.55;
/** How far a flattened arc may stray from the true one, in pixels. */
const ARC_TOL = 0.02;
/** Dashes one path may be cut into; past it the rest is drawn solid. */
const MAX_DASHES = 200_000;

/** `#rgb`, `#rrggbb(aa)`, `rgb()`/`rgba()`, white; anything else is black. */
export function parseColor(s: string): Rgba {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(s.trim())?.[1];
  if (hex) {
    const wide = hex.length <= 4 ? [...hex].map((c) => c + c).join("") : hex;
    const v = (i: number) => (i * 2 + 2 <= wide.length ? parseInt(wide.slice(i * 2, i * 2 + 2), 16) : 255);
    return [v(0), v(1), v(2), v(3) / 255];
  }
  const fn = /^rgba?\(([^)]*)\)$/i.exec(s.trim())?.[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (fn && fn.length >= 3 && fn.every(Number.isFinite)) return [fn[0], fn[1], fn[2], fn[3] ?? 1];
  return s.trim().toLowerCase() === "white" ? [255, 255, 255, 1] : [0, 0, 0, 1];
}

/** Lettering the stroke font lacks and drawings need, in its unit box (0.7 wide, capitals 1 high). */
const dot = (x: number, y: number): Point[] => [{ x, y }, { x: x + 0.04, y }];
const ring = (cx: number, cy: number, r: number): Point[] => Array.from({ length: 13 }, (_, i) => ({ x: cx + r * Math.cos((i * Math.PI) / 6), y: cy + r * Math.sin((i * Math.PI) / 6) }));
const run = (...v: number[]): Point[] => Array.from({ length: v.length / 2 }, (_, i) => ({ x: v[i * 2], y: v[i * 2 + 1] }));
const EXTRA: Record<string, Point[][]> = {
  "Ø": [ring(0.35, 0.5, 0.33), run(0.05, 0.05, 0.65, 0.95)],
  "⌀": [ring(0.35, 0.5, 0.33), run(0.05, 0.05, 0.65, 0.95)],
  "°": [ring(0.2, 0.85, 0.13)],
  "±": [run(0.05, 0.55, 0.55, 0.55), run(0.3, 0.3, 0.3, 0.8), run(0.05, 0.1, 0.55, 0.1)],
  "×": [run(0.1, 0.2, 0.55, 0.65), run(0.1, 0.65, 0.55, 0.2)],
  "=": [run(0.05, 0.35, 0.55, 0.35), run(0.05, 0.6, 0.55, 0.6)],
  '"': [run(0.22, 0.8, 0.22, 1), run(0.42, 0.8, 0.42, 1)],
  "!": [run(0.3, 0.3, 0.3, 1), dot(0.28, 0)],
  "?": [run(0.08, 0.8, 0.2, 0.97, 0.42, 0.97, 0.56, 0.8, 0.5, 0.6, 0.32, 0.45, 0.32, 0.28), dot(0.3, 0)],
  "*": [run(0.3, 0.35, 0.3, 0.85), run(0.08, 0.47, 0.52, 0.73), run(0.08, 0.73, 0.52, 0.47)],
  ";": [dot(0.28, 0.6), run(0.32, 0.05, 0.24, -0.12)],
  "<": [run(0.55, 0.15, 0.1, 0.45, 0.55, 0.75)],
  ">": [run(0.1, 0.15, 0.55, 0.45, 0.1, 0.75)],
  "[": [run(0.45, 1.05, 0.2, 1.05, 0.2, -0.05, 0.45, -0.05)],
  "]": [run(0.2, 1.05, 0.45, 1.05, 0.45, -0.05, 0.2, -0.05)],
  "\\": [run(0, 1, 0.5, 0)],
  "|": [run(0.3, -0.1, 0.3, 1.1)],
  "–": [run(0.05, 0.45, 0.6, 0.45)],
  "—": [run(0, 0.45, 0.7, 0.45)],
  "·": [dot(0.28, 0.45)],
  S: [run(0.58, 0.86, 0.46, 0.98, 0.18, 0.98, 0.05, 0.85, 0.05, 0.66, 0.16, 0.55, 0.47, 0.46, 0.6, 0.34, 0.6, 0.15, 0.46, 0.02, 0.18, 0.02, 0.04, 0.14)],
  "Б": [run(0.55, 1, 0.05, 1, 0.05, 0, 0.42, 0, 0.58, 0.12, 0.58, 0.42, 0.42, 0.55, 0.05, 0.55)],
  "Г": [run(0.55, 1, 0.05, 1, 0.05, 0)],
  "Ґ": [run(0.55, 1.18, 0.55, 1, 0.05, 1, 0.05, 0)],
  "Д": [run(0, -0.15, 0, 0.05, 0.65, 0.05, 0.65, -0.15), run(0.1, 0.05, 0.2, 1, 0.55, 1, 0.55, 0.05)],
  "Є": [run(0.6, 0.85, 0.45, 1, 0.22, 1, 0.05, 0.8, 0.05, 0.2, 0.22, 0, 0.45, 0, 0.6, 0.15), run(0.05, 0.5, 0.42, 0.5)],
  "Ж": [run(0.33, 0, 0.33, 1), run(0, 1, 0.66, 0), run(0, 0, 0.66, 1)],
  "З": [run(0.05, 0.86, 0.2, 1, 0.42, 1, 0.56, 0.87, 0.56, 0.66, 0.42, 0.54, 0.22, 0.54), run(0.42, 0.54, 0.6, 0.4, 0.6, 0.14, 0.44, 0, 0.18, 0, 0.03, 0.14)],
  "И": [run(0.05, 1, 0.05, 0, 0.6, 1, 0.6, 0)],
  "Й": [run(0.05, 1, 0.05, 0, 0.6, 1, 0.6, 0), run(0.2, 1.2, 0.32, 1.1, 0.45, 1.2)],
  "Л": [run(0, 0, 0.12, 0.1, 0.2, 1, 0.6, 1, 0.6, 0)],
  "П": [run(0.05, 0, 0.05, 1, 0.6, 1, 0.6, 0)],
  "Ф": [run(0.33, 0, 0.33, 1), run(0.2, 0.85, 0.46, 0.85, 0.62, 0.7, 0.62, 0.42, 0.46, 0.27, 0.2, 0.27, 0.04, 0.42, 0.04, 0.7, 0.2, 0.85)],
  "Ц": [run(0.05, 1, 0.05, 0, 0.65, 0, 0.65, -0.15), run(0.52, 1, 0.52, 0)],
  "Ч": [run(0.05, 1, 0.05, 0.6, 0.18, 0.45, 0.58, 0.45), run(0.58, 1, 0.58, 0)],
  "Ш": [run(0.02, 1, 0.02, 0, 0.64, 0, 0.64, 1), run(0.33, 0, 0.33, 1)],
  "Щ": [run(0.02, 1, 0.02, 0, 0.68, 0, 0.68, -0.15), run(0.3, 0, 0.3, 1), run(0.58, 0, 0.58, 1)],
  "Ъ": [run(0, 1, 0.15, 1, 0.15, 0, 0.45, 0, 0.6, 0.12, 0.6, 0.42, 0.45, 0.55, 0.15, 0.55)],
  "Ы": [run(0.03, 1, 0.03, 0, 0.3, 0, 0.43, 0.12, 0.43, 0.42, 0.3, 0.55, 0.03, 0.55), run(0.62, 0, 0.62, 1)],
  "Ь": [run(0.08, 1, 0.08, 0, 0.42, 0, 0.58, 0.12, 0.58, 0.42, 0.42, 0.55, 0.08, 0.55)],
  "Э": [run(0.05, 0.85, 0.2, 1, 0.43, 1, 0.6, 0.8, 0.6, 0.2, 0.43, 0, 0.2, 0, 0.05, 0.15), run(0.23, 0.5, 0.6, 0.5)],
  "Ю": [run(0.03, 0, 0.03, 1), run(0.03, 0.5, 0.2, 0.5), run(0.33, 1, 0.53, 1, 0.65, 0.8, 0.65, 0.2, 0.53, 0, 0.33, 0, 0.2, 0.2, 0.2, 0.8, 0.33, 1)],
  "Я": [run(0.6, 0, 0.6, 1, 0.22, 1, 0.07, 0.88, 0.07, 0.6, 0.22, 0.48, 0.6, 0.48), run(0.35, 0.48, 0.05, 0)],
};
/** Cyrillic capitals that look like Latin ones. */
const LATIN: Record<string, string> = { "А": "A", "В": "B", "Е": "E", "Ё": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "У": "Y", "Х": "X", "І": "I", "Ї": "I" };
const TOFU: Point[][] = [run(0.05, 0, 0.6, 0, 0.6, 1, 0.05, 1, 0.05, 0)];

function glyphOf(ch: string): Point[][] | null {
  if (!ch.trim()) return [];
  const capital = ch.toUpperCase();
  const extra = EXTRA[ch] ?? EXTRA[capital];
  if (extra) return extra;
  // An accented letter without its accent is still the letter.
  const strokes = textToStrokes(LATIN[capital] ?? ch.normalize("NFD")[0], { x: 0, y: 0 }, 1, 0);
  return strokes.length ? strokes : null;
}

const apply = (m: Matrix, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const det = (m: Matrix): number => m[0] * m[3] - m[1] * m[2];

/** The part of a→b inside the box as two fractions, or null. */
function clipSpan(a: Point, b: Point, x0: number, y0: number, x1: number, y1: number): [number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 < t1 ? [t0, t1] : null;
}

export class RasterContext {
  readonly pixels: Uint8ClampedArray;
  readonly canvas: { width: number; height: number };
  /** Characters no glyph was found for; each was drawn as an empty box. */
  readonly missing = new Set<string>();
  private s: State = {
    m: [1, 0, 0, 1, 0, 0], clip: null, fillStyle: "#000000", strokeStyle: "#000000", globalAlpha: 1, lineWidth: 1,
    dash: [], font: "10px sans-serif", textAlign: "left", textBaseline: "alphabetic",
  };
  private stack: State[] = [];
  /** One row of coverage, all zero between calls. */
  private cover: Float32Array;
  /** The path so far, in device pixels. */
  private path: { pts: Point[]; closed: boolean }[] = [];

  constructor(readonly width: number, readonly height: number, background: string) {
    this.canvas = { width, height };
    this.cover = new Float32Array(width);
    this.pixels = new Uint8ClampedArray(width * height * 4);
    const [r, g, b, a] = parseColor(background);
    for (let i = 0; i < this.pixels.length; i += 4) this.pixels.set([r, g, b, a * 255], i);
  }

  get fillStyle() { return this.s.fillStyle; }
  set fillStyle(v) { this.s.fillStyle = v; }
  get strokeStyle() { return this.s.strokeStyle; }
  set strokeStyle(v) { this.s.strokeStyle = v; }
  get globalAlpha() { return this.s.globalAlpha; }
  set globalAlpha(v) { if (v >= 0 && v <= 1) this.s.globalAlpha = v; }
  get lineWidth() { return this.s.lineWidth; }
  set lineWidth(v) { if (v > 0 && Number.isFinite(v)) this.s.lineWidth = v; }
  get font() { return this.s.font; }
  set font(v) { this.s.font = v; }
  get textAlign() { return this.s.textAlign; }
  set textAlign(v) { this.s.textAlign = v; }
  get textBaseline() { return this.s.textBaseline; }
  set textBaseline(v) { this.s.textBaseline = v; }
  setLineDash(d: readonly number[]): void { this.s.dash = d.every((v) => v >= 0 && Number.isFinite(v)) ? (d.length % 2 ? [...d, ...d] : [...d]) : []; }
  getLineDash(): number[] { return [...this.s.dash]; }

  save(): void { this.stack.push({ ...this.s }); }
  restore(): void { this.s = this.stack.pop() ?? this.s; }
  getTransform() { const [a, b, c, d, e, f] = this.s.m; return { a, b, c, d, e, f }; }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void { this.s.m = [a, b, c, d, e, f]; }
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void { this.s.m = times(this.s.m, [a, b, c, d, e, f]); }
  translate(x: number, y: number): void { this.transform(1, 0, 0, 1, x, y); }
  scale(x: number, y: number): void { this.transform(x, 0, 0, y, 0, 0); }
  rotate(a: number): void { this.transform(Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0); }

  beginPath(): void { this.path = []; }
  private add(x: number, y: number, start: boolean): void {
    const p = apply(this.s.m, x, y);
    if (!Number.isFinite(p.x + p.y)) return;
    const last = this.path[this.path.length - 1];
    if (start || !last) this.path.push({ pts: [p], closed: false });
    else if (last.closed) this.path.push({ pts: [last.pts[0], p], closed: false });
    else last.pts.push(p);
  }
  moveTo(x: number, y: number): void { this.add(x, y, true); }
  lineTo(x: number, y: number): void { this.add(x, y, false); }
  closePath(): void { const last = this.path[this.path.length - 1]; if (last) last.closed = true; }
  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }
  arc(cx: number, cy: number, r: number, a0: number, a1: number, ccw = false): void {
    const full = Math.PI * 2;
    let sweep = ccw ? a0 - a1 : a1 - a0;
    if (sweep >= full) sweep = full;
    else sweep = ((sweep % full) + full) % full;
    const px = Math.max(r * Math.sqrt(Math.abs(det(this.s.m))), 1e-9);
    const n = Math.min(4096, Math.max(1, Math.ceil(sweep / (2 * Math.acos(Math.max(0.5, 1 - ARC_TOL / px))))));
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((ccw ? -sweep : sweep) * i) / n;
      this.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
  }

  private gradient(at: Gradient["at"]): Gradient {
    const stops: Gradient["stops"] = [];
    return { stops, at, addColorStop: (t, color) => void stops.push({ t, color: parseColor(color) }) };
  }
  /** Gradients take device pixels: the renderer only makes them with no transform set. */
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): Gradient {
    const dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy;
    return this.gradient((x, y) => (l ? ((x - x0) * dx + (y - y0) * dy) / l : 1));
  }
  /** From the focus (its radius is always 0 here) out to the circle. */
  createRadialGradient(fx: number, fy: number, _r0: number, cx: number, cy: number, r: number): Gradient {
    const ux = cx - fx, uy = cy - fy, a = ux * ux + uy * uy - r * r;
    return this.gradient((x, y) => {
      const px = x - fx, py = y - fy, b = px * ux + py * uy, c = px * px + py * py;
      if (Math.abs(a) < 1e-9) return b ? c / (2 * b) : 0;
      return (b - Math.sqrt(Math.max(0, b * b - a * c))) / a;
    });
  }

  fill(rule: "nonzero" | "evenodd" = "nonzero"): void {
    this.paint(this.path.map((p) => p.pts), rule === "evenodd", this.shade(this.s.fillStyle));
  }
  clip(rule: "nonzero" | "evenodd" = "nonzero"): void {
    const rings = this.path.map((p) => p.pts);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of rings) for (const p of r) {
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
    const old = this.s.clip;
    const box = { x0: Math.max(old?.x0 ?? 0, Math.floor(x0)), y0: Math.max(old?.y0 ?? 0, Math.floor(y0)), x1: Math.min(old?.x1 ?? this.width, Math.ceil(x1)), y1: Math.min(old?.y1 ?? this.height, Math.ceil(y1)) };
    if (!(box.x1 > box.x0 && box.y1 > box.y0)) {
      this.s.clip = { x0: 0, y0: 0, x1: 0, y1: 0, data: new Float32Array(0) };
      return;
    }
    const w = box.x1 - box.x0;
    const data = new Float32Array(w * (box.y1 - box.y0));
    // The rows come back already cut to the old clip.
    this.rows(rings, rule === "evenodd", (y, from, to, cover) => {
      for (let x = Math.max(from, box.x0); x < Math.min(to, box.x1); x++) data[(y - box.y0) * w + x - box.x0] = cover[x];
    });
    this.s.clip = { ...box, data };
  }

  stroke(): void {
    const half = (this.s.lineWidth * Math.sqrt(Math.abs(det(this.s.m)))) / 2;
    this.strokeRuns(this.path.map((p) => (p.closed ? [...p.pts, p.pts[0]] : p.pts)), half, this.s.dash.map((d) => d * Math.sqrt(Math.abs(det(this.s.m)))));
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    const kept = this.path;
    this.path = [];
    this.rect(x, y, w, h);
    this.stroke();
    this.path = kept;
  }

  private strokeRuns(runs: readonly Point[][], half: number, dash: readonly number[], round = false): void {
    const rings: Point[][] = [];
    const pad = half + 1;
    const period = dash.reduce((a, b) => a + b, 0);
    // Every piece goes the same way round, so overlaps add up to "covered" under the non-zero rule.
    const disc = (c: Point) => {
      const n = Math.max(8, Math.ceil(half * 4));
      rings.push(Array.from({ length: n }, (_, i) => ({ x: c.x + half * Math.cos((-2 * Math.PI * i) / n), y: c.y + half * Math.sin((-2 * Math.PI * i) / n) })));
    };
    const quad = (a: Point, b: Point, nx: number, ny: number) =>
      rings.push([{ x: a.x + nx, y: a.y + ny }, { x: b.x + nx, y: b.y + ny }, { x: b.x - nx, y: b.y - ny }, { x: a.x - nx, y: a.y - ny }]);
    let dashes = 0;
    for (const pts of runs) {
      let along = 0;
      let before: Point | null = null;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const dx = b.x - a.x, dy = b.y - a.y, l = Math.hypot(dx, dy);
        if (l < 1e-9) continue;
        const u = { x: dx / l, y: dy / l };
        const nx = -u.y * half, ny = u.x * half;
        const span = clipSpan(a, b, -pad, -pad, this.width + pad, this.height + pad);
        if (span) {
          const at = (d: number): Point => ({ x: a.x + u.x * d, y: a.y + u.y * d });
          const from = span[0] * l, to = span[1] * l;
          if (!(period > 0) || dashes > MAX_DASHES) {
            quad(at(from), at(to), nx, ny);
            // The notch outside a gentle bend is a small part of a pixel; only a real corner needs filling.
            if (before && half * (1 - before.x * u.x - before.y * u.y) > 0.1) disc(a);
          } else {
            // Start at the dash the visible part begins in, so a line that runs far off the page costs nothing there.
            let d = along + from - ((along + from) % period);
            for (let k = 0; d < along + to; k = (k + 1) % dash.length) {
              const end = d + dash[k];
              if (k % 2 === 0) {
                const p = Math.max(d - along, from), q = Math.min(end - along, to);
                if (q > p) {
                  quad(at(p), at(q), nx, ny);
                  dashes++;
                }
              }
              d = end;
            }
          }
          if (round && i === 1) disc(a);
          if (round && i === pts.length - 1) disc(b);
        }
        along += l;
        before = u;
      }
    }
    this.paint(rings, false, this.shade(round ? this.s.fillStyle : this.s.strokeStyle));
  }

  private fontPx(): number { return Number(/([\d.]+)px/.exec(this.s.font)?.[1] ?? 10); }
  measureText(text: string): { width: number } { return { width: [...text].length * this.fontPx() * ADVANCE }; }

  fillText(text: string, x: number, y: number): void {
    const px = this.fontPx();
    const slant = /\bitalic\b/.test(this.s.font) ? 0.2 : 0;
    const chars = [...text];
    const advance = px * ADVANCE, cap = px * 0.72, wide = advance / 0.82;
    const left = x - (this.s.textAlign === "center" ? 0.5 : this.s.textAlign === "right" ? 1 : 0) * advance * chars.length;
    const base = y + ({ middle: cap / 2, top: px * 0.85, bottom: -px * 0.2 }[this.s.textBaseline] ?? 0);
    const runs: Point[][] = [];
    chars.forEach((ch, i) => {
      const glyph = glyphOf(ch);
      if (!glyph) this.missing.add(ch);
      for (const stroke of glyph ?? TOFU) runs.push(stroke.map((p) => apply(this.s.m, left + i * advance + (p.x + 0.06 + p.y * slant) * wide, base - p.y * cap)));
    });
    const size = Math.sqrt(Math.abs(det(this.s.m)));
    this.strokeRuns(runs, Math.max(0.45, px * size * (/\bbold\b/.test(this.s.font) ? 0.065 : 0.04)), [], true);
  }

  drawImage(img: RgbaImage, x: number, y: number, w: number, h: number): void {
    const m = times(this.s.m, [w / img.width, 0, 0, h / img.height, x, y]);
    const k = det(m);
    if (!k || !img.width || !img.height) return;
    // Each pixel averages the picture's own pixels under it, so a photo scaled down does not shimmer.
    const step = Math.min(8, Math.max(1, Math.round(1 / Math.sqrt(Math.abs(k)))));
    const shade: Shade = (px, py) => {
      let r = 0, g = 0, b = 0, a = 0;
      for (let i = 0; i < step; i++) for (let j = 0; j < step; j++) {
        const dx = px + (i + 0.5) / step - 0.5 - m[4], dy = py + (j + 0.5) / step - 0.5 - m[5];
        const u = Math.min(img.width - 1, Math.max(0, Math.floor((m[3] * dx - m[2] * dy) / k)));
        const v = Math.min(img.height - 1, Math.max(0, Math.floor((m[0] * dy - m[1] * dx) / k)));
        const o = (v * img.width + u) * 4, al = img.rgba[o + 3];
        r += img.rgba[o] * al; g += img.rgba[o + 1] * al; b += img.rgba[o + 2] * al; a += al;
      }
      return a ? [r / a, g / a, b / a, a / (255 * step * step)] : [0, 0, 0, 0];
    };
    const at = (u: number, v: number) => apply(m, u, v);
    this.paint([[at(0, 0), at(img.width, 0), at(img.width, img.height), at(0, img.height)]], false, shade);
  }

  private shade(style: string | Gradient): Shade {
    if (typeof style === "string") {
      const c = parseColor(style);
      return () => c;
    }
    const stops = [...style.stops].sort((a, b) => a.t - b.t);
    if (!stops.length) return () => [0, 0, 0, 0];
    return (x, y) => {
      const t = style.at(x, y);
      const i = stops.findIndex((s) => s.t >= t);
      if (i === 0) return stops[0].color;
      if (i < 0) return stops[stops.length - 1].color;
      const a = stops[i - 1], b = stops[i];
      const f = (t - a.t) / (b.t - a.t || 1);
      return [0, 1, 2, 3].map((c) => a.color[c] + (b.color[c] - a.color[c]) * f) as unknown as Rgba;
    };
  }

  private paint(rings: readonly Point[][], evenOdd: boolean, shade: Shade): void {
    const alpha = this.s.globalAlpha, px = this.pixels;
    this.rows(rings, evenOdd, (y, from, to, cover) => {
      for (let x = from; x < to; x++) {
        if (cover[x] < 1 / 512) continue;
        const c = shade(x + 0.5, y + 0.5);
        const a = Math.min(1, cover[x]) * c[3] * alpha, o = (y * this.width + x) * 4;
        const under = (px[o + 3] / 255) * (1 - a), out = a + under;
        if (out <= 0) continue;
        for (let k = 0; k < 3; k++) px[o + k] = (c[k] * a + px[o + k] * under) / out;
        px[o + 3] = out * 255;
      }
    });
  }

  /** Coverage of the filled rings, row by row, already cut to the clip. */
  private rows(rings: readonly Point[][], evenOdd: boolean, row: (y: number, from: number, to: number, cover: Float32Array) => void): void {
    const { clip } = this.s;
    const X0 = clip?.x0 ?? 0, X1 = clip?.x1 ?? this.width, Y0 = (clip?.y0 ?? 0) * SUB, Y1 = (clip?.y1 ?? this.height) * SUB;
    if (X1 <= X0 || Y1 <= Y0) return;
    // An edge crosses sub-scanline j where its y passes (j + 0.5) / SUB.
    interface Edge { from: number; to: number; x: number; dx: number; dir: number }
    const edges: Edge[] = [];
    for (const ring of rings) for (let i = 0; i < ring.length; i++) {
      let a = ring[i], b = ring[(i + 1) % ring.length], dir = 1;
      if (a.y > b.y) [a, b, dir] = [b, a, -1];
      const from = Math.max(Y0, Math.ceil(a.y * SUB - 0.5)), to = Math.min(Y1, Math.ceil(b.y * SUB - 0.5));
      if (from >= to) continue;
      const dx = (b.x - a.x) / (b.y - a.y) / SUB;
      edges.push({ from, to, x: a.x + ((from + 0.5) / SUB - a.y) * dx * SUB, dx, dir });
    }
    if (!edges.length) return;
    edges.sort((p, q) => p.from - q.from);
    const cover = this.cover;
    let active: Edge[] = [];
    let next = 0;
    let lo = X1, hi = X0;
    const span = (l: number, r: number) => {
      l = Math.max(X0, l); r = Math.min(X1, r);
      if (r <= l) return;
      const i = Math.floor(l), j = Math.min(Math.floor(r), X1 - 1);
      if (i === j) cover[i] += (r - l) / SUB;
      else {
        cover[i] += (i + 1 - l) / SUB;
        for (let x = i + 1; x < j; x++) cover[x] += 1 / SUB;
        cover[j] += (r - j) / SUB;
      }
      if (i < lo) lo = i;
      if (j + 1 > hi) hi = j + 1;
    };
    for (let j = edges[0].from; j < Y1; j++) {
      if (!active.length) {
        if (next >= edges.length) break;
      }
      while (next < edges.length && edges[next].from === j) active.push(edges[next++]);
      if (active.length) {
        active.sort((p, q) => p.x - q.x);
        let wind = 0, start = 0;
        for (const e of active) {
          const inside = evenOdd ? wind & 1 : wind;
          wind += e.dir;
          const now = evenOdd ? wind & 1 : wind;
          if (!inside && now) start = e.x;
          else if (inside && !now) span(start, e.x);
          e.x += e.dx;
        }
        active = active.filter((e) => e.to > j + 1);
      }
      const last = !active.length && next >= edges.length;
      if ((j + 1) % SUB === 0 || last || j + 1 === Y1) {
        if (hi > lo) {
          const y = Math.floor(j / SUB);
          if (clip) for (let x = lo; x < hi; x++) cover[x] *= clip.data[(y - clip.y0) * (clip.x1 - clip.x0) + x - clip.x0];
          row(y, lo, hi, cover);
          cover.fill(0, lo, hi);
        }
        lo = X1; hi = X0;
        if (last) break;
      }
    }
  }
}
