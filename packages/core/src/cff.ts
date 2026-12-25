import type { TtfContour, TtfPoint } from "./ttf";

/**
 * D-01: the outlines of an OpenType font with PostScript curves (`.otf`, the `CFF ` table). A Compact Font Format
 * reader for exactly that: the INDEX / DICT structure, name-keyed and CID-keyed fonts (FDArray / FDSelect, each with
 * its own subroutines), glyph names, the built-in encoding and widths for fonts embedded bare in PDF and PostScript
 * files, and a Type 2 charstring interpreter (hints and hint masks skipped, the four flex operators,
 * accented letters built by `endchar`). Curves come out as cubic control points, `ttf.ts` flattens them.
 *
 * Font files come from the user: every read is bounds-checked, and an operation budget, a subroutine depth, an operand
 * stack and a point cap make a hostile charstring stop with whatever it drew so far. Nothing here throws.
 */

const MAX_OPS = 200_000;
const MAX_SUBR_DEPTH = 16;
const MAX_STACK = 513;
const MAX_CFF_POINTS = 65_535;

interface Index {
  count: number;
  /** Byte range of an item, or null when it does not exist or lies outside the table. */
  at(i: number): [start: number, end: number] | null;
  /** Offset just past the INDEX. */
  end: number;
}

const EMPTY: Index = { count: 0, at: () => null, end: 0 };

function readIndex(b: Uint8Array, o: number): Index | null {
  if (o < 0 || o + 2 > b.length) return null;
  const count = (b[o]! << 8) | b[o + 1]!;
  if (count === 0) return { ...EMPTY, end: o + 2 };
  const size = b[o + 2] ?? 0;
  if (size < 1 || size > 4) return null;
  const offs = o + 3;
  const data = offs + (count + 1) * size - 1; // offsets count from 1
  if (data + 1 > b.length) return null;
  const off = (i: number): number => {
    let v = 0;
    for (let k = 0; k < size; k++) v = v * 256 + b[offs + i * size + k]!;
    return v;
  };
  const end = data + off(count);
  if (end > b.length) return null;
  return {
    count,
    end,
    at: (i) => {
      if (!(i >= 0 && i < count)) return null;
      const s = data + off(i);
      const e = data + off(i + 1);
      return s > data && e >= s && e <= b.length ? [s, e] : null;
    },
  };
}

/** A DICT as operator -> operands (two-byte operators are 1200 + second byte). */
function readDict(b: Uint8Array, start: number, end: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  let args: number[] = [];
  let p = start;
  while (p < end) {
    const c = b[p++]!;
    if (c <= 21) {
      const op = c === 12 ? 1200 + (b[p++] ?? 0) : c;
      if (!out.has(op)) out.set(op, args);
      args = [];
    } else if (c === 28) {
      args.push((((b[p] ?? 0) << 24) | ((b[p + 1] ?? 0) << 16)) >> 16);
      p += 2;
    } else if (c === 29) {
      args.push(((b[p] ?? 0) << 24) | ((b[p + 1] ?? 0) << 16) | ((b[p + 2] ?? 0) << 8) | (b[p + 3] ?? 0));
      p += 4;
    } else if (c === 30) {
      let s = "";
      for (let done = false; !done && p < end; ) {
        const v = b[p++]!;
        for (const n of [v >> 4, v & 15]) {
          if (n === 15) {
            done = true;
            break;
          }
          s += n < 10 ? String(n) : n === 10 ? "." : n === 11 ? "E" : n === 12 ? "E-" : n === 14 ? "-" : "";
        }
      }
      const v = Number(s);
      args.push(Number.isFinite(v) ? v : 0);
    } else if (c >= 32 && c <= 246) args.push(c - 139);
    else if (c >= 247 && c <= 250) args.push((c - 247) * 256 + (b[p++] ?? 0) + 108);
    else if (c >= 251 && c <= 254) args.push(-(c - 251) * 256 - (b[p++] ?? 0) - 108);
    if (args.length > MAX_STACK) args = [];
  }
  return out;
}

