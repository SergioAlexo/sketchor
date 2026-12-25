import { parseCff } from "./cff";
import type { Point } from "./geometry";

/**
 * D-01: a dependency-free TrueType reader - just enough to turn a text into exact letter outlines for output that
 * cannot carry fonts (laser / CAM SVG, exploded text). Reads the sfnt table directory (a `.ttc` collection's first
 * font), `head`, `maxp`, `hhea`/`hmtx` advances, `cmap` formats 4 and 12, `loca`/`glyf` simple and composite
 * glyphs, `OS/2` cap height and the `name` table's family. OpenType fonts with PostScript outlines (`.otf`) come out
 * of the same interface, their glyphs read by `cff.ts`. Like every importer here it never throws and terminates on hostile input: offsets are bounds-checked,
 * composite nesting is depth-capped and point counts are capped.
 */

export interface TtfFont {
  family: string;
  unitsPerEm: number;
  /** Height of a capital letter in font units (OS/2 sCapHeight, else 70 % of the em) - what a CAD text height measures. */
  capHeight: number;
  numGlyphs: number;
  /** Code point -> glyph index (0 = missing). */
  glyphIndex(codePoint: number): number;
  /** Horizontal advance of a glyph, font units. */
  advance(glyph: number): number;
  /** The glyph's closed contours (font units, y up); see {@link TtfPoint} for the curves between them. */
  contours(glyph: number): TtfContour[];
  /** Glyph for a raw character code through the font's symbol / Macintosh map (fonts embedded in a PDF); 0 = missing. */
  glyphOfCode(code: number): number;
}

export interface TtfPoint {
  x: number;
  y: number;
  /** On the curve; an off-curve point is a quadratic Bézier control unless `cubic`. */
  on: boolean;
  /** One of the two consecutive controls of a cubic Bézier (CFF outlines). */
  cubic?: true;
}
export type TtfContour = TtfPoint[];

export type TtfResult = { font: TtfFont; error?: undefined } | { font?: undefined; error: string };

const MAX_POINTS = 65_535;
const MAX_DEPTH = 8;
/** Components one composite glyph may pull in, all levels together (depth alone still allows 256^8). */
const MAX_COMPONENTS = 4096;

class Reader {
  constructor(readonly b: Uint8Array) {}
  ok(off: number, n: number): boolean {
    return off >= 0 && n >= 0 && off + n <= this.b.length;
  }
  u8(o: number): number {
    return this.b[o] ?? 0;
  }
  i8(o: number): number {
    const v = this.u8(o);
    return v > 127 ? v - 256 : v;
  }
  u16(o: number): number {
    return ((this.b[o] ?? 0) << 8) | (this.b[o + 1] ?? 0);
  }
  i16(o: number): number {
    const v = this.u16(o);
    return v > 32767 ? v - 65536 : v;
  }
  u32(o: number): number {
    return this.u16(o) * 65536 + this.u16(o + 2);
  }
  tag(o: number): string {
    return String.fromCharCode(this.u8(o), this.u8(o + 1), this.u8(o + 2), this.u8(o + 3));
  }
  f2dot14(o: number): number {
    return this.i16(o) / 16384;
  }
}

/** Reads a TrueType font file. `embedded`: a subset from inside a document, which may lack its character map. */
export function parseTtf(bytes: Uint8Array, opts: { embedded?: boolean } = {}): TtfResult {
  try {
    return parse(new Reader(bytes), opts.embedded === true);
  } catch {
    return { error: "This font file could not be read." };
  }
}

