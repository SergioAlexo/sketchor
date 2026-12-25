import type { Point } from "./geometry";
import { bulgeToArc, arcPointAt, arcSweep } from "./geometry";

/**
 * D-01: compiled AutoCAD shape fonts (.shx), read so a `shx:<name>` text style engraves and explodes with the
 * lettering the drawing was made with. Supports the "shapes 1.0" (regular) and "unifont 1.0" (Unicode) files and
 * every shape code: vectors (16 directions), pen up/down, scale, push/pop, subshapes, displacements, octant /
 * fractional / bulge arcs and the vertical-text skip. Big fonts (CJK) are refused with a message. Never throws;
 * subshape nesting, the position stack and the work per glyph are capped, so a hostile file terminates.
 */

export interface ShxFont {
  name: string;
  /** Height of a capital above the baseline, in shape units (the font's "above" value). */
  above: number;
  /** Strokes of one character in shape units, pen starting at (0, 0); `advance` is where the pen ends. Null when the font has no shape for it. */
  glyph(codePoint: number): { strokes: Point[][]; advance: number } | null;
}

export type ShxResult = { font: ShxFont; error?: undefined } | { font?: undefined; error: string };

const MAX_DEPTH = 10;
const MAX_OPS = 20_000;
const MAX_STACK = 16;