const AZ = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
/** CFF's predefined strings 0..228: the glyph names of ordinary fonts (the Expert ones that follow are left unnamed). */
const STANDARD_STRINGS = [
  ".notdef", ..."space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at".split(" "),
  ...AZ, ..."bracketleft backslash bracketright asciicircum underscore quoteleft".split(" "), ...AZ.map((c) => c.toLowerCase()),
  ...("braceleft bar braceright asciitilde exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown " +
    "grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright " +
    "Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron " +
    "aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron").split(" "),
];
const PREDEFINED_STRINGS = 391;

/** The glyph name Adobe StandardEncoding gives a code, "" for none. */
export function standardEncodingName(code: number): string {
  const sid = standardSid(code);
  return sid ? STANDARD_STRINGS[sid]! : "";
}

/** Adobe StandardEncoding code -> string id; the accent letters of `endchar` are named through it. */
function standardSid(code: number): number {
  const runs: [from: number, to: number, sid: number][] = [
    [32, 126, 1], [161, 175, 96], [177, 180, 111], [182, 189, 115], [191, 191, 123], [193, 200, 124], [202, 203, 132],
    [205, 208, 134], [225, 225, 138], [227, 227, 139], [232, 235, 140], [241, 241, 144], [245, 245, 145], [248, 251, 146],
  ];
  for (const [a, z, sid] of runs) if (code >= a && code <= z) return sid + code - a;
  return 0;
}

type Matrix = number[];
const mul = (a: Matrix, b: Matrix): Matrix => [
  a[0]! * b[0]! + a[1]! * b[2]!, a[0]! * b[1]! + a[1]! * b[3]!,
  a[2]! * b[0]! + a[3]! * b[2]!, a[2]! * b[1]! + a[3]! * b[3]!,
  a[4]! * b[0]! + a[5]! * b[2]! + b[4]!, a[4]! * b[1]! + a[5]! * b[3]! + b[5]!,
];

interface FontDict {
  subrs: Index;
  /** Width of a glyph that states none, and what a stated one is relative to. */
  defaultWidth: number;
  nominalWidth: number;
  /** Charstring units -> font units, when that is not the identity. */
  matrix: Matrix | null;
}

export interface CffFont {
  /** The PostScript name in the Name INDEX. */
  name: string;
  numGlyphs: number;
  contours(glyph: number): TtfContour[];
  /** Advance width, same units as the contours. */
  advance(glyph: number): number;
  /** CID-keyed: glyphs are found by {@link glyphOfCid}, there are no names. */
  cidKeyed: boolean;
  /** 0 = missing. */
  glyphOfCid(cid: number): number;
  glyphOfName(name: string): number;
  /** The font's own encoding (single-byte code -> glyph). */
  glyphOfCode(code: number): number;
  nameOf(glyph: number): string;
}