function parse(r: Reader, embedded: boolean): TtfResult {
  if (!r.ok(0, 12)) return { error: "Not a font file (too short)." };
  let base = 0;
  if (r.tag(0) === "ttcf") {
    base = r.u32(12);
    if (!r.ok(base, 12)) return { error: "Damaged font collection." };
  }
  const flavour = r.u32(base);
  const otto = r.tag(base) === "OTTO";
  if (!otto && flavour !== 0x00010000 && r.tag(base) !== "true") return { error: "Not a TrueType or OpenType font file." };
  const numTables = r.u16(base + 4);
  const tables = new Map<string, { off: number; len: number }>();
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    if (!r.ok(rec, 16)) break;
    const off = r.u32(rec + 8);
    const len = r.u32(rec + 12);
    if (r.ok(off, len)) tables.set(r.tag(rec), { off, len });
  }
  const need = (t: string) => tables.get(t);
  const head = need("head");
  const maxp = need("maxp");
  const hhea = need("hhea");
  const hmtx = need("hmtx");
  const loca = need("loca");
  const glyf = need("glyf");
  const cmap = need("cmap");
  const cffTable = need("CFF ");
  if (otto && !cffTable) return { error: need("CFF2") ? "Variable OpenType fonts (CFF2 outlines) are not supported; use a static .otf or .ttf font." : "The font has no outlines (missing CFF table)." };
  if (!head || !maxp || !hhea || !hmtx || (!cmap && !embedded) || (!otto && (!loca || !glyf))) return { error: "The font has no TrueType outlines (missing glyf / loca / cmap tables)." };
  if (head.len < 54 || maxp.len < 6 || hhea.len < 36) return { error: "Damaged font header." };

  const unitsPerEm = r.u16(head.off + 18) || 1000;
  const longLoca = r.i16(head.off + 50) === 1;
  const numGlyphs = r.u16(maxp.off + 4);
  const numH = Math.min(r.u16(hhea.off + 34), numGlyphs);

  const cff = otto && cffTable ? parseCff(r.b.subarray(cffTable.off, cffTable.off + cffTable.len), unitsPerEm) : null;
  if (otto && !cff) return { error: "The font's CFF outlines could not be read." };

  const glyphOffset = (g: number): { off: number; len: number } | null => {
    if (!loca || !glyf || g < 0 || g >= numGlyphs) return null;
    const at = (i: number) => (longLoca ? r.u32(loca.off + i * 4) : r.u16(loca.off + i * 2) * 2);
    if (!r.ok(loca.off + (g + 1) * (longLoca ? 4 : 2), longLoca ? 4 : 2)) return null;
    const a = at(g);
    const b = at(g + 1);
    if (b <= a || !r.ok(glyf.off + a, b - a) || b - a > glyf.len) return null;
    return { off: glyf.off + a, len: b - a };
  };

  const advance = (g: number): number => {
    if (numH === 0) return 0;
    const i = Math.min(Math.max(0, g), numH - 1);
    const o = hmtx.off + i * 4;
    return r.ok(o, 2) ? r.u16(o) : 0;
  };

  const glyphIndex = cmap ? makeCmap(r, cmap.off, cmap.len, numGlyphs) : () => 0;

  const memo = new Map<number, TtfContour[]>();
  let components = 0;
  const contours = (g: number, depth = 0): TtfContour[] => {
    const hit = depth === 0 ? memo.get(g) : undefined;
    if (hit) return hit;
    if (depth === 0) components = 0;
    const out = cff ? (g >= 0 && g < numGlyphs ? cff.contours(g) : []) : depth > MAX_DEPTH || ++components > MAX_COMPONENTS ? [] : readGlyph(r, glyphOffset(g), (child) => contours(child, depth + 1));
    if (depth === 0) memo.set(g, out);
    return out;
  };

  const os2 = need("OS/2");
  let capHeight = 0;
  if (os2 && os2.len >= 90 && r.u16(os2.off) >= 2) capHeight = r.i16(os2.off + 88);
  if (!(capHeight > 0)) {
    // No OS/2 cap height: measure a capital H when the font has one.
    const h = glyphIndex(0x48);
    const ys = h ? contours(h).flat().map((p) => p.y) : [];
    capHeight = ys.length ? Math.max(...ys) : 0.7 * unitsPerEm;
  }

  return {
    font: {
      family: readFamily(r, need("name")) || "Font",
      unitsPerEm,
      capHeight,
      numGlyphs,
      glyphIndex,
      advance,
      contours: (g) => contours(g),
      glyphOfCode: cmap ? codeMap(r, cmap.off, cmap.len, numGlyphs) : () => 0,
    },
  };
}