/** The 16 vector directions of a shape byte's low nibble (on a unit square, as AutoCAD defines them). */
const DIRS: [number, number][] = [
  [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [-0.5, 1], [-1, 1], [-1, 0.5],
  [-1, 0], [-1, -0.5], [-1, -1], [-0.5, -1], [0, -1], [0.5, -1], [1, -1], [1, -0.5],
];

export function parseShx(bytes: Uint8Array): ShxResult {
  try {
    return parse(bytes);
  } catch {
    return { error: "This shape font could not be read." };
  }
}

function parse(b: Uint8Array): ShxResult {
  const eof = b.indexOf(0x1a);
  if (eof < 0 || eof > 64) return { error: "Not an AutoCAD shape font (.shx)." };
  const header = String.fromCharCode(...b.subarray(0, eof)).toLowerCase();
  if (!header.startsWith("autocad-86")) return { error: "Not an AutoCAD shape font (.shx)." };
  const u16 = (o: number) => (b[o] ?? 0) | ((b[o + 1] ?? 0) << 8);
  const u32 = (o: number) => u16(o) + u16(o + 2) * 65536;
  const shapes = new Map<number, Uint8Array>();
  let name = "";
  let above = 0;
  let unicode = false;
  /** Index of the NUL that ends a name starting at `o` in `buf` (or `end`). */
  const nameEnd = (o: number, end: number, buf: Uint8Array = b) => {
    let i = o;
    while (i < end && buf[i] !== 0) i++;
    return i;
  };
  if (header.includes("bigfont")) return { error: "Big fonts (Asian shape fonts) are not supported yet." };
  if (header.includes("unifont")) {
    unicode = true;
    let p = eof + 1;
    const count = Math.min(u32(p), 70_000);
    const infoLen = u16(p + 4);
    p += 6;
    if (p + infoLen > b.length) return { error: "Damaged shape font." };
    const ne = nameEnd(p, p + infoLen);
    name = String.fromCharCode(...b.subarray(p, ne));
    above = b[ne + 1] ?? 0;
    p += infoLen;
    for (let i = 0; i < count && p + 4 <= b.length; i++) {
      const num = u16(p);
      const len = u16(p + 2);
      p += 4;
      if (p + len > b.length) break;
      const def = b.subarray(p, p + len);
      const skip = nameEnd(0, def.length, def) + 1;
      shapes.set(num, def.subarray(Math.min(skip, def.length)));
      p += len;
    }
  } else {
    let p = eof + 1;
    const count = u16(p + 4);
    p += 6;
    const index: [number, number][] = [];
    for (let i = 0; i < count && p + 4 <= b.length; i++, p += 4) index.push([u16(p), u16(p + 2)]);
    for (const [num, len] of index) {
      if (p + len > b.length) break;
      const def = b.subarray(p, p + len);
      const ne = nameEnd(0, def.length, def);
      const body = def.subarray(Math.min(ne + 1, def.length));
      if (num === 0) {
        name = String.fromCharCode(...def.subarray(0, ne));
        above = body[0] ?? 0;
      } else shapes.set(num, body);
      p += len;
    }
  }
  if (shapes.size === 0) return { error: "The shape font has no shapes." };
  if (!(above > 0)) above = 10;
  const memo = new Map<number, { strokes: Point[][]; advance: number } | null>();
  return {
    font: {
      name: name.trim() || "SHX",
      above,
      glyph(cp) {
        if (memo.has(cp)) return memo.get(cp)!;
        const def = shapes.get(cp);
        const g = def ? run(def, shapes, unicode) : null;
        memo.set(cp, g);
        return g;
      },
    },
  };
}

/** Executes one shape's bytes. */
function run(def: Uint8Array, shapes: Map<number, Uint8Array>, unicode: boolean): { strokes: Point[][]; advance: number } {
  const strokes: Point[][] = [];
  let cur: Point = { x: 0, y: 0 };
  let pen = true;
  let scale = 1;
  let line: Point[] | null = null;
  const stack: Point[] = [];
  let ops = 0;
  const lineTo = (to: Point) => {
    if (pen) {
      if (!line) {
        line = [cur];
        strokes.push(line);
      }
      line.push(to);
    }
    cur = to;
  };
  const moveTo = (to: Point) => {
    cur = to;
    line = null;
  };
  const go = (to: Point) => (pen ? lineTo(to) : moveTo(to));
  const arc = (center: Point, r: number, a0: number, a1: number, ccw: boolean) => {
    // A whole number of turns (an 8-octant circle) is a full circle, not nothing.
    const sweep = Math.abs(a1 - a0) >= 2 * Math.PI - 1e-9 ? 2 * Math.PI : arcSweep(a0, a1, ccw);
    const n = Math.max(2, Math.min(64, Math.ceil(sweep / (Math.PI / 16))));
    for (let i = 1; i <= n; i++) {
      const t = ccw ? a0 + (sweep * i) / n : a0 - (sweep * i) / n;
      go(arcPointAt(center, r, t));
    }
  };
  const bulge = (dx: number, dy: number, bv: number) => {
    const to = { x: cur.x + dx, y: cur.y + dy };
    if (bv === 0) return go(to);
    const geo = bulgeToArc(cur, to, bv / 127);
    if (!geo) return go(to);
    arc(geo.center, geo.radius, geo.startAngle, geo.endAngle, geo.ccw);
    cur = to;
  };
  const s8 = (v: number) => (v > 127 ? v - 256 : v);

  const exec = (bytes: Uint8Array, depth: number): boolean => {
    let i = 0;
    const next = () => bytes[i++] ?? 0;
    while (i < bytes.length) {
      if (++ops > MAX_OPS) return false;
      const c = next();
      if (c === 0) return true;
      if (c >= 0x10) {
        const len = (c >> 4) * scale;
        const [dx, dy] = DIRS[c & 15]!;
        go({ x: cur.x + dx * len, y: cur.y + dy * len });
        continue;
      }
      switch (c) {
        case 1:
          pen = true;
          break;
        case 2:
          pen = false;
          line = null;
          break;
        case 3: {
          const n = next();
          if (n) scale /= n;
          break;
        }
        case 4:
          scale *= next() || 1;
          break;
        case 5:
          if (stack.length < MAX_STACK) stack.push(cur);
          break;
        case 6:
          moveTo(stack.pop() ?? cur);
          break;
        case 7: {
          const num = unicode ? (next() << 8) | next() : next();
          const sub = shapes.get(num);
          if (sub && depth < MAX_DEPTH && !exec(sub, depth + 1)) return false;
          break;
        }
        case 8: {
          const dx = s8(next()) * scale;
          const dy = s8(next()) * scale;
          go({ x: cur.x + dx, y: cur.y + dy });
          break;
        }
        case 9:
          for (let k = 0; k < 4096; k++) {
            const dx = s8(next());
            const dy = s8(next());
            if (dx === 0 && dy === 0) break;
            go({ x: cur.x + dx * scale, y: cur.y + dy * scale });
          }
          break;
        case 10: {
          const r = next() * scale;
          const sc = s8(next());
          const s = (Math.abs(sc) >> 4) & 7;
          const n = Math.abs(sc) & 7 || 8;
          const ccw = sc >= 0;
          const a0 = (s * Math.PI) / 4;
          const a1 = a0 + ((ccw ? 1 : -1) * n * Math.PI) / 4;
          const center = { x: cur.x - r * Math.cos(a0), y: cur.y - r * Math.sin(a0) };
          if (r > 0) arc(center, r, a0, a1, ccw);
          break;
        }
        case 11: {
          const so = next();
          const eo = next();
          const r = (next() * 256 + next()) * scale;
          const sc = s8(next());
          const s = (Math.abs(sc) >> 4) & 7;
          const n = Math.abs(sc) & 7 || 8;
          const ccw = sc >= 0;
          const dir = ccw ? 1 : -1;
          const a0 = (s * Math.PI) / 4 + (dir * so * Math.PI) / 4 / 256;
          // The end is an offset from the last octant boundary the arc crosses (none: the boundary itself).
          const lastBoundary = s + dir * n;
          const a1 = eo === 0 ? (lastBoundary * Math.PI) / 4 : ((lastBoundary - dir) * Math.PI) / 4 + (dir * eo * Math.PI) / 4 / 256;
          const center = { x: cur.x - r * Math.cos(a0), y: cur.y - r * Math.sin(a0) };
          if (r > 0) arc(center, r, a0, a1, ccw);
          break;
        }
        case 12: {
          const dx = s8(next()) * scale;
          const dy = s8(next()) * scale;
          bulge(dx, dy, s8(next()));
          break;
        }
        case 13:
          for (let k = 0; k < 4096; k++) {
            const dx = s8(next());
            const dy = s8(next());
            if (dx === 0 && dy === 0) break;
            bulge(dx * scale, dy * scale, s8(next()));
          }
          break;
        case 14:
          // Vertical-text only: skip the next command with its operands.
          i = skipCommand(bytes, i, unicode);
          break;
        default:
          break;
      }
    }
    return true;
  };
  exec(def, 0);
  return { strokes: strokes.filter((s) => s.length >= 2), advance: cur.x };
}

/** Index after the command starting at `i` (for code 14). */
function skipCommand(bytes: Uint8Array, i: number, unicode: boolean): number {
  const c = bytes[i] ?? 0;
  i++;
  if (c >= 0x10) return i;
  switch (c) {
    case 3:
    case 4:
      return i + 1;
    case 7:
      return i + (unicode ? 2 : 1);
    case 8:
      return i + 2;
    case 9:
      while (i + 1 < bytes.length && !(bytes[i] === 0 && bytes[i + 1] === 0)) i += 2;
      return i + 2;
    case 10:
      return i + 2;
    case 11:
      return i + 5;
    case 12:
      return i + 3;
    case 13:
      while (i + 1 < bytes.length && !(bytes[i] === 0 && bytes[i + 1] === 0)) i += 3;
      return i + 2;
    default:
      return i;
  }
}

/** A text's single-stroke lettering in `font`, capitals `height` tall, baseline from (0, 0). */
export function shxTextStrokes(font: ShxFont, text: string, height: number): { strokes: Point[][]; width: number; missing: string[] } {
  const k = height / font.above;
  const strokes: Point[][] = [];
  const missing: string[] = [];
  let x = 0;
  for (const ch of text) {
    const g = font.glyph(ch.codePointAt(0) ?? 0);
    if (!g) {
      if (ch.trim() !== "") missing.push(ch);
      x += font.above * 0.6 * k;
      continue;
    }
    for (const s of g.strokes) strokes.push(s.map((p) => ({ x: x + p.x * k, y: p.y * k })));
    x += g.advance * k;
  }
  return { strokes, width: x, missing };
}

/* --------------------------------- font registry -------------------------------- */

const fonts = new Map<string, ShxFont>();

/** Makes a loaded shape font available to `shx:<name>` styles; `name` is the file name without `.shx` (what a DXF STYLE names). */
export function registerShxFont(name: string, font: ShxFont): void {
  fonts.set(name.trim().toLowerCase().replace(/\.shx$/, ""), font);
}

export function unregisterShxFont(name: string): void {
  fonts.delete(name.trim().toLowerCase().replace(/\.shx$/, ""));
}

/** The registered font for a `TextStyle.font` value (`shx:<name>`) or a bare name. */
export function shxFontFor(fontOrName: string | undefined): ShxFont | undefined {
  if (!fontOrName) return undefined;
  const n = fontOrName.startsWith("shx:") ? fontOrName.slice(4) : fontOrName;
  return fonts.get(n.trim().toLowerCase().replace(/\.shx$/, ""));
}