/** Reads a `CFF ` table; null when it is damaged beyond use. */
export function parseCff(b: Uint8Array, unitsPerEm: number): CffFont | null {
  if (b.length < 4 || b[0] !== 1) return null;
  const names = readIndex(b, b[2]!);
  const tops = names && readIndex(b, names.end);
  const strings = tops && readIndex(b, tops.end);
  const gsubrs = strings && readIndex(b, strings.end);
  const topAt = tops?.at(0);
  if (!gsubrs || !topAt) return null;
  const top = readDict(b, topAt[0], topAt[1]);
  if ((top.get(1206)?.[0] ?? 2) !== 2) return null; // Type 1 charstrings inside CFF: never seen in OpenType
  const chars = readIndex(b, top.get(17)?.[0] ?? -1);
  if (!chars || chars.count === 0) return null;

  const matrixOf = (d: Map<number, number[]>): Matrix | null => {
    const m = d.get(1207);
    return m && m.length === 6 && m.every(Number.isFinite) ? m : null;
  };
  const fontDict = (d: Map<number, number[]>, fd: Matrix | null): FontDict => {
    const [size, off] = d.get(18) ?? [];
    let subrs: Index = EMPTY;
    let defaultWidth = 0;
    let nominalWidth = 0;
    if (size !== undefined && off !== undefined && size > 0 && off > 0 && off + size <= b.length) {
      const priv = readDict(b, off, off + size);
      defaultWidth = priv.get(20)?.[0] ?? 0;
      nominalWidth = priv.get(21)?.[0] ?? 0;
      const rel = priv.get(19)?.[0];
      if (rel) subrs = readIndex(b, off + rel) ?? EMPTY;
    }
    const topM = matrixOf(top);
    const m = fd && topM ? mul(fd, topM) : (fd ?? topM);
    const k = m?.map((v) => v * unitsPerEm);
    // Anything but a matrix that undoes unitsPerEm is rare; an absurd one is a damaged file and is ignored.
    const det = k ? Math.abs(k[0]! * k[3]! - k[1]! * k[2]!) : 1;
    const identity = !k || (Math.abs(k[0]! - 1) < 1e-3 && Math.abs(k[3]! - 1) < 1e-3 && Math.abs(k[1]!) < 1e-3 && Math.abs(k[2]!) < 1e-3 && k[4] === 0 && k[5] === 0);
    return { subrs, defaultWidth, nominalWidth, matrix: identity || !(det > 1e-4 && det < 1e4) ? null : k! };
  };

  let dicts: FontDict[];
  let fdOf: (g: number) => number = () => 0;
  if (top.has(1230)) {
    const arr = readIndex(b, top.get(1236)?.[0] ?? -1);
    if (!arr) return null;
    dicts = [];
    for (let i = 0; i < Math.min(arr.count, 256); i++) {
      const r = arr.at(i);
      const d = r ? readDict(b, r[0], r[1]) : new Map<number, number[]>();
      dicts.push(fontDict(d, matrixOf(d)));
    }
    fdOf = readFdSelect(b, top.get(1237)?.[0] ?? -1, chars.count);
  } else dicts = [fontDict(top, null)];

  let sids: Map<number, number> | null = null;
  const glyphOfStandardCode = (code: number): number => {
    sids ??= readCharset(b, top.get(15)?.[0] ?? 0, chars.count);
    return sids.get(standardSid(code)) ?? 0;
  };

  const cidKeyed = top.has(1230);
  let byName: Map<string, number> | null = null;
  let codes: Map<number, number> | null = null;
  const charset = () => (sids ??= readCharset(b, top.get(15)?.[0] ?? 0, chars.count));
  const stringOf = (sid: number): string => {
    if (sid < PREDEFINED_STRINGS) return STANDARD_STRINGS[sid] ?? "";
    const r = strings!.at(sid - PREDEFINED_STRINGS);
    return r ? String.fromCharCode(...b.subarray(r[0], Math.min(r[1], r[0] + 200))) : "";
  };
  let glyphNames: string[] | null = null;
  const nameOf = (g: number): string => {
    if (cidKeyed) return "";
    if (!glyphNames) {
      glyphNames = [".notdef"];
      for (const [sid, k] of charset()) glyphNames[k] = stringOf(sid);
    }
    return glyphNames[g] ?? "";
  };

  const nameAt = names.at(0);
  return {
    name: nameAt ? String.fromCharCode(...b.subarray(nameAt[0], Math.min(nameAt[1], nameAt[0] + 200))) : "",
    cidKeyed,
    glyphOfCid: (cid) => (cidKeyed ? (charset().get(cid) ?? 0) : cid < chars.count ? cid : 0),
    nameOf,
    glyphOfName: (name) => {
      if (!byName) {
        byName = new Map();
        for (let g = chars.count - 1; g > 0; g--) if (nameOf(g)) byName.set(nameOf(g), g);
      }
      return byName.get(name) ?? 0;
    },
    glyphOfCode: (code) => {
      codes ??= readEncoding(b, top.get(16)?.[0] ?? 0, chars.count, (sid) => charset().get(sid) ?? 0);
      return codes.get(code) ?? 0;
    },
    advance: (g) => {
      const fd = dicts[fdOf(g)];
      if (!fd) return 0;
      const run = new Charstring(b, gsubrs, fd.subrs, chars, glyphOfStandardCode);
      run.glyph(g);
      return (run.width === null ? fd.defaultWidth : fd.nominalWidth + run.width) * (fd.matrix?.[0] ?? 1);
    },
    numGlyphs: chars.count,
    contours(g) {
      const fd = dicts[fdOf(g)];
      if (!fd) return [];
      const run = new Charstring(b, gsubrs, fd.subrs, chars, glyphOfStandardCode);
      run.glyph(g);
      const m = fd.matrix;
      if (!m) return run.out;
      return run.out.map((c) => c.map((p) => ({ ...p, x: m[0]! * p.x + m[2]! * p.y + m[4]!, y: m[1]! * p.x + m[3]! * p.y + m[5]! })));
    },
  };
}