/** Raw single-byte codes: the (3,0) symbol map (codes at 0xF000) first, then the Macintosh one (formats 0 and 6). */
function codeMap(r: Reader, off: number, len: number, numGlyphs: number): (code: number) => number {
  const n = Math.min(r.u16(off + 2), 256);
  const symbol = makeCmap(r, off, len, numGlyphs, (p, e) => p === 3 && e === 0);
  let mac = 0;
  for (let i = 0; i < n; i++) if (r.u16(off + 4 + i * 8) === 1) mac = off + r.u32(off + 8 + i * 8);
  const clamp = (g: number) => (g < numGlyphs ? g : 0);
  return (code) => {
    const s = symbol(0xf000 + code) || symbol(code);
    if (s || !mac || code < 0 || code > 255) return s;
    if (r.u16(mac) === 0) return clamp(r.u8(mac + 6 + code));
    const first = r.u16(mac + 6);
    return r.u16(mac) === 6 && code >= first && code < first + r.u16(mac + 8) ? clamp(r.u16(mac + 10 + (code - first) * 2)) : 0;
  };
}

function makeCmap(r: Reader, off: number, len: number, numGlyphs: number, wanted = (platform: number, enc: number) => platform === 0 || (platform === 3 && (enc === 1 || enc === 10))): (cp: number) => number {
  const n = r.u16(off + 2);
  let best: { off: number; format: number; rank: number } | null = null;
  for (let i = 0; i < n; i++) {
    const rec = off + 4 + i * 8;
    if (!r.ok(rec, 8) || rec + 8 > off + len) break;
    const platform = r.u16(rec);
    const enc = r.u16(rec + 2);
    const sub = off + r.u32(rec + 4);
    if (!r.ok(sub, 4)) continue;
    const format = r.u16(sub);
    if (format !== 4 && format !== 12) continue;
    // Full Unicode (format 12) beats BMP-only; Windows / Unicode platforms only.
    if (!wanted(platform, enc)) continue;
    const rank = format === 12 ? 2 : 1;
    if (!best || rank > best.rank) best = { off: sub, format, rank };
  }
  if (!best) return () => 0;
  const s = best.off;
  const clamp = (g: number) => (g > 0 && g < numGlyphs ? g : 0);
  if (best.format === 12) {
    const groups = Math.min(r.u32(s + 12), 1_000_000);
    return (cp) => {
      let lo = 0;
      let hi = groups - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const g = s + 16 + mid * 12;
        if (!r.ok(g, 12)) return 0;
        const start = r.u32(g);
        const end = r.u32(g + 4);
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return clamp(r.u32(g + 8) + (cp - start));
      }
      return 0;
    };
  }
  const segX2 = r.u16(s + 6);
  const seg = segX2 / 2;
  const ends = s + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const ranges = deltas + segX2;
  return (cp) => {
    if (cp > 0xffff) return 0;
    for (let i = 0; i < seg; i++) {
      if (!r.ok(ends + i * 2, 2)) return 0;
      if (cp > r.u16(ends + i * 2)) continue;
      const start = r.u16(starts + i * 2);
      if (cp < start) return 0;
      const delta = r.u16(deltas + i * 2);
      const ro = r.u16(ranges + i * 2);
      if (ro === 0) return clamp((cp + delta) & 0xffff);
      const at = ranges + i * 2 + ro + (cp - start) * 2;
      if (!r.ok(at, 2)) return 0;
      const g = r.u16(at);
      return g === 0 ? 0 : clamp((g + delta) & 0xffff);
    }
    return 0;
  };
}

function readGlyph(r: Reader, at: { off: number; len: number } | null, child: (g: number) => TtfContour[]): TtfContour[] {
  if (!at || at.len < 10) return [];
  const o = at.off;
  const nContours = r.i16(o);
  if (nContours >= 0) return readSimple(r, o + 10, nContours, at.off + at.len);
  // Composite: components placed by offset and an optional scale / 2x2 matrix.
  const out: TtfContour[] = [];
  let p = o + 10;
  for (let guard = 0; guard < 256; guard++) {
    if (!r.ok(p, 4)) break;
    const flags = r.u16(p);
    const g = r.u16(p + 2);
    p += 4;
    let dx = 0;
    let dy = 0;
    if (flags & 1) {
      dx = r.i16(p);
      dy = r.i16(p + 2);
      p += 4;
    } else {
      dx = r.i8(p);
      dy = r.i8(p + 1);
      p += 2;
    }
    if (!(flags & 2)) dx = dy = 0; // point-matched placement: not supported, placed at the origin
    let a = 1, b = 0, c = 0, d = 1;
    if (flags & 8) {
      a = d = r.f2dot14(p);
      p += 2;
    } else if (flags & 0x40) {
      a = r.f2dot14(p);
      d = r.f2dot14(p + 2);
      p += 4;
    } else if (flags & 0x80) {
      a = r.f2dot14(p);
      b = r.f2dot14(p + 2);
      c = r.f2dot14(p + 4);
      d = r.f2dot14(p + 6);
      p += 8;
    }
    for (const contour of child(g)) out.push(contour.map((q) => ({ x: a * q.x + c * q.y + dx, y: b * q.x + d * q.y + dy, on: q.on })));
    if (!(flags & 0x20)) break;
  }
  return out;
}