function readFdSelect(b: Uint8Array, o: number, numGlyphs: number): (g: number) => number {
  if (o <= 0 || o >= b.length) return () => 0;
  const u16 = (p: number) => ((b[p] ?? 0) << 8) | (b[p + 1] ?? 0);
  if (b[o] === 0) return (g) => (g >= 0 && g < numGlyphs ? (b[o + 1 + g] ?? 0) : 0);
  if (b[o] !== 3) return () => 0;
  const n = u16(o + 1);
  return (g) => {
    let lo = 0;
    let hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const p = o + 3 + mid * 3;
      if (g < u16(p)) hi = mid - 1;
      else if (g >= u16(p + 3)) lo = mid + 1;
      else return b[p + 2] ?? 0;
    }
    return 0;
  };
}

/** Code -> glyph of the Encoding at `o` (0 = StandardEncoding; the Expert one is not known here). */
function readEncoding(b: Uint8Array, o: number, numGlyphs: number, glyphOfSid: (sid: number) => number): Map<number, number> {
  const out = new Map<number, number>();
  if (o < 2 || o >= b.length) {
    if (o === 0) for (let c = 0; c < 256; c++) if (glyphOfSid(standardSid(c))) out.set(c, glyphOfSid(standardSid(c)));
    return out;
  }
  const format = b[o]!;
  const n = b[o + 1] ?? 0;
  let p = o + 2;
  let g = 1;
  for (let i = 0; i < n; i++) {
    const code = b[p++] ?? 0;
    const left = (format & 127) === 1 ? (b[p++] ?? 0) : 0;
    for (let k = 0; k <= left && g < numGlyphs; k++, g++) out.set(code + k, g);
  }
  if (format & 128) for (let k = b[p++] ?? 0; k > 0; k--, p += 3) out.set(b[p] ?? 0, glyphOfSid(((b[p + 1] ?? 0) << 8) | (b[p + 2] ?? 0)));
  return out;
}

/** String id -> glyph. */
function readCharset(b: Uint8Array, o: number, numGlyphs: number): Map<number, number> {
  const out = new Map<number, number>();
  if (o === 0) {
    for (let g = 1; g < Math.min(numGlyphs, 229); g++) out.set(g, g); // ISOAdobe
    return out;
  }
  if (o < 3 || o >= b.length) return out; // the Expert sets have no accented letters
  const format = b[o]!;
  let p = o + 1;
  for (let g = 1; g < numGlyphs && p + 1 < b.length; ) {
    const sid = (b[p]! << 8) | b[p + 1]!;
    p += 2;
    let left = 0;
    if (format === 1) left = b[p++] ?? 0;
    else if (format === 2) {
      left = ((b[p] ?? 0) << 8) | (b[p + 1] ?? 0);
      p += 2;
    } else if (format !== 0) break;
    for (let k = 0; k <= left && g < numGlyphs; k++, g++) if (!out.has(sid + k)) out.set(sid + k, g);
  }
  return out;
}