function readSimple(r: Reader, p: number, nContours: number, end: number): TtfContour[] {
  if (nContours === 0) return [];
  const endPts: number[] = [];
  for (let i = 0; i < nContours; i++) endPts.push(r.u16(p + i * 2));
  const nPts = (endPts[nContours - 1] ?? -1) + 1;
  if (nPts <= 0 || nPts > MAX_POINTS) return [];
  for (let i = 1; i < endPts.length; i++) if (endPts[i]! < endPts[i - 1]!) return [];
  p += nContours * 2;
  p += 2 + r.u16(p); // instructions
  const flags: number[] = [];
  while (flags.length < nPts) {
    if (p >= end) return [];
    const f = r.u8(p++);
    flags.push(f);
    if (f & 8) {
      const rep = r.u8(p++);
      for (let k = 0; k < rep && flags.length < nPts; k++) flags.push(f);
    }
  }
  const xs: number[] = [];
  let v = 0;
  for (const f of flags) {
    if (f & 2) {
      const dv = r.u8(p++);
      v += f & 16 ? dv : -dv;
    } else if (!(f & 16)) {
      v += r.i16(p);
      p += 2;
    }
    xs.push(v);
  }
  const ys: number[] = [];
  v = 0;
  for (const f of flags) {
    if (f & 4) {
      const dv = r.u8(p++);
      v += f & 32 ? dv : -dv;
    } else if (!(f & 32)) {
      v += r.i16(p);
      p += 2;
    }
    ys.push(v);
  }
  if (p > end + 1) return [];
  const out: TtfContour[] = [];
  let start = 0;
  for (const e of endPts) {
    const c: TtfContour = [];
    for (let i = start; i <= e; i++) c.push({ x: xs[i]!, y: ys[i]!, on: (flags[i]! & 1) === 1 });
    if (c.length >= 2) out.push(c);
    start = e + 1;
  }
  return out;
}

function readFamily(r: Reader, name: { off: number; len: number } | undefined): string {
  if (!name || name.len < 6) return "";
  const count = r.u16(name.off + 2);
  const strings = name.off + r.u16(name.off + 4);
  let mac = "";
  for (let i = 0; i < count; i++) {
    const rec = name.off + 6 + i * 12;
    if (!r.ok(rec, 12)) break;
    const platform = r.u16(rec);
    const id = r.u16(rec + 6);
    if (id !== 1) continue;
    const len = r.u16(rec + 8);
    const at = strings + r.u16(rec + 10);
    if (!r.ok(at, len)) continue;
    if (platform === 3 || platform === 0) {
      let s = "";
      for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(r.u16(at + k));
      if (s.trim()) return s.trim();
    } else if (platform === 1 && !mac) {
      for (let k = 0; k < len; k++) mac += String.fromCharCode(r.u8(at + k));
    }
  }
  return mac.trim();
}

/* ------------------------------ outlines of a text ------------------------------ */

/** A contour as a closed polyline: off-curve points are quadratic Bézier controls (two in a row imply an on-curve midpoint), `cubic` ones come in pairs. */
export function flattenContour(c: TtfContour, tol: number): Point[] {
  const n = c.length;
  if (n < 2) return [];
  const mid = (a: TtfPoint, b: TtfPoint): TtfPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  // Start on an on-curve point (or the midpoint of the first two when every point is a control).
  const first = c.findIndex((p) => p.on);
  const pts = first >= 0 ? [...c.slice(first), ...c.slice(0, first)] : [mid(c[0]!, c[1]!), ...c.slice(1), c[0]!];
  const out: Point[] = [{ x: pts[0]!.x, y: pts[0]!.y }];
  let cur = pts[0]!;
  for (let i = 1; i <= pts.length; i++) {
    const p = pts[i % pts.length]!;
    if (p.on) {
      out.push({ x: p.x, y: p.y });
      cur = p;
      continue;
    }
    const next = pts[(i + 1) % pts.length]!;
    if (p.cubic) {
      const to = pts[(i + 2) % pts.length]!;
      // Chord error of a cubic over a step h is at most h²/8 · max|B''|, and |B''| <= 6 · the larger control second difference.
      const dev = Math.max(Math.hypot(cur.x - 2 * p.x + next.x, cur.y - 2 * p.y + next.y), Math.hypot(p.x - 2 * next.x + to.x, p.y - 2 * next.y + to.y));
      const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt((0.75 * dev) / tol))));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps;
        const u = 1 - t;
        const [a, b, c2, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
        out.push({ x: a * cur.x + b * p.x + c2 * next.x + d * to.x, y: a * cur.y + b * p.y + c2 * next.y + d * to.y });
      }
      cur = to;
      i += 2;
      continue;
    }
    const to = next.on ? next : mid(p, next);
    // Subdivide so the chord error (at most |control deviation from the chord midpoint| / (2 steps²)) stays under tol.
    const dev = Math.hypot(p.x - (cur.x + to.x) / 2, p.y - (cur.y + to.y) / 2);
    const steps = Math.min(64, Math.max(1, Math.ceil(Math.sqrt(dev / (2 * tol)))));
    for (let k = 1; k <= steps; k++) {
      const t = k / steps;
      const u = 1 - t;
      out.push({ x: u * u * cur.x + 2 * u * t * p.x + t * t * to.x, y: u * u * cur.y + 2 * u * t * p.y + t * t * to.y });
    }
    cur = to;
    if (next.on) i++;
  }
  // Closed ring without the repeated first point.
  while (out.length > 1 && Math.hypot(out[out.length - 1]!.x - out[0]!.x, out[out.length - 1]!.y - out[0]!.y) < 1e-9) out.pop();
  return out;
}

export interface TextOutlines {
  /** Closed rings, local coordinates: baseline from (0, 0) along +x, capital height = `height`. */
  rings: Point[][];
  /** Total advance (width) of the text. */
  width: number;
  /** Characters the font has no glyph for (drawn as its .notdef glyph, usually a box). */
  missing: string[];
}

/** The letters of `text` in `font` as closed outlines, a capital letter `height` tall; `tol` is the flattening tolerance (same units). */
export function ttfTextOutlines(font: TtfFont, text: string, height: number, tol = height / 200): TextOutlines {
  const k = height / (font.capHeight > 0 ? font.capHeight : 0.7 * font.unitsPerEm);
  const rings: Point[][] = [];
  const missing: string[] = [];
  let x = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    let g = font.glyphIndex(cp);
    if (g === 0 && ch.trim() !== "") missing.push(ch);
    if (g === 0 && ch.trim() === "") g = font.glyphIndex(0x20);
    for (const c of font.contours(g)) {
      const ring = flattenContour(c, tol / k);
      if (ring.length >= 3) rings.push(ring.map((p) => ({ x: x + p.x * k, y: p.y * k })));
    }
    x += font.advance(g) * k;
  }
  return { rings, width: x, missing };
}

/* --------------------------------- font registry -------------------------------- */

const fonts = new Map<string, TtfFont>();

/** Makes a loaded font available to `ttf:<family>` text styles (case-insensitive family). */
export function registerTtfFont(font: TtfFont, family = font.family): void {
  fonts.set(family.trim().toLowerCase(), font);
}

export function unregisterTtfFont(family: string): void {
  fonts.delete(family.trim().toLowerCase());
}

/** The registered font for a `TextStyle.font` value (`ttf:<family>`) or a bare family, else undefined. */
export function ttfFontFor(fontOrFamily: string | undefined): TtfFont | undefined {
  if (!fontOrFamily) return undefined;
  const family = fontOrFamily.startsWith("ttf:") ? fontOrFamily.slice(4) : fontOrFamily;
  return fonts.get(family.trim().toLowerCase());
}

export function registeredTtfFamilies(): string[] {
  return [...fonts.values()].map((f) => f.family);
}