const bias = (n: number): number => (n < 1240 ? 107 : n < 33_900 ? 1131 : 32_768);

/** One glyph's charstring run. */
class Charstring {
  readonly out: TtfContour[] = [];
  private cur: TtfPoint[] = [];
  private x = 0;
  private y = 0;
  private st: number[] = [];
  private hints = 0;
  private ops = 0;
  private points = 0;
  private done = false;
  private widthSeen = false;
  /** The width stated in the charstring (relative to nominalWidthX), or null. */
  width: number | null = null;
  private nested = false;
  private transient: number[] = [];

  constructor(
    private b: Uint8Array,
    private gsubrs: Index,
    private subrs: Index,
    private chars: Index,
    private standard: (code: number) => number,
  ) {}

  glyph(g: number, accent = false): void {
    const r = this.chars.at(g);
    if (r) this.run(r[0], r[1], 0, accent);
    this.close();
  }

  private close(): void {
    const c = this.cur;
    this.cur = [];
    // The ring closes itself: drop an explicit return to the start.
    if (c.length > 1) {
      const a = c[0]!;
      const z = c[c.length - 1]!;
      if (z.on && z.x === a.x && z.y === a.y) c.pop();
    }
    if (c.length >= 2 && c.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) this.out.push(c);
  }

  private push(x: number, y: number, on: boolean): void {
    if (++this.points > MAX_CFF_POINTS) {
      this.done = true;
      return;
    }
    this.cur.push(on ? { x, y, on } : { x, y, on, cubic: true });
  }
  private move(dx: number, dy: number): void {
    this.close();
    this.x += dx;
    this.y += dy;
    this.push(this.x, this.y, true);
  }
  private line(dx: number, dy: number): void {
    if (this.cur.length === 0) this.push(this.x, this.y, true);
    this.x += dx;
    this.y += dy;
    this.push(this.x, this.y, true);
  }
  private curve(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void {
    if (this.cur.length === 0) this.push(this.x, this.y, true);
    const x1 = this.x + ax;
    const y1 = this.y + ay;
    const x2 = x1 + bx;
    const y2 = y1 + by;
    this.x = x2 + cx;
    this.y = y2 + cy;
    this.push(x1, y1, false);
    this.push(x2, y2, false);
    this.push(this.x, this.y, true);
  }

  /** The glyph width may precede the first operator's own arguments. */
  private args(expected: number | "even"): number[] {
    let s = this.st;
    if (!this.widthSeen) {
      this.widthSeen = true;
      if (expected === "even" ? s.length % 2 === 1 : s.length > expected) {
        if (!this.nested) this.width = s[0]!;
        s = s.slice(1);
      }
    }
    this.st = [];
    return s;
  }

  private stems(): void {
    this.hints += this.args("even").length >> 1;
  }

  private run(p: number, end: number, depth: number, accent: boolean): void {
    const b = this.b;
    while (p < end && !this.done) {
      if (++this.ops > MAX_OPS) {
        this.done = true;
        return;
      }
      const c = b[p++]!;
      if (c >= 32 || c === 28) {
        let v: number;
        if (c === 28) {
          v = (((b[p] ?? 0) << 24) | ((b[p + 1] ?? 0) << 16)) >> 16;
          p += 2;
        } else if (c <= 246) v = c - 139;
        else if (c <= 250) v = (c - 247) * 256 + (b[p++] ?? 0) + 108;
        else if (c <= 254) v = -(c - 251) * 256 - (b[p++] ?? 0) - 108;
        else {
          v = (((b[p] ?? 0) << 24) | ((b[p + 1] ?? 0) << 16) | ((b[p + 2] ?? 0) << 8) | (b[p + 3] ?? 0)) / 65536;
          p += 4;
        }
        if (this.st.length >= MAX_STACK) {
          this.done = true;
          return;
        }
        this.st.push(v);
        continue;
      }
      switch (c) {
        case 1: case 3: case 18: case 23:
          this.stems();
          break;
        case 19: case 20:
          this.stems(); // stems left on the stack are an implied vstemhm
          p += (this.hints + 7) >> 3;
          break;
        case 21: {
          const [dx = 0, dy = 0] = this.args(2);
          this.move(dx, dy);
          break;
        }
        case 22:
          this.move(this.args(1)[0] ?? 0, 0);
          break;
        case 4:
          this.move(0, this.args(1)[0] ?? 0);
          break;
        case 10: case 29: {
          const idx = c === 10 ? this.subrs : this.gsubrs;
          const r = idx.at((this.st.pop() ?? NaN) + bias(idx.count));
          if (r && depth < MAX_SUBR_DEPTH) this.run(r[0], r[1], depth + 1, accent);
          else this.done = true;
          break;
        }
        case 11:
          return;
        case 14: {
          const s = this.args(this.st.length >= 4 ? 4 : 0);
          this.close();
          if (s.length >= 4 && !accent) this.accented(s[0]!, s[1]!, s[2]!, s[3]!);
          this.done = true;
          return;
        }
        case 12:
          this.escape(b[p++] ?? 255);
          break;
        default:
          this.path(c);
      }
    }
  }

  /** `endchar` with four operands: a base letter plus an accent moved by (adx, ady), both by StandardEncoding code. */
  private accented(adx: number, ady: number, base: number, acc: number): void {
    for (const [code, dx, dy] of [[base, 0, 0], [acc, adx, ady]] as const) {
      const g = this.standard(code);
      if (g === 0) continue;
      this.x = dx;
      this.y = dy;
      this.st = [];
      this.hints = 0;
      this.widthSeen = false;
      this.nested = true;
      this.done = false;
      this.glyph(g, true);
      if (this.ops > MAX_OPS || this.points > MAX_CFF_POINTS) return;
    }
  }

  private path(op: number): void {
    const s = this.st;
    this.st = [];
    const n = s.length;
    const at = (i: number) => s[i] ?? 0;
    switch (op) {
      case 5:
        for (let i = 0; i + 1 < n; i += 2) this.line(at(i), at(i + 1));
        return;
      case 6: case 7:
        for (let i = 0; i < n; i++) (op === 6) === (i % 2 === 0) ? this.line(at(i), 0) : this.line(0, at(i));
        return;
      case 8: case 24: {
        let i = 0;
        for (; i + 5 < n; i += 6) this.curve(at(i), at(i + 1), at(i + 2), at(i + 3), at(i + 4), at(i + 5));
        if (op === 24 && i + 1 < n) this.line(at(i), at(i + 1));
        return;
      }
      case 25: {
        let i = 0;
        for (; i + 7 < n; i += 2) this.line(at(i), at(i + 1));
        if (i + 5 < n) this.curve(at(i), at(i + 1), at(i + 2), at(i + 3), at(i + 4), at(i + 5));
        return;
      }
      case 26: {
        let i = n % 4 ? 1 : 0;
        let dx = i ? at(0) : 0;
        for (; i + 3 < n; i += 4) {
          this.curve(dx, at(i), at(i + 1), at(i + 2), 0, at(i + 3));
          dx = 0;
        }
        return;
      }
      case 27: {
        let i = n % 4 ? 1 : 0;
        let dy = i ? at(0) : 0;
        for (; i + 3 < n; i += 4) {
          this.curve(at(i), dy, at(i + 1), at(i + 2), at(i + 3), 0);
          dy = 0;
        }
        return;
      }
      case 30: case 31: {
        let horizontal = op === 31;
        for (let i = 0; i + 3 < n; i += 4) {
          const last = n - i === 5 ? at(i + 4) : 0;
          if (horizontal) this.curve(at(i), 0, at(i + 1), at(i + 2), last, at(i + 3));
          else this.curve(0, at(i), at(i + 1), at(i + 2), at(i + 3), last);
          horizontal = !horizontal;
        }
        return;
      }
    }
  }

  private escape(op: number): void {
    const s = this.st;
    const at = (i: number) => s[i] ?? 0;
    const pop = () => s.pop() ?? 0;
    switch (op) {
      case 34:
        this.st = [];
        this.curve(at(0), 0, at(1), at(2), at(3), 0);
        this.curve(at(4), 0, at(5), -at(2), at(6), 0);
        return;
      case 35:
        this.st = [];
        this.curve(at(0), at(1), at(2), at(3), at(4), at(5));
        this.curve(at(6), at(7), at(8), at(9), at(10), at(11));
        return;
      case 36:
        this.st = [];
        this.curve(at(0), at(1), at(2), at(3), at(4), 0);
        this.curve(at(5), 0, at(6), at(7), at(8), -(at(1) + at(3) + at(7)));
        return;
      case 37: {
        this.st = [];
        const dx = at(0) + at(2) + at(4) + at(6) + at(8);
        const dy = at(1) + at(3) + at(5) + at(7) + at(9);
        this.curve(at(0), at(1), at(2), at(3), at(4), at(5));
        if (Math.abs(dx) > Math.abs(dy)) this.curve(at(6), at(7), at(8), at(9), at(10), -dy);
        else this.curve(at(6), at(7), at(8), at(9), -dx, at(10));
        return;
      }
    }
    const two = (f: (a: number, b: number) => number) => {
      const y = pop();
      const x = pop();
      s.push(f(x, y));
    };
    switch (op) {
      case 3: return two((a, c) => (a && c ? 1 : 0));
      case 4: return two((a, c) => (a || c ? 1 : 0));
      case 5: s.push(pop() ? 0 : 1); return;
      case 9: s.push(Math.abs(pop())); return;
      case 10: return two((a, c) => a + c);
      case 11: return two((a, c) => a - c);
      case 12: return two((a, c) => (c ? a / c : 0));
      case 14: s.push(-pop()); return;
      case 15: return two((a, c) => (a === c ? 1 : 0));
      case 18: pop(); return;
      case 20: {
        const i = pop();
        const v = pop();
        if (Number.isInteger(i) && i >= 0 && i < 32) this.transient[i] = v;
        return;
      }
      case 21: s.push(this.transient[pop()] ?? 0); return;
      case 22: {
        const v2 = pop();
        const v1 = pop();
        const s2 = pop();
        const s1 = pop();
        s.push(v1 <= v2 ? s1 : s2);
        return;
      }
      case 23: s.push(0.5); return; // random
      case 24: return two((a, c) => a * c);
      case 26: s.push(Math.sqrt(Math.max(0, pop()))); return;
      case 27: {
        const v = pop();
        s.push(v, v);
        return;
      }
      case 28: {
        const v = pop();
        const u = pop();
        s.push(v, u);
        return;
      }
      case 29: {
        const i = Math.max(0, Math.trunc(pop()));
        s.push(s[s.length - 1 - i] ?? 0);
        return;
      }
      case 30: {
        const j = Math.trunc(pop());
        const n = Math.trunc(pop());
        if (n > 0 && n <= s.length && Number.isFinite(j)) {
          const part = s.splice(s.length - n, n);
          const k = ((j % n) + n) % n;
          s.push(...part.slice(n - k), ...part.slice(0, n - k));
        }
        return;
      }
      default:
        this.st = [];
    }
  }
}
