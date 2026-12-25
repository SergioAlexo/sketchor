/**
 * F-01 — a restricted PostScript interpreter that turns EPS drawing code into
 * Sketchor entities. Not Ghostscript: it implements the stack/dictionary/
 * control core, the path and paint operators CAD and Illustrator exports use,
 * and Adobe's AGM shorthands (`mo li cv cp f ef @ cmyk sepcs …`) natively.
 * Illustrator's heavyweight AGM/CoolType prolog is *skipped*, not executed —
 * those procsets only define the shorthands (and a lot of device plumbing)
 * this file provides directly. Anything unknown is counted and ignored; the
 * run is bounded by an operation budget, so hostile input always terminates.
 *
 * Fonts embedded in the file (Type 1 behind `eexec`, Type 42, CFF through
 * `StartData`) are read, not executed, and their text becomes the letters'
 * outlines; text in a font the file only names stays a TEXT entity. Pictures
 * (`image`, `colorimage`, `imagemask`, Illustrator's `img`) go through
 * `image/place.ts`, a JPEG as it is.
 */
import { parseCff, standardEncodingName, type CffFont } from "../cff";
import type { Entity, HatchEntity, HatchLoop, TextEntity } from "../entities";
import { newEntityId } from "../entities";
import type { Point } from "../geometry";
import { isoLatin1Name } from "../glyphNames";
import { MAX_IMAGE_PIXELS } from "../image/codec";
import { decodeFilter, ascii85, type FilterParams } from "../image/filters";
import { jpegRaster, placeRaster, samplesToImage, unitBox, type Raster } from "../image/place";
import { nearestLinetype } from "../svgStyle";
import { parseTtf, type TtfContour } from "../ttf";
import { decryptEexec, parsePrivate, type1Font } from "../type1";
import { cmykToRgb, hsbToRgb, isBlackRgb, rgbToCss, type Rgb } from "./color";
import { Clipper, rectSubPath, type Clip } from "./clip";
import { loopsToFill, loopsToHatch, pathSignature, pureKind, subpathToEntities, subpathsToHatch, type PSeg, type SubPath } from "./paint";
import { averageColor, makeShading, shadingLimits, shadingPaint, type DictView, type Shading } from "./shading";
import { GlyphRun, glyphPaths, type GlyphSource } from "./glyphs";

/* --------------------------------- values --------------------------------- */

export class PsName {
  constructor(public s: string, public lit: boolean, public imm = false) {}
}
export class PsStr {
  constructor(public s: string) {}
}
export class PsArr {
  constructor(public a: V[], public exec = false) {}
}
export class PsDict {
  m = new Map<string, V>();
}
export class PsOp {
  constructor(public name: string, public fn: () => void) {}
}
export class PsFile {
  /** `text` = the string the data comes from; the file itself without one. */
  constructor(public filters: { name: string; params: FilterParams }[] = [], public text: PsStr | null = null) {}
}
/** An embedded font's glyphs, carried in its font dictionary under {@link GLYPHS}. */
class PsGlyphs {
  constructor(public font: FontProgram) {}
}
interface FontProgram {
  /** Outline and advance by glyph name, in glyph units; a CID font is asked for "#" + the CID. */
  outline(name: string): { contours: TtfContour[]; advance: number } | null;
  /** The font's own encoding, when the dictionary has none. */
  nameOf?(code: number): string;
  /** Glyph units -> the space `FontMatrix` starts from. */
  unit: number;
  /** Used without a `FontMatrix`. */
  scale: number;
  /** Two-byte codes that are CIDs. */
  cid?: boolean;
}
const GLYPHS = "__glyphs";
class PsMark {}
const MARK = new PsMark();
class PsSave {
  constructor(public gs: Gs, public depth: number, public path: PathMark) {}
}
/** The current path at a gsave. Paths only grow or are replaced, so lengths are enough to get it back. */
interface PathMark {
  path: SubPath[];
  subs: number;
  segs: number;
  closed: boolean;
  pt: { x: number; y: number } | null;
}
export type V = number | boolean | null | PsName | PsStr | PsArr | PsDict | PsOp | PsFile | PsGlyphs | PsMark | PsSave;

class PsError extends Error {}
class ExitSignal {}
class StopSignal {}
class BudgetExceeded {}
class Halt {}

const EOF = Symbol("eof");
const CLOSE = Symbol("close");

/* -------------------------------- matrices -------------------------------- */

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
/** `a` applied first, then `b` (PostScript's row-vector convention: result = a × b). */
function mmul(a: Mat, b: Mat): Mat {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}
const mapPt = (m: Mat, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function minv(m: Mat): Mat | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
const mscale = (m: Mat): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/* ----------------------------- graphics state ----------------------------- */

interface Gs {
  ctm: Mat;
  color: Rgb;
  cs: "gray" | "rgb" | "cmyk" | "other";
  spot: { name: string; comps: number[] } | null;
  layer: string | undefined;
  lw: number;
  dash: number[];
  fontMatrix: Mat;
  /** The current font, when the file carries it. */
  font: (GlyphSource & { cid: boolean }) | null;
  /** The operand of `setcolorspace`; null after `setgray` and friends. */
  space: V;
  /** The visible area; null = everything. */
  clip: Clip | null;
  /** A shading pattern as the colour; `color` is then its average. */
  shade: Shading | null;
}
const newGs = (): Gs => ({ ctm: [...IDENT] as Mat, color: [0, 0, 0], cs: "gray", spot: null, layer: undefined, lw: 1, dash: [], fontMatrix: [10, 0, 0, 10, 0, 0], font: null, space: null, clip: null, shade: null });
const cloneGs = (g: Gs): Gs => ({ ...g, ctm: [...g.ctm] as Mat, color: [...g.color] as Rgb, dash: g.dash.slice(), fontMatrix: [...g.fontMatrix] as Mat });

/* -------------------------------- scanner --------------------------------- */

const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const ch of "()<>[]{}/%") DELIM[ch.charCodeAt(0)] = 1;
const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

function indexOfStr(b: Uint8Array, needle: string, from: number, end: number): number {
  const n = needle.length;
  const c0 = needle.charCodeAt(0);
  for (let i = b.indexOf(c0, from); i >= 0 && i + n <= end; i = b.indexOf(c0, i + 1)) {
    let k = 1;
    while (k < n && b[i + k] === needle.charCodeAt(k)) k++;
    if (k === n) return i;
  }
  return -1;
}
const startsAt = (b: Uint8Array, p: number, s: string): boolean => {
  for (let i = 0; i < s.length; i++) if (b[p + i] !== s.charCodeAt(i)) return false;
  return true;
};

class Scanner {
  p: number;
  constructor(public b: Uint8Array, start: number, public end: number, private resolveImm: (n: string) => V, private onFont?: (start: number, end: number) => void) {
    this.p = start;
  }

  private skipComment(): void {
    const b = this.b;
    const s = this.p;
    if (b[s + 1] === 0x41 && startsAt(b, s, "%ADOBeginSubsetFont")) {
      const e = indexOfStr(b, "%ADOEndSubsetFont", s, this.end);
      this.p = e < 0 ? this.end : e + 17;
      this.onFont?.(s + 20, e < 0 ? this.end : e);
      return;
    }
    if (b[s + 1] === 0x25 && (startsAt(b, s, "%%PageTrailer") || startsAt(b, s, "%%Trailer"))) {
      this.p = this.end;
      return;
    }
    let p = s + 1;
    while (p < this.end && b[p] !== 10 && b[p] !== 13) p++;
    this.p = p;
  }

  private readString(): PsStr {
    const b = this.b;
    let depth = 1;
    let out = "";
    let p = this.p + 1;
    let run = p;
    while (p < this.end) {
      const c = b[p];
      if (c === 0x5c) {
        out += String.fromCharCode(...b.subarray(run, p));
        p++;
        const e = b[p];
        if (e >= 0x30 && e <= 0x37) {
          let v = 0;
          let n = 0;
          while (n < 3 && b[p] >= 0x30 && b[p] <= 0x37) {
            v = v * 8 + b[p] - 0x30;
            p++;
            n++;
          }
          out += String.fromCharCode(v & 255);
          run = p;
          continue;
        }
        const map: Record<number, string> = { 0x6e: "\n", 0x72: "\r", 0x74: "\t", 0x62: "\b", 0x66: "\f" };
        if (e === 10 || e === 13) {
          if (e === 13 && b[p + 1] === 10) p++;
        } else if (e !== undefined) out += map[e] ?? String.fromCharCode(e);
        p++;
        run = p;
        continue;
      }
      if (c === 0x28) depth++;
      else if (c === 0x29 && --depth === 0) break;
      p++;
    }
    for (let i = run; i < Math.min(p, this.end); i += 8192) out += String.fromCharCode(...b.subarray(i, Math.min(p, i + 8192)));
    this.p = Math.min(this.end, p + 1);
    return new PsStr(out);
  }

  private readHex(): PsStr {
    const b = this.b;
    let p = this.p + 1;
    let out = "";
    let hi = -1;
    while (p < this.end && b[p] !== 0x3e) {
      const c = b[p++];
      const v = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1;
      if (v < 0) continue;
      if (hi < 0) hi = v;
      else {
        out += String.fromCharCode(hi * 16 + v);
        hi = -1;
      }
    }
    if (hi >= 0) out += String.fromCharCode(hi * 16);
    this.p = Math.min(this.end, p + 1);
    return new PsStr(out);
  }

  private readA85(): PsStr {
    const start = this.p + 2;
    const e = indexOfStr(this.b, "~>", start, this.end);
    const stop = e < 0 ? this.end : e;
    const bytes = ascii85(this.b.subarray(start, stop));
    this.p = e < 0 ? this.end : e + 2;
    let out = "";
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return new PsStr(out);
  }

  next(): V | typeof EOF | typeof CLOSE {
    const b = this.b;
    for (;;) {
      while (this.p < this.end && WS[b[this.p]]) this.p++;
      if (this.p >= this.end) return EOF;
      const c = b[this.p];
      switch (c) {
        case 0x25:
          this.skipComment();
          continue;
        case 0x28:
          return this.readString();
        case 0x3c: {
          const n = b[this.p + 1];
          if (n === 0x3c) {
            this.p += 2;
            return new PsName("<<", false);
          }
          if (n === 0x7e) return this.readA85();
          if (n === 0x3f) {
            // <?xpacket … XMP metadata: skip through its end marker
            const e = indexOfStr(b, "&&end XMP packet marker&&", this.p, this.end);
            this.p = e < 0 ? this.end : e + 25;
            continue;
          }
          return this.readHex();
        }
        case 0x3e:
          if (b[this.p + 1] === 0x3e) {
            this.p += 2;
            return new PsName(">>", false);
          }
          this.p++;
          continue;
        case 0x5b:
          this.p++;
          return new PsName("[", false);
        case 0x5d:
          this.p++;
          return new PsName("]", false);
        case 0x7b:
          this.p++;
          return this.readProc();
        case 0x7d:
          this.p++;
          return CLOSE;
        case 0x29:
          this.p++;
          continue;
        case 0x2f: {
          let q = this.p + 1;
          const imm = b[q] === 0x2f;
          if (imm) q++;
          const s = q;
          while (q < this.end && !WS[b[q]] && !DELIM[b[q]]) q++;
          this.p = q;
          const name = latin(b, s, q);
          return imm ? this.resolveImm(name) : new PsName(name, true);
        }
        default: {
          let q = this.p;
          while (q < this.end && !WS[b[q]] && !DELIM[b[q]]) q++;
          const tok = latin(b, this.p, q);
          this.p = q;
          if (NUM_RE.test(tok)) return Number(tok);
          const r = /^(\d+)#([0-9a-zA-Z]+)$/.exec(tok);
          if (r) {
            const v = parseInt(r[2], Number(r[1]));
            if (Number.isFinite(v)) return v;
          }
          return new PsName(tok, false);
        }
      }
    }
  }

  private depth = 0;
  private readProc(): PsArr {
    const items: V[] = [];
    if (this.depth > 200) return new PsArr(items, true);
    this.depth++;
    for (;;) {
      const t = this.next();
      if (t === EOF || t === CLOSE) break;
      items.push(t);
    }
    this.depth--;
    return new PsArr(items, true);
  }
}

function latin(b: Uint8Array, s: number, e: number): string {
  if (e - s < 64) {
    let r = "";
    for (let i = s; i < e; i++) r += String.fromCharCode(b[i]);
    return r;
  }
  return String.fromCharCode(...b.subarray(s, e));
}

const hexValue = (c: number | undefined): number => (c === undefined ? -1 : c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1);

/** Where binary data starts after an operator: past one line end or space. */
const afterBreak = (b: Uint8Array, p: number): number => (b[p] === 13 && b[p + 1] === 10 ? p + 2 : WS[b[p] ?? 65] ? p + 1 : p);

/** Just past a JPEG's end marker. */
function jpegEnd(b: Uint8Array, start: number, end: number): number {
  let p = start + 2;
  while (p + 4 <= end && b[p] === 0xff && b[p + 1] !== 0xda) p += 2 + ((b[p + 2]! << 8) | b[p + 3]!);
  for (let i = b.indexOf(0xff, p); i >= 0 && i + 1 < end; i = b.indexOf(0xff, i + 1)) if (b[i + 1] === 0xd9) return i + 2;
  return end;
}

const matOf = (a: PsArr): Mat => {
  const n = a.a.map((v) => (typeof v === "number" ? v : 0));
  return [n[0] ?? 1, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1, n[4] ?? 0, n[5] ?? 0];
};

const type1Program = (f: ReturnType<typeof type1Font>): FontProgram => ({ unit: 1, scale: 0.001, outline: (n) => (f.has(n) ? { contours: f.contours(n), advance: f.advance(n) } : null) });
const cffProgram = (f: CffFont): FontProgram => ({
  // `parseCff` already applied the font's own matrix: its units are 1/1000 em whatever a dictionary says.
  unit: 1,
  scale: 0.001,
  cid: f.cidKeyed,
  nameOf: (code) => f.nameOf(f.glyphOfCode(code)),
  outline: (n) => {
    const g = f.cidKeyed ? f.glyphOfCid(Number(n.slice(1))) : f.glyphOfName(n);
    return g ? { contours: f.contours(g), advance: f.advance(g) } : null;
  },
});

/* -------------------------------- interpreter ----------------------------- */

export interface InterpOptions {
  /** Mapped to the output: points → world mm, relative to this origin. */
  originX: number;
  originY: number;
  maxEntities: number;
  maxOps: number;
  /** Skip the (AGM) prolog and start executing here. */
  startAt?: number;
}

export interface InterpResult {
  entities: Entity[];
  unsupported: Map<string, number>;
  /** Shapes a clip cuts that were kept whole (too complex to crop). */
  uncropped: number;
  /** Shadings that became a simpler gradient / their average colour. */
  gradientsSimplified: number;
  gradientsAveraged: number;
  errors: number;
  truncated: boolean;
  budgetHit: boolean;
  images: number;
  /** Pictures shown whole although a clip cuts them. */
  imagesUncropped: number;
  texts: number;
}

const K = 25.4 / 72;
const num = (v: V): number | null => (typeof v === "number" ? v : null);

export class Interp {
  private ostack: V[] = [];
  private dstack: PsDict[] = [];
  private systemdict = new PsDict();
  private userdict = new PsDict();
  private gs: Gs = newGs();
  private gstack: { gs: Gs; path: PathMark }[] = [];
  private path: SubPath[] = [];
  private cur: SubPath | null = null;
  private pt: { x: number; y: number } | null = null;
  private out: Entity[] = [];
  private unsupported = new Map<string, number>();
  private ops = 0;
  private errors = 0;
  private truncated = false;
  private clipper = new Clipper();
  private simplified = 0;
  private averaged = 0;
  private pageSaves: PsSave[] = [];
  private lastFill: { sig: string; ents: Entity[] } | null = null;
  private resources = new Map<string, V>();
  private hiddenFilters = new Map<string, PsFile>();
  private fonts = new Map<string, PsDict>();
  private scanner: Scanner;
  private images = 0;
  private imagesUncropped = 0;
  /** Samples decoded so far: a picture costs far more than its one operator. */
  private pixels = 0;
  private texts = 0;
  private depth = 0;
  private readonly pageW: number;
  private readonly pageH: number;

  constructor(private bytes: Uint8Array, private o: InterpOptions, page: { w: number; h: number }) {
    this.pageW = page.w;
    this.pageH = page.h;
    this.dstack = [this.systemdict, this.userdict];
    this.scanner = new Scanner(bytes, o.startAt ?? 0, bytes.length, (n) => this.lookup(n) ?? new PsName(n, false), (a, b) => this.subsetFont(a, b));
    this.defineOps();
  }

  /* ------------------------------ plumbing ------------------------------ */

  private pop(): V {
    if (!this.ostack.length) throw new PsError("stackunderflow");
    return this.ostack.pop() as V;
  }
  private push(v: V): void {
    if (this.ostack.length > 500_000) throw new PsError("stackoverflow");
    this.ostack.push(v);
  }
  private popNum(): number {
    const v = this.pop();
    if (typeof v !== "number") throw new PsError("typecheck");
    return v;
  }
  private popArr(): PsArr {
    const v = this.pop();
    if (!(v instanceof PsArr)) throw new PsError("typecheck");
    return v;
  }
  private popNums(n: number): number[] {
    const r: number[] = new Array(n);
    for (let i = n - 1; i >= 0; i--) r[i] = this.popNum();
    return r;
  }
  private lookup(name: string): V | undefined {
    for (let i = this.dstack.length - 1; i >= 0; i--) {
      const v = this.dstack[i].m.get(name);
      if (v !== undefined) return v;
    }
    return undefined;
  }
  private keyOf(v: V): string {
    if (v instanceof PsName) return v.s;
    if (v instanceof PsStr) return v.s;
    if (typeof v === "number") return "#" + v;
    throw new PsError("typecheck");
  }
  private op(name: string, fn: () => void): void {
    this.systemdict.m.set(name, new PsOp(name, fn));
  }
  private alias(name: string, target: string): void {
    const t = this.systemdict.m.get(target);
    if (t) this.systemdict.m.set(name, t);
  }
  private unknown(name: string): void {
    this.unsupported.set(name, (this.unsupported.get(name) ?? 0) + 1);
  }

  private tick(): void {
    if (++this.ops > this.o.maxOps) throw new BudgetExceeded();
  }

  /** Executes one token as it appears in source: executable names run, everything else is pushed. */
  private execToken(t: V): void {
    this.tick();
    if (t instanceof PsName && !t.lit) {
      const v = this.lookup(t.s);
      if (v === undefined) {
        this.unknown(t.s);
        return;
      }
      this.callValue(v);
    } else this.push(t);
  }

  private callValue(v: V): void {
    if (v instanceof PsOp) v.fn();
    else if (v instanceof PsArr && v.exec) this.runProc(v);
    else if (v instanceof PsName && !v.lit) {
      const w = this.lookup(v.s);
      if (w === undefined) this.unknown(v.s);
      else if (w !== v) this.callValue(w);
    } else this.push(v);
  }

  private runProc(p: PsArr): void {
    if (++this.depth > 150) {
      this.depth--;
      throw new PsError("execstackoverflow");
    }
    try {
      for (let i = 0; i < p.a.length; i++) this.execToken(p.a[i]);
    } finally {
      this.depth--;
    }
  }

  /** Runs to the end of the input (or until the op budget / a `showpage` stops it). */
  run(): InterpResult {
    const sc = this.scanner;
    try {
      for (;;) {
        const t = sc.next();
        if (t === EOF) break;
        if (t === CLOSE) continue;
        try {
          this.execToken(t);
        } catch (e) {
          if (e instanceof BudgetExceeded || e instanceof Halt) throw e;
          if (e instanceof PsError) {
            if (++this.errors > 5000) break;
          } else if (!(e instanceof ExitSignal) && !(e instanceof StopSignal)) throw e;
        }
      }
    } catch (e) {
      if (!(e instanceof BudgetExceeded) && !(e instanceof Halt)) throw e;
    }
    const budgetHit = this.ops > this.o.maxOps;
    return { entities: this.out, unsupported: this.unsupported, uncropped: this.clipper.uncropped, gradientsSimplified: this.simplified, gradientsAveraged: this.averaged, errors: this.errors, truncated: this.truncated, budgetHit, images: this.images, imagesUncropped: this.imagesUncropped, texts: this.texts };
  }

  /* ------------------------------- geometry ------------------------------ */

  private tf = (x: number, y: number): Point => ({ x: (x - this.o.originX) * K, y: (y - this.o.originY) * K });

  private userToDev(x: number, y: number): [number, number] {
    return mapPt(this.gs.ctm, x, y);
  }

  private moveTo(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new PsError("undefinedresult");
    this.cur = { x0: dx, y0: dy, segs: [], closed: false };
    this.path.push(this.cur);
    this.pt = { x: dx, y: dy };
  }
  private lineTo(dx: number, dy: number): void {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new PsError("undefinedresult");
    if (!this.pt || !this.cur) throw new PsError("nocurrentpoint");
    this.cur.segs.push({ k: "L", x: dx, y: dy });
    this.pt = { x: dx, y: dy };
  }
  private curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    if (![x1, y1, x2, y2, x3, y3].every(Number.isFinite)) throw new PsError("undefinedresult");
    if (!this.pt || !this.cur) throw new PsError("nocurrentpoint");
    this.cur.segs.push({ k: "C", x1, y1, x2, y2, x3, y3 });
    this.pt = { x: x3, y: y3 };
  }
  private closePath(): void {
    if (!this.cur) return;
    this.cur.closed = true;
    this.pt = { x: this.cur.x0, y: this.cur.y0 };
    // PostScript starts the next segment from the subpath start; a following lineto without moveto continues there
    const next: SubPath = { x0: this.cur.x0, y0: this.cur.y0, segs: [], closed: false };
    this.cur = next;
    this.path.push(next);
  }
  private markPath(): PathMark {
    return { path: this.path, subs: this.path.length, segs: this.cur?.segs.length ?? 0, closed: this.cur?.closed ?? false, pt: this.pt };
  }
  /** grestore brings the current path back too: `gsave fill grestore stroke` strokes what was filled. */
  private restorePath(m: PathMark): void {
    this.path = m.path;
    this.path.length = Math.min(this.path.length, m.subs);
    this.cur = this.path[this.path.length - 1] ?? null;
    if (this.cur) {
      this.cur.segs.length = Math.min(this.cur.segs.length, m.segs);
      this.cur.closed = m.closed;
    }
    this.pt = m.pt;
  }
  private newPath(): void {
    this.path = [];
    this.cur = null;
    this.pt = null;
  }

  private arc(cx: number, cy: number, r: number, a1: number, a2: number, ccw: boolean): void {
    let s = (a1 * Math.PI) / 180;
    let e = (a2 * Math.PI) / 180;
    if (ccw) while (e < s) e += 2 * Math.PI;
    else while (e > s) e -= 2 * Math.PI;
    const total = e - s;
    const n = Math.max(1, Math.ceil(Math.abs(total) / (Math.PI / 2) - 1e-9));
    const step = total / n;
    const kk = (4 / 3) * Math.tan(step / 4);
    const [sx, sy] = this.userToDev(cx + r * Math.cos(s), cy + r * Math.sin(s));
    if (this.pt) this.lineTo(sx, sy);
    else this.moveTo(sx, sy);
    for (let i = 0; i < n; i++) {
      const a = s + i * step;
      const b = a + step;
      const p1 = this.userToDev(cx + r * (Math.cos(a) - kk * Math.sin(a)), cy + r * (Math.sin(a) + kk * Math.cos(a)));
      const p2 = this.userToDev(cx + r * (Math.cos(b) + kk * Math.sin(b)), cy + r * (Math.sin(b) - kk * Math.cos(b)));
      const p3 = this.userToDev(cx + r * Math.cos(b), cy + r * Math.sin(b));
      this.curveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
    }
  }

  private nonEmptySubs(): SubPath[] {
    return this.path.filter((s) => s.segs.length > 0);
  }

  /* -------------------------------- painting ----------------------------- */

  private add(list: Entity[]): void {
    for (const e of list) {
      if (this.out.length >= this.o.maxEntities) {
        this.truncated = true;
        throw new Halt();
      }
      this.out.push(e);
    }
  }

  private paintStyle(): { css: string; plain: boolean } {
    return { css: rgbToCss(this.gs.color), plain: isBlackRgb(this.gs.color) };
  }

  private doFill(): void {
    const subs = this.nonEmptySubs();
    this.newPath();
    if (!subs.length) return;
    const { css, plain } = this.paintStyle();
    const st = { layer: this.gs.layer, ...(plain ? {} : { color: css }) };
    const shade = this.gs.shade;
    const left = this.clipper.fill(subs, shade ? this.limited(this.gs.clip, shade) : this.gs.clip, this.tf);
    this.lastFill = null;
    if (left === "none") return;
    if (shade) {
      const loops = Array.isArray(left) ? left : subpathsToHatch(subs, this.tf, css)?.loops;
      if (loops) this.addShaded(shade, loops);
      return;
    }
    if (Array.isArray(left)) {
      this.add([loopsToFill(left, css, st)]);
      return;
    }
    const made: Entity[] = [];
    const pure = subs.length === 1 && this.singlePureClosed(subs[0]);
    if (pure) made.push(...subpathToEntities(subs[0], this.tf, st, true, css));
    else {
      for (const sp of subs) made.push(...subpathToEntities(sp, this.tf, st, true));
      const h = subpathsToHatch(subs, this.tf, css, this.gs.layer);
      if (h) made.push(h);
    }
    this.add(made);
    this.lastFill = { sig: pathSignature(subs), ents: made.filter((e) => e.type !== "hatch") };
  }

  private limited(clip: Clip | null, shade: Shading): Clip | null {
    return shadingLimits(shade).reduce((c, sp) => this.clipper.add(c, [sp], false), clip);
  }

  /** A hatch painted with the closest gradient Sketchor has. */
  private addShaded(shade: Shading, loops: HatchLoop[]): void {
    this.ops += 5000; // sampling and fitting are far dearer than one operator
    const p = shadingPaint(shade, loops, (q) => ({ x: q.x / K + this.o.originX, y: q.y / K + this.o.originY }));
    if (!p) return;
    if (p.match === "simplified") this.simplified++;
    else if (p.match === "average") this.averaged++;
    const h: HatchEntity = { id: newEntityId(), type: "hatch", loops, paint: p.paint, style: "normal" };
    if (this.gs.layer) h.layer = this.gs.layer;
    this.add([h]);
  }

  /** `shfill`: paints the whole visible area with a shading. */
  private shadingFill(d: V): void {
    this.lastFill = null;
    const shade = d instanceof PsDict ? this.shading(d, this.gs.ctm) : null;
    if (!shade) return this.unknown("shfill (only linear and radial gradients are imported)");
    shade.background = undefined; // only patterns paint it
    let clip = this.gs.clip;
    if (!clip) {
      if (!(this.pageW > 0 && this.pageH > 0)) return this.unknown("shfill (no area to fill)");
      const { originX: x, originY: y } = this.o;
      clip = this.clipper.add(null, [rectSubPath({ x0: x, y0: y, x1: x + this.pageW, y1: y + this.pageH })], false)!;
    }
    clip = this.limited(clip, shade)!;
    const area = clip.paths[0]?.subs ?? [rectSubPath(clip.rect ?? clip.box)];
    const left = this.clipper.fill(area, clip, this.tf);
    if (left === "none") return;
    const loops = Array.isArray(left) ? left : subpathsToHatch(area, this.tf, "#000000")?.loops;
    if (loops) this.addShaded(shade, loops);
  }

  private shading(d: PsDict, toPage: Mat): Shading | null {
    this.ops += 20_000; // 256 evaluations of its function
    const toRgb = this.shadingColors(d.m.get("ColorSpace") ?? null);
    return makeShading(this.view(d), toPage, toRgb);
  }

  /** Components -> RGB for a shading's colour space; an unrecognised one goes by the number of components. */
  private shadingColors(cs: V): (c: number[]) => Rgb {
    const plain = (c: number[]): Rgb => {
      const v = (i: number) => c[i] ?? 0;
      return c.length >= 4 ? cmykToRgb(v(0), v(1), v(2), v(3)) : c.length === 3 ? [v(0), v(1), v(2)] : [v(0), v(0), v(0)];
    };
    const kind = cs instanceof PsArr ? cs.a[0] : cs;
    const name = kind instanceof PsName ? kind.s : "";
    if (!(cs instanceof PsArr) || (name !== "Separation" && name !== "DeviceN")) return plain;
    const tint = cs.a[3];
    const alt = this.componentCount(cs.a[2] ?? null);
    return (c) => {
      // The tint transform is a procedure: components in, alternative-space components out.
      const base = this.ostack.length;
      try {
        if (!(tint instanceof PsArr)) throw new PsError("typecheck");
        for (const v of c) this.push(v);
        this.runProc(tint);
        const out = this.ostack.slice(base).map((v) => num(v) ?? 0);
        if (out.length) return plain(alt ? out.slice(-alt) : out);
      } catch (e) {
        if (e instanceof BudgetExceeded || e instanceof Halt) throw e;
      } finally {
        this.ostack.length = Math.min(this.ostack.length, base);
      }
      const t = 1 - Math.max(0, Math.min(1, Math.max(...c)));
      return [t, t, t];
    };
  }

  /** Number of components of a device space, 0 when unknown. */
  private componentCount(cs: V): number {
    const kind = cs instanceof PsArr ? cs.a[0] : cs;
    const name = kind instanceof PsName ? kind.s : "";
    return /CMYK|DEFG/.test(name) ? 4 : /RGB|ABC|Lab/.test(name) ? 3 : /Gray|BasedA$/.test(name) ? 1 : 0;
  }

  private view(d: PsDict): DictView {
    const arr = (k: string): V[] | null => {
      const v = d.m.get(k);
      return v instanceof PsArr ? v.a.slice(0, 4096) : null;
    };
    return {
      num: (k) => num(d.m.get(k) ?? null),
      nums: (k) => arr(k)?.map((v) => num(v) ?? 0) ?? null,
      bools: (k) => arr(k)?.map((v) => v === true || (v instanceof PsName && v.s === "true")) ?? null,
      dicts: (k) => {
        const v = d.m.get(k);
        return (v instanceof PsArr ? v.a.slice(0, 1024) : [v]).filter((x): x is PsDict => x instanceof PsDict).map((x) => this.view(x));
      },
      bytes: () => {
        const v = d.m.get("DataSource");
        return v instanceof PsStr ? Uint8Array.from(v.s, (c) => c.charCodeAt(0) & 255) : null;
      },
    };
  }

  private singlePureClosed(sp: SubPath): boolean {
    const kind = pureKind(sp);
    if (kind === "L") return sp.segs.length >= 2;
    if (kind === "C") {
      const l = sp.segs[sp.segs.length - 1] as Extract<PSeg, { k: "C" }>;
      return Math.hypot(l.x3 - sp.x0, l.y3 - sp.y0) < 1e-6;
    }
    return false;
  }

  private doStroke(): void {
    let subs = this.nonEmptySubs();
    this.newPath();
    if (!subs.length) return;
    const { css, plain } = this.paintStyle();
    const lwMm = this.gs.lw * mscale(this.gs.ctm) * K;
    const lineweight = lwMm > 0.005 ? Math.round(lwMm * 1000) / 1000 : undefined;
    let linetype: string | undefined;
    if (this.gs.dash.length) {
      const d = this.gs.dash.map((v) => Math.abs(v) * mscale(this.gs.ctm) * K);
      if (d.some((v) => v > 0)) linetype = nearestLinetype(d.length % 2 ? [...d, ...d] : d);
    }
    const st = { layer: this.gs.layer, ...(plain ? {} : { color: css }), ...(lineweight !== undefined ? { lineweight } : {}), ...(linetype ? { linetype } : {}) };
    const all = subs;
    const sig = pathSignature(all);
    subs = this.clipper.strokes(all, this.gs.clip);
    if (!subs.length) {
      this.lastFill = null;
      return;
    }
    const cut = subs.length !== all.length || subs.some((s, i) => s !== all[i]);
    if (!cut && this.lastFill && this.lastFill.sig === sig) {
      // the stroke half of "fill then stroke the same path": restyle, don't duplicate
      for (const e of this.lastFill.ents) {
        const r = e as Entity & { color?: string; lineweight?: number; linetype?: string };
        if (plain) delete r.color;
        else r.color = css;
        if (lineweight !== undefined) r.lineweight = lineweight;
        if (linetype) r.linetype = linetype;
      }
      this.lastFill = null;
      return;
    }
    this.lastFill = null;
    const made: Entity[] = [];
    for (const sp of subs) made.push(...subpathToEntities(sp, this.tf, st, sp.closed));
    this.add(made);
  }

  private recordClip(evenOdd = false): void {
    const subs = this.nonEmptySubs();
    // `clip` keeps the path, so a loop can clip with the same huge path again and again: charge for its size.
    for (const sp of subs) this.ops += sp.segs.length >> 2;
    // A copy, because the path may still grow after `clip`.
    this.gs.clip = this.clipper.add(this.gs.clip, subs.map((sp) => ({ ...sp, segs: sp.segs.slice() })), evenOdd);
  }

  /**
   * `dx` / `dy` (user space) are added after each character, `at` only after the character `code`; `xs` / `ys` are
   * advances that replace the font's.
   */
  private showText(s: string, space: { dx?: number; dy?: number; code?: number; cx?: number; cy?: number; xs?: number[]; ys?: number[] } = {}): void {
    if (this.pt && this.gs.font && this.showGlyphs(s, space)) return;
    const t = s.replace(/[\x00-\x08\x0b-\x1f]/g, "");
    if (!this.pt) return;
    const m = mmul(this.gs.fontMatrix, this.gs.ctm);
    const size = Math.hypot(m[0], m[1]);
    const adv = t.length * size * 0.5;
    const rot = Math.atan2(m[1], m[0]);
    const ex = this.pt.x + Math.cos(rot) * adv;
    const ey = this.pt.y + Math.sin(rot) * adv;
    const hidden = this.clipper.hides(this.gs.clip, { x0: Math.min(this.pt.x, ex) - size, y0: Math.min(this.pt.y, ey) - size, x1: Math.max(this.pt.x, ex) + size, y1: Math.max(this.pt.y, ey) + size });
    const trimmed = hidden ? "" : t.trim();
    if (trimmed && size > 1e-6 && this.out.length < this.o.maxEntities) {
      const lead = t.length - t.trimStart().length;
      const at = this.tf(this.pt.x + Math.cos(rot) * lead * size * 0.5, this.pt.y + Math.sin(rot) * lead * size * 0.5);
      const { css, plain } = this.paintStyle();
      const e: TextEntity = { id: newEntityId(), type: "text", at, text: trimmed, height: size * K, rotation: rot };
      if (this.gs.layer) e.layer = this.gs.layer;
      if (!plain) e.color = css;
      this.add([e]);
      this.texts++;
    }
    this.pt = { x: this.pt.x + Math.cos(rot) * adv, y: this.pt.y + Math.sin(rot) * adv };
  }

  /** Draws the letters of an embedded font. False when it has none of them (the string is kept as text then). */
  private showGlyphs(s: string, space: Parameters<Interp["showText"]>[1] = {}, onPath?: (subs: SubPath[]) => void): boolean {
    const font = this.gs.font!;
    const codes = font.cid ? Array.from({ length: s.length >> 1 }, (_, i) => (s.charCodeAt(2 * i) << 8) | s.charCodeAt(2 * i + 1)) : Array.from(s, (c) => c.charCodeAt(0));
    const glyphs = codes.map((c) => font.glyph(c));
    if (codes.length && glyphs.every((g) => !g)) return false;
    const { ctm, fontMatrix: fm } = this.gs;
    const m = mmul(mmul(font.matrix as Mat, fm), ctm);
    let drew = false;
    const run = new GlyphRun((subs) => {
      drew = true;
      if (onPath) onPath(subs);
      else this.paintGlyphs(subs);
    });
    let { x, y } = this.pt!;
    glyphs.forEach((g, i) => {
      if (g) {
        this.ops += 20 + g.contours.reduce((n, c) => n + c.length, 0);
        run.add(glyphPaths(g.contours, [m[0], m[1], m[2], m[3], x + m[4] - ctm[4], y + m[5] - ctm[5]]));
      }
      this.tick();
      const w = (g?.advance ?? 0) * font.matrix[0];
      let ux = space.xs ? (space.xs[i] ?? 0) : space.ys ? 0 : w * fm[0];
      let uy = space.ys ? (space.ys[i] ?? 0) : space.xs ? 0 : w * fm[1];
      ux += space.dx ?? 0;
      uy += space.dy ?? 0;
      if (codes[i] === space.code) {
        ux += space.cx ?? 0;
        uy += space.cy ?? 0;
      }
      x += ctm[0] * ux + ctm[2] * uy;
      y += ctm[1] * ux + ctm[3] * uy;
    });
    run.flush();
    if (drew) this.texts++;
    if (Number.isFinite(x) && Number.isFinite(y)) this.pt = { x, y };
    return true;
  }

  /** Letters as one solid hatch (or gradient) under the clip. */
  private paintGlyphs(subs: SubPath[]): void {
    const { css } = this.paintStyle();
    const shade = this.gs.shade;
    const left = this.clipper.fill(subs, shade ? this.limited(this.gs.clip, shade) : this.gs.clip, this.tf);
    this.lastFill = null;
    if (left === "none") return;
    const h = Array.isArray(left) ? loopsToHatch(left, css, this.gs.layer) : subpathsToHatch(subs, this.tf, css, this.gs.layer);
    if (!h) return;
    if (shade) this.addShaded(shade, h.loops);
    else this.add([h]);
  }

  /* ----------------------------------- fonts ----------------------------- */

  /** A subset font inside an Illustrator file: run on its own, so that whatever it leaves behind does not reach the page. */
  private subsetFont(start: number, end: number): void {
    const { scanner, gs, path, cur, pt, errors } = this;
    const stack = this.ostack;
    const dicts = this.dstack;
    const unsupported = this.unsupported;
    this.scanner = new Scanner(this.bytes, start, end, (n) => this.lookup(n) ?? new PsName(n, false));
    this.gs = cloneGs(gs);
    this.ostack = [];
    this.dstack = [...dicts];
    this.unsupported = new Map();
    try {
      this.run();
    } finally {
      Object.assign(this, { scanner, gs, path, cur, pt, errors, unsupported });
      this.ostack = stack;
      this.dstack = dicts;
    }
  }

  private findFont(k: V): PsDict {
    const name = k instanceof PsName || k instanceof PsStr ? k.s : "Font";
    const d = new PsDict();
    const known = this.fonts.get(name);
    if (known) d.m = new Map(known.m);
    else d.m.set("FontName", new PsName(name, true));
    return d;
  }

  private defineFont(name: string, d: PsDict): void {
    if (!d.m.has(GLYPHS)) {
      const p = this.programOf(d);
      if (p) d.m.set(GLYPHS, new PsGlyphs(p));
    }
    if (this.fonts.size < 10_000) this.fonts.set(name, d);
  }

  /** The glyphs of a font dictionary that holds them in the open: Type 42, or Type 1 with its charstrings as plain strings. */
  private programOf(d: PsDict): FontProgram | null {
    const chars = d.m.get("CharStrings");
    if (!(chars instanceof PsDict)) return null;
    const sfnts = d.m.get("sfnts");
    if (d.m.get("FontType") === 42 && sfnts instanceof PsArr) {
      // A string of odd length has one byte of padding.
      const parts = sfnts.a.filter((v): v is PsStr => v instanceof PsStr).map((v) => (v.s.length % 2 ? v.s.slice(0, -1) : v.s));
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) for (let i = 0; i < p.length; i++) bytes[o++] = p.charCodeAt(i);
      this.ops += bytes.length >> 4;
      const ttf = parseTtf(bytes, { embedded: true }).font;
      if (!ttf) return null;
      return {
        unit: 1 / ttf.unitsPerEm,
        scale: 1,
        outline: (n) => {
          const g = chars.m.get(n);
          return typeof g === "number" ? { contours: ttf.contours(g), advance: ttf.advance(g) } : null;
        },
      };
    }
    const latin1 = (v: V | undefined) => (v instanceof PsStr ? Uint8Array.from(v.s, (c) => c.charCodeAt(0)) : undefined);
    const glyphs = new Map<string, Uint8Array>();
    for (const [k, v] of chars.m) if (v instanceof PsStr) glyphs.set(k, latin1(v)!);
    if (!glyphs.size) return null;
    const priv = d.m.get("Private");
    const subrs = priv instanceof PsDict ? priv.m.get("Subrs") : undefined;
    const iv = priv instanceof PsDict ? priv.m.get("lenIV") : undefined;
    return type1Program(type1Font({ chars: glyphs, subrs: subrs instanceof PsArr ? subrs.a.map(latin1) : [], lenIV: typeof iv === "number" ? iv : 4 }));
  }

  /** What `show` draws with a font dictionary, or null when the file does not carry the font. */
  private glyphSource(d: PsDict | undefined): Gs["font"] {
    const g = d?.m.get(GLYPHS);
    if (!d || !(g instanceof PsGlyphs)) return null;
    const p = g.font;
    const fm = d.m.get("FontMatrix");
    const own = fm instanceof PsArr && fm.a.length === 6 && fm.a.every((v) => typeof v === "number") ? (fm.a as Mat) : null;
    const base: Mat = own && Math.abs(own[0] * own[3] - own[1] * own[2]) > 1e-14 ? own : [p.scale, 0, 0, p.scale, 0, 0];
    const enc = d.m.get("Encoding");
    const nameOf = (code: number): string => {
      if (p.cid) return "#" + code;
      if (enc instanceof PsArr) {
        const n = enc.a[code];
        return n instanceof PsName ? n.s : "";
      }
      return p.nameOf ? p.nameOf(code) : standardEncodingName(code);
    };
    return {
      cid: p.cid === true,
      matrix: mmul([p.unit, 0, 0, p.unit, 0, 0], base),
      glyph: (code) => {
        const n = nameOf(code);
        return n && n !== ".notdef" ? p.outline(n) : null;
      },
    };
  }

  /* ---------------------------------- images ----------------------------- */

  /** The bytes a data source stands for, `size` of them when nothing else says where they end. Null = unsupported (reported). */
  private readSource(src: V, size: number): { data: Uint8Array; jpeg: boolean } | null {
    const fail = (what: string) => {
      this.unknown(`image (${what})`);
      return null;
    };
    const sc = this.scanner;
    const b = this.bytes;
    if (src instanceof PsStr) src = new PsFile([], src);
    if (src instanceof PsArr && src.exec) {
      const words = this.wordsOf(src);
      if (words.has("readhexstring") || words.has("readstring")) {
        const hex = words.has("readhexstring");
        let p = sc.p;
        if (!hex) {
          const from = afterBreak(b, p);
          sc.p = Math.min(sc.end, from + size);
          return { data: b.subarray(from, sc.p), jpeg: false };
        }
        const out = new Uint8Array(size);
        let n = 0;
        for (let hi = -1; p < sc.end && n < size; p++) {
          const v = hexValue(b[p]);
          if (v < 0) continue;
          if (hi < 0) hi = v;
          else {
            out[n++] = hi * 16 + v;
            hi = -1;
          }
        }
        sc.p = p;
        return { data: out, jpeg: false };
      }
      // A procedure that makes its own strings.
      const out = new Uint8Array(size);
      for (let n = 0; n < size; ) {
        this.tick();
        this.runProc(src);
        const v = this.pop();
        if (!(v instanceof PsStr) || !v.s.length) break;
        for (let i = 0; i < v.s.length && n < size; i++) out[n++] = v.s.charCodeAt(i);
      }
      return { data: out, jpeg: false };
    }
    if (!(src instanceof PsFile)) return fail("data source");
    let data: Uint8Array;
    let left = src.filters;
    if (src.text) data = Uint8Array.from(src.text.s, (c) => c.charCodeAt(0));
    else {
      const first = left[0]?.name;
      if (first === "ASCII85Decode" || first === "ASCIIHexDecode") {
        const e = first === "ASCII85Decode" ? indexOfStr(b, "~>", sc.p, sc.end) : b.indexOf(0x3e, sc.p);
        const stop = e < 0 ? sc.end : e;
        data = b.subarray(sc.p, stop);
        sc.p = e < 0 ? sc.end : Math.min(sc.end, e + (first === "ASCII85Decode" ? 2 : 1));
      } else {
        const p = afterBreak(b, sc.p);
        let e = p;
        if (!first) e = p + size;
        else if (first === "DCTDecode") e = jpegEnd(b, p, sc.end);
        else if (first === "RunLengthDecode") {
          while (e < sc.end && b[e] !== 128) e += b[e]! < 128 ? b[e]! + 2 : 2;
          e++;
        } else return fail(`binary ${first}`);
        data = b.subarray(p, Math.min(e, sc.end));
        sc.p = Math.min(e, sc.end);
      }
    }
    this.ops += data.length >> 6;
    for (; left.length; left = left.slice(1)) {
      const { name, params } = left[0]!;
      if (name === "DCTDecode") return left.length === 1 ? { data, jpeg: true } : fail("filter after DCTDecode");
      const next = decodeFilter(name, data, params);
      if (!next) return fail(name);
      data = next;
    }
    return { data, jpeg: false };
  }

  /** The executable names in a procedure and the procedures it calls. */
  private wordsOf(p: PsArr, into = new Set<string>(), depth = 0): Set<string> {
    for (const v of p.a.slice(0, 200)) {
      if (v instanceof PsArr) this.wordsOf(v, depth < 4 ? into : new Set(), depth < 4 ? depth + 1 : 99);
      else if (v instanceof PsName && !v.lit && !into.has(v.s)) {
        into.add(v.s);
        const w = this.lookup(v.s);
        if (w instanceof PsArr && w.exec && depth < 4) this.wordsOf(w, into, depth + 1);
      }
      if (depth > 50) break;
    }
    return into;
  }

  private addRaster(r: Raster, m: Mat): void {
    if (this.clipper.hides(this.gs.clip, unitBox(m))) return;
    const placed = placeRaster(r, m, this.gs.clip, this.tf, this.gs.layer);
    if (!placed) return;
    if (placed.uncropped) this.imagesUncropped++;
    this.lastFill = null;
    this.add([placed.entity]);
    this.images++;
  }

  /** `image` and `imagemask` with their operands gathered: samples in the current colour space unless `space` says otherwise. */
  private paintImage(o: { w: number; h: number; bits: number; matrix: PsArr; source: V; planes?: number; decode?: number[] | null; stencil?: boolean; space?: { n: number; toRgb: (c: number[]) => Rgb; indexed?: boolean }; colorKey?: number[] | null }): void {
    const { w, h } = o;
    const space = o.stencil ? { n: 1, toRgb: () => this.gs.color } : (o.space ?? this.sampleSpace());
    if (!(w > 0 && h > 0 && Number.isInteger(w) && Number.isInteger(h)) || w * h > MAX_IMAGE_PIXELS || ![1, 2, 4, 8, 12, 16].includes(o.bits)) return this.unknown("image (unsupported depth/size)");
    const planar = (o.planes ?? 1) > 1;
    const row = planar ? Math.ceil((w * o.bits) / 8) * space.n : Math.ceil((w * space.n * o.bits) / 8);
    const src = this.readSource(o.source, row * h);
    if (!src) return;
    const im = minv(matOf(o.matrix));
    if (!im) return this.unknown("image (matrix)");
    const m = mmul(mmul([w, 0, 0, h, 0, 0], im), this.gs.ctm);
    if (src.jpeg) {
      const r = jpegRaster(src.data);
      return r ? this.addRaster(r, m) : this.unknown("image (damaged JPEG)");
    }
    if (!this.spendPixels(w * h)) return;
    const image = samplesToImage({ width: w, height: h, bits: o.bits, components: space.n, data: src.data, decode: o.decode, indexed: space.indexed, planar, toRgb: space.toRgb, stencil: o.stencil, colorKey: o.colorKey });
    if (image) this.addRaster({ kind: "pixels", image }, m);
    else this.unknown("image (unsupported depth/size)");
  }

  private spendPixels(n: number): boolean {
    this.pixels += n;
    this.ops += n >> 4;
    if (this.pixels <= 1.5 * MAX_IMAGE_PIXELS) return true;
    this.unknown("image (too many pixels in one file)");
    return false;
  }

  /** The current colour space for image samples. */
  private sampleSpace(): { n: number; toRgb: (c: number[]) => Rgb; indexed?: boolean } {
    const cs = this.gs.space;
    if (cs instanceof PsArr && cs.a[0] instanceof PsName && cs.a[0].s === "Indexed") {
      const base = cs.a[1] ?? null;
      const n = this.componentCount(base) || 3;
      const toRgb = this.shadingColors(base);
      const table = cs.a[3];
      const at = (i: number) => (table instanceof PsStr ? (table.s.charCodeAt(i) || 0) / 255 : 0);
      const top = Math.max(0, num(cs.a[2] ?? null) ?? 255);
      return { n: 1, indexed: true, toRgb: (c) => toRgb(Array.from({ length: n }, (_, k) => at(Math.min(top, Math.max(0, Math.round(c[0]!))) * n + k))) };
    }
    if (cs) {
      const kind = cs instanceof PsArr && cs.a[0] instanceof PsName ? cs.a[0].s : "";
      const names = cs instanceof PsArr ? cs.a[1] : null;
      return { n: kind === "Separation" ? 1 : kind === "DeviceN" && names instanceof PsArr ? Math.max(1, names.a.length) : this.componentCount(cs) || 1, toRgb: this.shadingColors(cs) };
    }
    const n = this.gs.cs === "cmyk" ? 4 : this.gs.cs === "rgb" ? 3 : 1;
    return { n, toRgb: this.shadingColors(null) };
  }

  /** The dictionary form of `image` / `imagemask`. */
  private imageDict(d: PsDict, stencil: boolean): void {
    const g = (k: string): V => d.m.get(k) ?? null;
    if (g("ImageType") === 3) return this.unknown("image (masked, ImageType 3)");
    const nums = (k: string): number[] | null => {
      const v = g(k);
      return v instanceof PsArr ? v.a.map((x) => num(x) ?? 0) : null;
    };
    const matrix = g("ImageMatrix");
    let source = g("DataSource");
    let planes = 1;
    if (source instanceof PsArr && !source.exec) {
      planes = g("MultipleDataSources") === true ? source.a.length : 1;
      if (planes > 1 && !source.a.every((v) => v instanceof PsArr && v.exec)) return this.unknown("image (several data sources)");
      source = source.a[0] ?? null;
    }
    const key = nums("MaskColor");
    this.paintImage({
      w: num(g("Width")) ?? 0, h: num(g("Height")) ?? 0, bits: stencil ? 1 : (num(g("BitsPerComponent")) ?? 8), matrix: matrix instanceof PsArr ? matrix : new PsArr([1, 0, 0, 1, 0, 0]),
      source, planes, decode: nums("Decode"), stencil, colorKey: g("ImageType") === 4 && key ? (key.length === this.sampleSpace().n ? key.flatMap((v) => [v, v]) : key) : null,
    });
  }

  /** Illustrator's `img`. */
  private doImage(d: PsDict): void {
    const g = (k: string) => d.m.get(k);
    const W = num(g("W") ?? null) ?? 0;
    const H = num(g("H") ?? null) ?? 0;
    const bits = num(g("BC") ?? null) ?? 8;
    const dec = g("D");
    const comps = dec instanceof PsArr ? Math.max(1, dec.a.length >> 1) : 1;
    const ds = g("DS");
    const planes = ds instanceof PsArr && comps > 1 ? Math.max(1, ds.a.length) : 1;
    const mAttr = g("M");
    const topFirst = mAttr instanceof PsArr && mAttr.a.length >= 4 ? (num(mAttr.a[3]!) ?? -1) < 0 : true;
    // Here the CTM already maps the unit square; only the row order is the dictionary's.
    const matrix = new PsArr(topFirst ? [W, 0, 0, -H, 0, H] : [W, 0, 0, H, 0, 0]);
    const source = this.hiddenFilters.get("AGMIMG_fl") ?? new PsFile([{ name: "ASCII85Decode", params: {} }, { name: "RunLengthDecode", params: {} }]);
    this.paintImage({ w: W, h: H, bits, matrix, source, planes, space: { n: comps, toRgb: this.shadingColors(null) } });
  }

  /* ---------------------------------- colour ----------------------------- */

  private setColor(rgb: Rgb, cs: Gs["cs"]): void {
    this.gs.color = rgb;
    this.gs.cs = cs;
    this.gs.shade = null;
    this.gs.space = null;
    this.gs.spot = null;
    this.gs.layer = undefined;
  }

  /* ----------------------------------- ops ------------------------------- */

  private defineOps(): void {
    const S = this.systemdict.m;
    S.set("systemdict", this.systemdict);
    S.set("userdict", this.userdict);
    S.set("globaldict", this.userdict);
    S.set("statusdict", new PsDict());
    S.set("errordict", new PsDict());
    S.set("$error", new PsDict());
    S.set("true", true);
    S.set("false", false);
    S.set("null", null);
    S.set("languagelevel", 2);
    S.set("level2", true);
    S.set("product", new PsStr("Sketchor"));
    S.set("version", new PsStr("3010"));
    S.set("revision", 1);

    // --- stack
    this.op("pop", () => void this.pop());
    this.op("exch", () => {
      const b = this.pop();
      const a = this.pop();
      this.push(b);
      this.push(a);
    });
    this.op("dup", () => {
      const a = this.pop();
      this.push(a);
      this.push(a);
    });
    this.op("copy", () => {
      const top = this.pop();
      if (typeof top === "number") {
        const n = top;
        if (n < 0 || n > this.ostack.length) throw new PsError("rangecheck");
        this.ostack.push(...this.ostack.slice(this.ostack.length - n));
      } else if (top instanceof PsArr) {
        const src = this.popArr();
        top.a.splice(0, src.a.length, ...src.a);
        this.push(new PsArr(top.a.slice(0, src.a.length), top.exec));
      } else throw new PsError("typecheck");
    });
    this.op("index", () => {
      const n = this.popNum();
      const v = this.ostack[this.ostack.length - 1 - n];
      if (n < 0 || v === undefined) throw new PsError("rangecheck");
      this.push(v);
    });
    this.op("roll", () => {
      const j = this.popNum();
      const n = this.popNum();
      if (n < 0 || n > this.ostack.length) throw new PsError("rangecheck");
      if (n === 0) return;
      const part = this.ostack.splice(this.ostack.length - n, n);
      const sh = ((j % n) + n) % n;
      this.ostack.push(...part.slice(n - sh), ...part.slice(0, n - sh));
    });
    this.op("clear", () => void (this.ostack.length = 0));
    this.op("count", () => this.push(this.ostack.length));
    this.op("mark", () => this.push(MARK));
    this.op("[", () => this.push(MARK));
    this.op("<<", () => this.push(MARK));
    const toMark = (): V[] => {
      const i = this.ostack.lastIndexOf(MARK);
      if (i < 0) throw new PsError("unmatchedmark");
      return this.ostack.splice(i).slice(1);
    };
    this.op("]", () => this.push(new PsArr(toMark())));
    this.op(">>", () => {
      const items = toMark();
      const d = new PsDict();
      for (let i = 0; i + 1 < items.length; i += 2) d.m.set(this.keyOf(items[i]), items[i + 1]);
      this.push(d);
    });
    this.op("cleartomark", () => void toMark());
    this.op("counttomark", () => {
      const i = this.ostack.lastIndexOf(MARK);
      if (i < 0) throw new PsError("unmatchedmark");
      this.push(this.ostack.length - 1 - i);
    });
    this.op("pdfmark", () => {
      if (this.ostack.includes(MARK)) toMark();
    });

    // --- arithmetic
    const bin = (name: string, f: (a: number, b: number) => number) =>
      this.op(name, () => {
        const b = this.popNum();
        const a = this.popNum();
        this.push(f(a, b));
      });
    const un = (name: string, f: (a: number) => number) => this.op(name, () => this.push(f(this.popNum())));
    bin("add", (a, b) => a + b);
    bin("sub", (a, b) => a - b);
    bin("mul", (a, b) => a * b);
    bin("div", (a, b) => (b === 0 ? NaN : a / b));
    bin("idiv", (a, b) => (b === 0 ? NaN : Math.trunc(a / b)));
    bin("mod", (a, b) => (b === 0 ? NaN : a % b));
    bin("exp", (a, b) => Math.pow(a, b));
    bin("atan", (a, b) => {
      const d = (Math.atan2(a, b) * 180) / Math.PI;
      return d < 0 ? d + 360 : d;
    });
    bin("max", Math.max);
    bin("min", Math.min);
    bin("bitshift", (a, s) => (s >= 0 ? a << s : a >> -s));
    un("neg", (a) => -a);
    un("abs", Math.abs);
    un("sqrt", Math.sqrt);
    un("ln", Math.log);
    un("log", Math.log10);
    un("sin", (a) => Math.sin((a * Math.PI) / 180));
    un("cos", (a) => Math.cos((a * Math.PI) / 180));
    un("ceiling", Math.ceil);
    un("floor", Math.floor);
    un("round", (a) => Math.floor(a + 0.5));
    un("truncate", Math.trunc);
    un("cvi", Math.trunc);
    un("cvr", (a) => a);
    this.op("rand", () => this.push(Math.floor(Math.random() * 2147483647)));
    this.op("srand", () => void this.pop());
    this.op("realtime", () => this.push(0));
    this.op("usertime", () => this.push(0));

    // --- relational / logic
    const eq = (a: V, b: V): boolean => {
      if (typeof a === "number" && typeof b === "number") return a === b;
      const sa = a instanceof PsName || a instanceof PsStr ? a.s : undefined;
      const sb = b instanceof PsName || b instanceof PsStr ? b.s : undefined;
      if (sa !== undefined && sb !== undefined) return sa === sb;
      return a === b;
    };
    this.op("eq", () => {
      const b = this.pop();
      this.push(eq(this.pop(), b));
    });
    this.op("ne", () => {
      const b = this.pop();
      this.push(!eq(this.pop(), b));
    });
    const cmp = (name: string, f: (c: number) => boolean) =>
      this.op(name, () => {
        const b = this.pop();
        const a = this.pop();
        if (typeof a === "number" && typeof b === "number") this.push(f(a - b));
        else if (a instanceof PsStr && b instanceof PsStr) this.push(f(a.s < b.s ? -1 : a.s > b.s ? 1 : 0));
        else throw new PsError("typecheck");
      });
    cmp("gt", (c) => c > 0);
    cmp("ge", (c) => c >= 0);
    cmp("lt", (c) => c < 0);
    cmp("le", (c) => c <= 0);
    const logic = (name: string, fb: (a: boolean, b: boolean) => boolean, fi: (a: number, b: number) => number) =>
      this.op(name, () => {
        const b = this.pop();
        const a = this.pop();
        if (typeof a === "boolean" && typeof b === "boolean") this.push(fb(a, b));
        else if (typeof a === "number" && typeof b === "number") this.push(fi(a, b));
        else throw new PsError("typecheck");
      });
    logic("and", (a, b) => a && b, (a, b) => a & b);
    logic("or", (a, b) => a || b, (a, b) => a | b);
    logic("xor", (a, b) => a !== b, (a, b) => a ^ b);
    this.op("not", () => {
      const a = this.pop();
      if (typeof a === "boolean") this.push(!a);
      else if (typeof a === "number") this.push(~a);
      else throw new PsError("typecheck");
    });

    // --- control
    const runP = (p: V): void => {
      if (p instanceof PsArr) this.runProc(p);
      else this.callValue(p);
    };
    this.op("if", () => {
      const p = this.pop();
      const c = this.pop();
      if (c === true) runP(p);
    });
    this.op("ifelse", () => {
      const f = this.pop();
      const t = this.pop();
      const c = this.pop();
      runP(c === true ? t : f);
    });
    this.op("exec", () => this.callValue(this.pop()));
    this.op("for", () => {
      const p = this.pop();
      const lim = this.popNum();
      const inc = this.popNum();
      const init = this.popNum();
      if (inc === 0) return;
      try {
        for (let i = init; inc > 0 ? i <= lim : i >= lim; i += inc) {
          this.tick();
          this.push(i);
          runP(p);
        }
      } catch (e) {
        if (!(e instanceof ExitSignal)) throw e;
      }
    });
    this.op("repeat", () => {
      const p = this.pop();
      const n = this.popNum();
      try {
        for (let i = 0; i < n; i++) {
          this.tick();
          runP(p);
        }
      } catch (e) {
        if (!(e instanceof ExitSignal)) throw e;
      }
    });
    this.op("loop", () => {
      const p = this.pop();
      try {
        for (;;) {
          this.tick();
          runP(p);
        }
      } catch (e) {
        if (!(e instanceof ExitSignal)) throw e;
      }
    });
    this.op("forall", () => {
      const p = this.pop();
      const c = this.pop();
      try {
        if (c instanceof PsArr) for (const v of c.a.slice()) { this.tick(); this.push(v); runP(p); }
        else if (c instanceof PsStr) for (let i = 0; i < c.s.length; i++) { this.push(c.s.charCodeAt(i)); runP(p); }
        else if (c instanceof PsDict) for (const [k, v] of [...c.m]) { this.push(new PsName(k, true)); this.push(v); runP(p); }
      } catch (e) {
        if (!(e instanceof ExitSignal)) throw e;
      }
    });
    this.op("exit", () => {
      throw new ExitSignal();
    });
    this.op("stop", () => {
      throw new StopSignal();
    });
    this.op("stopped", () => {
      const p = this.pop();
      const depth = this.depth;
      try {
        runP(p);
        this.push(false);
      } catch (e) {
        if (e instanceof StopSignal || e instanceof PsError) {
          this.depth = depth;
          this.push(true);
        } else throw e;
      }
    });
    this.op("quit", () => {
      throw new Halt();
    });
    this.op("bind", () => {});
    for (const n of ["readonly", "executeonly", "noaccess", "makereadonlyarray", "currentpacking", "setpacking"]) this.op(n, () => {});
    this.op("currentpacking", () => this.push(false));
    this.op("setpacking", () => void this.pop());
    this.op("cvx", () => {
      const v = this.pop();
      this.push(v instanceof PsArr ? new PsArr(v.a, true) : v instanceof PsName ? new PsName(v.s, false) : v);
    });
    this.op("cvlit", () => {
      const v = this.pop();
      this.push(v instanceof PsArr ? new PsArr(v.a, false) : v instanceof PsName ? new PsName(v.s, true) : v);
    });
    this.op("xcheck", () => {
      const v = this.pop();
      this.push((v instanceof PsArr && v.exec) || (v instanceof PsName && !v.lit) || v instanceof PsOp);
    });
    this.op("type", () => {
      const v = this.pop();
      const t =
        typeof v === "number" ? (Number.isInteger(v) ? "integertype" : "realtype") : typeof v === "boolean" ? "booleantype" : v === null ? "nulltype" : v instanceof PsName ? "nametype" : v instanceof PsStr ? "stringtype" : v instanceof PsArr ? "arraytype" : v instanceof PsDict ? "dicttype" : v instanceof PsOp ? "operatortype" : v instanceof PsFile ? "filetype" : v instanceof PsSave ? "savetype" : "marktype";
      this.push(new PsName(t, false));
    });
    this.op("cvn", () => {
      const v = this.pop();
      this.push(new PsName(v instanceof PsStr ? v.s : String(v), true));
    });
    this.op("cvs", () => {
      const buf = this.pop();
      const v = this.pop();
      const s = v instanceof PsName || v instanceof PsStr ? v.s : typeof v === "number" ? String(v) : typeof v === "boolean" ? String(v) : "--nostringval--";
      if (buf instanceof PsStr) buf.s = s + buf.s.slice(s.length);
      this.push(new PsStr(s));
    });

    // --- dictionaries / arrays / strings
    this.op("dict", () => {
      this.pop();
      this.push(new PsDict());
    });
    this.op("begin", () => {
      const d = this.pop();
      if (!(d instanceof PsDict)) throw new PsError("typecheck");
      this.dstack.push(d);
    });
    this.op("end", () => {
      if (this.dstack.length > 2) this.dstack.pop();
    });
    this.op("currentdict", () => this.push(this.dstack[this.dstack.length - 1]));
    this.op("countdictstack", () => this.push(this.dstack.length));
    this.op("def", () => {
      const v = this.pop();
      const k = this.pop();
      this.dstack[this.dstack.length - 1].m.set(this.keyOf(k), v);
    });
    this.op("load", () => {
      const k = this.keyOf(this.pop());
      const v = this.lookup(k);
      if (v === undefined) throw new PsError("undefined");
      this.push(v);
    });
    this.op("store", () => {
      const v = this.pop();
      const k = this.keyOf(this.pop());
      for (let i = this.dstack.length - 1; i >= 0; i--) {
        if (this.dstack[i].m.has(k)) {
          this.dstack[i].m.set(k, v);
          return;
        }
      }
      this.dstack[this.dstack.length - 1].m.set(k, v);
    });
    this.op("where", () => {
      const k = this.keyOf(this.pop());
      for (let i = this.dstack.length - 1; i >= 0; i--) {
        if (this.dstack[i].m.has(k)) {
          this.push(this.dstack[i]);
          this.push(true);
          return;
        }
      }
      this.push(false);
    });
    this.op("known", () => {
      const k = this.keyOf(this.pop());
      const d = this.pop();
      this.push(d instanceof PsDict && d.m.has(k));
    });
    this.op("undef", () => {
      const k = this.keyOf(this.pop());
      const d = this.pop();
      if (d instanceof PsDict) d.m.delete(k);
    });
    this.op("array", () => {
      const n = this.popNum();
      if (n < 0 || n > 10_000_000) throw new PsError("rangecheck");
      this.push(new PsArr(new Array<V>(n).fill(null)));
    });
    this.op("string", () => {
      const n = this.popNum();
      if (n < 0 || n > 10_000_000) throw new PsError("rangecheck");
      this.push(new PsStr("\0".repeat(n)));
    });
    this.op("length", () => {
      const v = this.pop();
      this.push(v instanceof PsArr ? v.a.length : v instanceof PsStr ? v.s.length : v instanceof PsName ? v.s.length : v instanceof PsDict ? v.m.size : 0);
    });
    this.op("get", () => {
      const k = this.pop();
      const c = this.pop();
      if (c instanceof PsArr && typeof k === "number") {
        const v = c.a[k];
        if (v === undefined) throw new PsError("rangecheck");
        this.push(v);
      } else if (c instanceof PsStr && typeof k === "number") {
        if (k < 0 || k >= c.s.length) throw new PsError("rangecheck");
        this.push(c.s.charCodeAt(k));
      } else if (c instanceof PsDict) {
        const v = c.m.get(this.keyOf(k));
        if (v === undefined) throw new PsError("undefined");
        this.push(v);
      } else throw new PsError("typecheck");
    });
    this.op("put", () => {
      const v = this.pop();
      const k = this.pop();
      const c = this.pop();
      if (c instanceof PsArr && typeof k === "number") c.a[k] = v;
      else if (c instanceof PsStr && typeof k === "number" && typeof v === "number") c.s = c.s.slice(0, k) + String.fromCharCode(v) + c.s.slice(k + 1);
      else if (c instanceof PsDict) c.m.set(this.keyOf(k), v);
    });
    this.op("getinterval", () => {
      const n = this.popNum();
      const i = this.popNum();
      const c = this.pop();
      if (c instanceof PsArr) this.push(new PsArr(c.a.slice(i, i + n), c.exec));
      else if (c instanceof PsStr) this.push(new PsStr(c.s.slice(i, i + n)));
      else throw new PsError("typecheck");
    });
    this.op("putinterval", () => {
      const src = this.pop();
      const i = this.popNum();
      const dst = this.pop();
      if (dst instanceof PsArr && src instanceof PsArr) dst.a.splice(i, src.a.length, ...src.a);
      else if (dst instanceof PsStr && src instanceof PsStr) dst.s = dst.s.slice(0, i) + src.s + dst.s.slice(i + src.s.length);
    });
    this.op("aload", () => {
      const a = this.popArr();
      for (const v of a.a) this.push(v);
      this.push(a);
    });
    this.op("astore", () => {
      const a = this.popArr();
      for (let i = a.a.length - 1; i >= 0; i--) a.a[i] = this.pop();
      this.push(a);
    });

    // --- misc no-ops / environment
    this.op("save", () => this.push(new PsSave(cloneGs(this.gs), this.gstack.length, this.markPath())));
    this.op("restore", () => {
      const s = this.pop();
      if (s instanceof PsSave) {
        this.gs = cloneGs(s.gs);
        this.restorePath(s.path);
        this.gstack.length = Math.min(this.gstack.length, s.depth);
      }
    });
    this.op("currentglobal", () => this.push(false));
    this.op("setglobal", () => void this.pop());
    this.op("vmstatus", () => (this.push(0), this.push(1e7), this.push(1e8)));
    this.op("currentfile", () => this.push(new PsFile()));
    this.op("flush", () => {});
    this.op("flushfile", () => void this.pop());
    this.op("closefile", () => void this.pop());
    this.op("print", () => void this.pop());
    this.op("=", () => void this.pop());
    this.op("==", () => void this.pop());
    this.op("pstack", () => {});
    this.op("showpage", () => {
      throw new Halt();
    });
    this.op("copypage", () => {});
    this.op("erasepage", () => {});
    this.op("initclip", () => {
      this.gs.clip = null;
    });
    this.op("flattenpath", () => {});
    this.op("readline", () => {
      const buf = this.pop();
      const f = this.pop();
      if (!(buf instanceof PsStr) || !(f instanceof PsFile)) throw new PsError("typecheck");
      const sc = this.scanner;
      if (sc.p >= sc.end) {
        this.push(new PsStr(""));
        this.push(false);
        return;
      }
      let q = sc.p;
      while (q < sc.end && this.bytes[q] !== 10 && this.bytes[q] !== 13) q++;
      const line = latin(this.bytes, sc.p, Math.min(q, sc.p + buf.s.length));
      if (this.bytes[q] === 13 && this.bytes[q + 1] === 10) q++;
      sc.p = Math.min(sc.end, q + 1);
      this.push(new PsStr(line));
      this.push(true);
    });
    this.op("readstring", () => {
      const buf = this.pop();
      this.pop();
      if (!(buf instanceof PsStr)) throw new PsError("typecheck");
      this.push(new PsStr(buf.s));
      this.push(false);
    });
    this.op("eexec", () => {
      this.pop();
      const sc = this.scanner;
      const e = indexOfStr(this.bytes, "cleartomark", sc.p, sc.end);
      const body = this.bytes.subarray(sc.p, e < 0 ? sc.end : e);
      sc.p = e < 0 ? sc.end : e + 11;
      this.ops += body.length >> 3;
      // The clear part left the font dictionary on the stack (or still open); the encrypted part would define it.
      const top = this.ostack[this.ostack.length - 1];
      const open = this.dstack[this.dstack.length - 1]!;
      const d = top instanceof PsDict ? (this.ostack.pop() as PsDict) : open;
      const name = d.m.get("FontName");
      const parts = parsePrivate(decryptEexec(body));
      if (!parts.chars.size || !(name instanceof PsName)) return this.unknown("eexec (embedded font data skipped)");
      d.m.set(GLYPHS, new PsGlyphs(type1Program(type1Font(parts))));
      this.defineFont(name.s, d);
    });
    for (const [n, c] of Object.entries({
      setlinecap: 1, setlinejoin: 1, setmiterlimit: 1, setflat: 1, setstrokeadjust: 1, setoverprint: 1, setsmoothness: 1, setscreen: 3,
      setcolorscreen: 12, sethalftone: 1, settransfer: 1, setcolortransfer: 4, setblackgeneration: 1, setundercolorremoval: 1,
      setcolorrendering: 1, setpagedevice: 1, setuserparams: 1, setsystemparams: 1, setdevparams: 2, setcachelimit: 1,
    })) {
      this.op(n, () => {
        for (let i = 0; i < c; i++) this.pop();
      });
    }
    this.alias("lc", "setlinecap");
    this.alias("lj", "setlinejoin");
    this.alias("ml", "setmiterlimit");
    this.alias("sadj", "setstrokeadjust");
    this.alias("sop", "setoverprint");

    // --- matrices / CTM
    const getM = matOf;
    const setM = (a: PsArr, m: Mat): void => void (a.a = [...m]);
    this.op("matrix", () => this.push(new PsArr([1, 0, 0, 1, 0, 0])));
    this.op("identmatrix", () => {
      const a = this.popArr();
      setM(a, IDENT);
      this.push(a);
    });
    this.op("concat", () => {
      const m = getM(this.popArr());
      this.gs.ctm = mmul(m, this.gs.ctm);
    });
    this.alias("ct", "concat");
    this.op("concatmatrix", () => {
      const c = this.popArr();
      const b = getM(this.popArr());
      const a = getM(this.popArr());
      setM(c, mmul(a, b));
      this.push(c);
    });
    this.op("currentmatrix", () => {
      const a = this.popArr();
      setM(a, this.gs.ctm);
      this.push(a);
    });
    this.op("defaultmatrix", () => {
      const a = this.popArr();
      setM(a, IDENT);
      this.push(a);
    });
    this.op("setmatrix", () => {
      this.gs.ctm = getM(this.popArr());
    });
    this.op("initmatrix", () => {
      this.gs.ctm = [...IDENT] as Mat;
    });
    this.op("invertmatrix", () => {
      const dst = this.popArr();
      const m = minv(getM(this.popArr())) ?? IDENT;
      setM(dst, m);
      this.push(dst);
    });
    this.op("translate", () => {
      const top = this.ostack[this.ostack.length - 1];
      if (top instanceof PsArr) {
        const m = this.popArr();
        const [ty, tx] = [this.popNum(), this.popNum()];
        setM(m, [1, 0, 0, 1, tx, ty]);
        this.push(m);
        return;
      }
      const ty = this.popNum();
      const tx = this.popNum();
      this.gs.ctm = mmul([1, 0, 0, 1, tx, ty], this.gs.ctm);
    });
    this.op("scale", () => {
      const top = this.ostack[this.ostack.length - 1];
      if (top instanceof PsArr) {
        const m = this.popArr();
        const [sy, sx] = [this.popNum(), this.popNum()];
        setM(m, [sx, 0, 0, sy, 0, 0]);
        this.push(m);
        return;
      }
      const sy = this.popNum();
      const sx = this.popNum();
      this.gs.ctm = mmul([sx, 0, 0, sy, 0, 0], this.gs.ctm);
    });
    this.op("rotate", () => {
      const a = (this.popNum() * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      this.gs.ctm = mmul([c, s, -s, c, 0, 0], this.gs.ctm);
    });
    this.op("transform", () => {
      const y = this.popNum();
      const x = this.popNum();
      const [a, b] = this.userToDev(x, y);
      this.push(a);
      this.push(b);
    });
    this.op("itransform", () => {
      const y = this.popNum();
      const x = this.popNum();
      const inv = minv(this.gs.ctm);
      const [a, b] = inv ? mapPt(inv, x, y) : [x, y];
      this.push(a);
      this.push(b);
    });
    this.op("dtransform", () => {
      const y = this.popNum();
      const x = this.popNum();
      const m = this.gs.ctm;
      this.push(m[0] * x + m[2] * y);
      this.push(m[1] * x + m[3] * y);
    });
    this.op("idtransform", () => {
      const y = this.popNum();
      const x = this.popNum();
      const inv = minv(this.gs.ctm);
      this.push(inv ? inv[0] * x + inv[2] * y : x);
      this.push(inv ? inv[1] * x + inv[3] * y : y);
    });

    // --- graphics state
    this.op("gsave", () => {
      if (this.gstack.length < 1000) this.gstack.push({ gs: cloneGs(this.gs), path: this.markPath() });
    });
    this.op("grestore", () => {
      const g = this.gstack.pop();
      if (!g) return;
      this.gs = g.gs;
      this.restorePath(g.path);
    });
    this.op("grestoreall", () => {
      const g = this.gstack[0];
      if (g) {
        this.gs = g.gs;
        this.restorePath(g.path);
      }
      this.gstack.length = 0;
    });
    this.op("initgraphics", () => {
      this.gs = newGs();
      this.newPath();
    });
    this.op("setlinewidth", () => {
      this.gs.lw = Math.abs(this.popNum());
    });
    this.alias("lw", "setlinewidth");
    this.op("currentlinewidth", () => this.push(this.gs.lw));
    this.op("setdash", () => {
      this.popNum();
      const a = this.popArr();
      this.gs.dash = a.a.map((v) => (typeof v === "number" ? v : 0));
    });
    this.alias("dsh", "setdash");
    this.op("setgray", () => {
      const g = this.popNum();
      this.setColor([g, g, g], "gray");
    });
    this.alias("gry", "setgray");
    this.op("setrgbcolor", () => {
      const [r, g, b] = this.popNums(3);
      this.setColor([r, g, b], "rgb");
    });
    this.alias("rgb", "setrgbcolor");
    this.op("setcmykcolor", () => {
      const [c, m, y, k] = this.popNums(4);
      this.setColor(cmykToRgb(c, m, y, k), "cmyk");
    });
    this.alias("cmyk", "setcmykcolor");
    this.op("sethsbcolor", () => {
      const [h, s, b] = this.popNums(3);
      this.setColor(hsbToRgb(h, s, b), "rgb");
    });
    this.op("setcolorspace", () => {
      const cs = this.pop();
      const n = cs instanceof PsName ? cs.s : cs instanceof PsArr && cs.a[0] instanceof PsName ? cs.a[0].s : "";
      this.gs.shade = null;
      this.gs.cs = /CMYK/.test(n) ? "cmyk" : /RGB/.test(n) ? "rgb" : /Gray/.test(n) ? "gray" : "other";
      this.gs.space = cs;
      this.gs.color = [0, 0, 0];
    });
    this.op("setcolor", () => {
      const c = this.gs.cs;
      if (c === "other" && this.gs.space instanceof PsArr) {
        const space = this.gs.space;
        const s = this.sampleSpace();
        this.setColor(s.toRgb(this.popNums(s.n)), "other");
        this.gs.space = space;
        return;
      }
      if (c === "cmyk") {
        const [a, b, d, e] = this.popNums(4);
        this.setColor(cmykToRgb(a, b, d, e), "cmyk");
      } else if (c === "rgb") {
        const [a, b, d] = this.popNums(3);
        this.setColor([a, b, d], "rgb");
      } else {
        const g = this.popNum();
        this.setColor([g, g, g], "gray");
      }
    });
    this.op("currentgray", () => this.push(this.gs.color[0]));
    this.op("currentrgbcolor", () => this.gs.color.forEach((v) => this.push(v)));
    // AGM resource plumbing for the (skipped) colour-space prolog
    this.op("add_res", () => {
      const cat = this.keyOf(this.pop());
      const v = this.pop();
      const k = this.keyOf(this.pop());
      this.resources.set(cat + "/" + k, v);
    });
    this.op("get_res", () => {
      const cat = this.keyOf(this.pop());
      const k = this.keyOf(this.pop());
      this.push(this.resources.get(cat + "/" + k) ?? null);
    });
    this.op("get_csa_by_name", () => {
      const k = this.keyOf(this.pop());
      this.push(this.resources.get("CSA/" + k) ?? null);
    });
    this.op("del_res", () => void this.pop());
    this.op("sepcs", () => {
      const d = this.pop();
      this.pop();
      if (d instanceof PsDict) {
        const nm = d.m.get("Name");
        const comps = d.m.get("Components");
        this.gs.spot = {
          name: nm instanceof PsStr ? nm.s : nm instanceof PsName ? nm.s : "",
          comps: comps instanceof PsArr ? comps.a.map((v) => (typeof v === "number" ? v : 0)) : [0, 0, 0, 1],
        };
      }
    });
    this.op("sep", () => {
      const tint = this.popNum();
      const sp = this.gs.spot;
      if (!sp) return;
      const c = sp.comps.map((v) => v * tint);
      this.gs.shade = null;
      this.gs.color = c.length >= 4 ? cmykToRgb(c[0], c[1], c[2], c[3]) : [1 - tint, 1 - tint, 1 - tint];
      this.gs.cs = "cmyk";
      const nm = sp.name.trim();
      this.gs.layer = nm && !/^(all|none|black|cyan|magenta|yellow)$/i.test(nm) ? nm : undefined;
    });
    this.op("add_csa", () => {
      const v = this.pop();
      this.resources.set("CSA/" + this.keyOf(this.pop()), v);
    });
    this.op("add_csd", () => {
      const v = this.pop();
      this.resources.set("CSD/" + this.keyOf(this.pop()), v);
    });
    this.op("get_csd", () => this.push(this.resources.get("CSD/" + this.keyOf(this.pop())) ?? null));
    this.op("get_csa", () => this.push(this.resources.get("CSA/" + this.keyOf(this.pop())) ?? null));
    this.op("ct_VMDictPut", () => {
      this.pop();
      this.pop();
    });
    this.alias("rp", "repeat");
    this.op("ddf", () => {
      const v = this.pop();
      const k = this.pop();
      if (v instanceof PsFile && (k instanceof PsName || k instanceof PsStr)) this.hiddenFilters.set(k.s, v);
    });
    this.op("filter", () => {
      const nm = this.pop();
      if (!(nm instanceof PsName)) throw new PsError("typecheck");
      if (nm.s === "SubFileDecode") {
        this.pop();
        this.pop();
      }
      let src = this.pop();
      const params: FilterParams = {};
      if (src instanceof PsDict && nm.s !== "SubFileDecode") {
        for (const k of ["Predictor", "Colors", "BitsPerComponent", "Columns", "EarlyChange"] as const) {
          const v = src.m.get(k);
          if (typeof v === "number") params[k] = v;
        }
        src = this.pop();
      }
      const from = src instanceof PsFile ? src : new PsFile([], src instanceof PsStr ? src : null);
      this.push(nm.s === "SubFileDecode" || from.filters.length > 16 ? from : new PsFile([...from.filters, { name: nm.s, params }], from.text));
    });
    this.alias("fl", "filter");
    this.alias("cf", "currentfile");
    this.op("img", () => {
      const d = this.pop();
      if (d instanceof PsDict) this.doImage(d);
    });
    for (const n of ["snap_to_device", "gx", "nf_dummy"]) this.op(n, () => {});
    // The page's save / restore: a clip set between them must not outlive it.
    this.op("pgsv", () => {
      if (this.pageSaves.length < 100) this.pageSaves.push(new PsSave(cloneGs(this.gs), this.gstack.length, this.markPath()));
    });
    this.op("pgrs", () => {
      const s = this.pageSaves.pop();
      if (!s) return;
      this.gs = s.gs;
      this.restorePath(s.path);
      this.gstack.length = Math.min(this.gstack.length, s.depth);
    });
    this.op("gx", () => {
      this.pop();
      this.pop();
    });

    // --- paths
    this.op("newpath", () => this.newPath());
    this.alias("np", "newpath");
    this.op("moveto", () => {
      const [x, y] = this.popNums(2);
      const [dx, dy] = this.userToDev(x, y);
      this.moveTo(dx, dy);
    });
    this.alias("mo", "moveto");
    this.op("lineto", () => {
      const [x, y] = this.popNums(2);
      const [dx, dy] = this.userToDev(x, y);
      this.lineTo(dx, dy);
    });
    this.alias("li", "lineto");
    this.op("curveto", () => {
      const [a, b, c, d, e, f] = this.popNums(6);
      const p1 = this.userToDev(a, b);
      const p2 = this.userToDev(c, d);
      const p3 = this.userToDev(e, f);
      this.curveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
    });
    this.alias("cv", "curveto");
    const rel = (dx: number, dy: number): [number, number] => {
      if (!this.pt) throw new PsError("nocurrentpoint");
      const m = this.gs.ctm;
      return [this.pt.x + m[0] * dx + m[2] * dy, this.pt.y + m[1] * dx + m[3] * dy];
    };
    this.op("rmoveto", () => {
      const [x, y] = this.popNums(2);
      const [a, b] = rel(x, y);
      this.moveTo(a, b);
    });
    this.op("rlineto", () => {
      const [x, y] = this.popNums(2);
      const [a, b] = rel(x, y);
      this.lineTo(a, b);
    });
    this.op("rcurveto", () => {
      const v = this.popNums(6);
      const p1 = rel(v[0], v[1]);
      const p2 = rel(v[2], v[3]);
      const p3 = rel(v[4], v[5]);
      this.curveTo(p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]);
    });
    this.op("closepath", () => this.closePath());
    this.alias("cp", "closepath");
    this.op("currentpoint", () => {
      if (!this.pt) throw new PsError("nocurrentpoint");
      const inv = minv(this.gs.ctm);
      const [x, y] = inv ? mapPt(inv, this.pt.x, this.pt.y) : [this.pt.x, this.pt.y];
      this.push(x);
      this.push(y);
    });
    this.op("arc", () => {
      const [x, y, r, a1, a2] = this.popNums(5);
      this.arc(x, y, r, a1, a2, true);
    });
    this.op("arcn", () => {
      const [x, y, r, a1, a2] = this.popNums(5);
      this.arc(x, y, r, a1, a2, false);
    });
    const rectPath = (x: number, y: number, w: number, h: number): void => {
      this.newPath();
      const p = [this.userToDev(x, y), this.userToDev(x + w, y), this.userToDev(x + w, y + h), this.userToDev(x, y + h)];
      this.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < 4; i++) this.lineTo(p[i][0], p[i][1]);
      this.closePath();
    };
    this.op("rectfill", () => {
      const [x, y, w, h] = this.popNums(4);
      rectPath(x, y, w, h);
      this.doFill();
    });
    this.op("rectstroke", () => {
      const [x, y, w, h] = this.popNums(4);
      rectPath(x, y, w, h);
      this.doStroke();
    });
    this.op("rectclip", () => {
      const [x, y, w, h] = this.popNums(4);
      rectPath(x, y, w, h);
      this.recordClip();
      this.newPath();
    });
    this.op("fill", () => this.doFill());
    this.alias("f", "fill");
    this.op("eofill", () => this.doFill());
    this.alias("ef", "eofill");
    this.op("stroke", () => this.doStroke());
    this.alias("@", "stroke");
    this.op("clip", () => this.recordClip());
    this.op("eoclip", () => this.recordClip(true));
    this.op("clp", () => {
      this.recordClip();
      this.newPath();
    });
    this.op("eclp", () => {
      this.recordClip(true);
      this.newPath();
    });
    this.op("nclp", () => {
      this.recordClip();
      this.newPath();
    });
    this.op("shfill", () => this.shadingFill(this.pop()));
    this.op("makepattern", () => {
      const m = getM(this.popArr());
      const d = this.pop();
      if (!(d instanceof PsDict)) throw new PsError("typecheck");
      const made = new PsDict();
      made.m = new Map(d.m);
      made.m.set("__toPage", new PsArr([...mmul(m, this.gs.ctm)]));
      this.push(made);
    });
    this.op("setpattern", () => {
      const d = this.pop();
      if (!(d instanceof PsDict)) throw new PsError("typecheck");
      const sh = d.m.get("Shading");
      const at = d.m.get("__toPage");
      const shade = sh instanceof PsDict && at instanceof PsArr ? this.shading(sh, getM(at)) : null;
      if (!shade) return this.unknown("setpattern (only gradient patterns are imported)");
      this.setColor(averageColor(shade), "other");
      this.gs.shade = shade;
    });
    const sampled = (stencil: boolean) => () => {
      if (this.ostack[this.ostack.length - 1] instanceof PsDict) return this.imageDict(this.pop() as PsDict, stencil);
      const source = this.pop();
      const matrix = this.popArr();
      const depth = this.pop();
      const [w, h] = this.popNums(2);
      if (stencil) this.paintImage({ w, h, bits: 1, matrix, source, stencil, decode: depth === true ? [1, 0] : [0, 1] });
      else this.paintImage({ w, h, bits: num(depth) ?? 8, matrix, source, space: { n: 1, toRgb: this.shadingColors(null) } });
    };
    this.op("image", sampled(false));
    this.op("imagemask", sampled(true));
    this.op("colorimage", () => {
      const n = this.popNum();
      const several = this.pop() === true;
      if (![1, 3, 4].includes(n)) throw new PsError("rangecheck");
      const sources = Array.from({ length: several ? n : 1 }, () => this.pop());
      const matrix = this.popArr();
      const [w, h, bits] = this.popNums(3);
      if (several && !sources.every((v) => v instanceof PsArr && v.exec)) return this.unknown("image (several data sources)");
      this.paintImage({ w, h, bits, matrix, source: sources[sources.length - 1]!, planes: sources.length, space: { n, toRgb: this.shadingColors(null) } });
    });

    // --- text
    S.set("StandardEncoding", new PsArr(Array.from({ length: 256 }, (_, c) => new PsName(standardEncodingName(c) || ".notdef", true))));
    S.set("ISOLatin1Encoding", new PsArr(Array.from({ length: 256 }, (_, c) => new PsName(isoLatin1Name(c) || ".notdef", true))));
    this.op("findfont", () => this.push(this.findFont(this.pop())));
    this.op("findresource", () => {
      const category = this.pop();
      const k = this.pop();
      this.push(category instanceof PsName && /^(CID)?Font$/.test(category.s) ? this.findFont(k) : new PsDict());
    });
    const placed = (f: V, m: Mat): V => {
      if (!(f instanceof PsDict)) return f;
      const was = f.m.get("__matrix");
      const d = new PsDict();
      d.m = new Map(f.m);
      d.m.set("__matrix", new PsArr([...mmul(was instanceof PsArr ? getM(was) : IDENT, m)]));
      return d;
    };
    this.op("scalefont", () => {
      const s = this.popNum();
      this.push(placed(this.pop(), [s, 0, 0, s, 0, 0]));
    });
    this.op("makefont", () => {
      const m = getM(this.popArr());
      this.push(placed(this.pop(), m));
    });
    this.op("setfont", () => {
      const f = this.pop();
      if (!(f instanceof PsDict)) return;
      const m = f.m.get("__matrix");
      this.gs.fontMatrix = m instanceof PsArr ? getM(m) : [10, 0, 0, 10, 0, 0];
      this.gs.font = this.glyphSource(f);
    });
    this.op("selectfont", () => {
      const sz = this.pop();
      this.gs.font = this.glyphSource(this.findFont(this.pop()));
      if (typeof sz === "number") this.gs.fontMatrix = [sz, 0, 0, sz, 0, 0];
      else if (sz instanceof PsArr) this.gs.fontMatrix = getM(sz);
    });
    this.op("definefont", () => {
      const f = this.pop();
      const k = this.pop();
      if (f instanceof PsDict && (k instanceof PsName || k instanceof PsStr)) this.defineFont(k.s, f);
      this.push(f);
    });
    // A CID font with a CMap: every CMap is taken for Identity, which is what programs embed.
    this.op("composefont", () => {
      const parts = this.popArr();
      this.pop();
      const k = this.pop();
      const base = parts.a[0] ?? null;
      const d = base instanceof PsDict ? base : this.findFont(base);
      if (k instanceof PsName) this.defineFont(k.s, d);
      this.push(d);
    });
    // A CFF font set: "/Name length StartData" and that many bytes.
    this.op("StartData", () => {
      const n = this.popNum();
      const k = this.pop();
      const sc = this.scanner;
      const from = Math.min(sc.end, sc.p + 1);
      const to = Math.min(sc.end, from + Math.max(0, n));
      sc.p = to;
      this.ops += (to - from) >> 4;
      const cff = parseCff(this.bytes.subarray(from, to), 1000);
      if (!cff) return this.unknown("StartData (damaged font)");
      for (const name of [cff.name, k instanceof PsName ? k.s : ""]) {
        if (!name) continue;
        const d = new PsDict();
        d.m.set("FontName", new PsName(name, true));
        d.m.set(GLYPHS, new PsGlyphs(cffProgram(cff)));
        this.defineFont(name, d);
      }
    });
    this.op("msf", () => {
      const m = this.pop();
      const k = this.pop();
      this.gs.font = this.glyphSource(k instanceof PsDict ? k : k instanceof PsName ? this.fonts.get(k.s) : undefined);
      if (m instanceof PsArr) this.gs.fontMatrix = getM(m);
    });
    // Illustrator: "/New [encoding] /Font nf" is the font under a new name with its own encoding.
    this.op("nf", () => {
      const top = this.pop();
      const second = top instanceof PsArr ? top : this.pop();
      const third = this.pop();
      const [enc, base, made] = top instanceof PsArr ? [top, third, this.ostack[this.ostack.length - 1]] : [second, top, third];
      if (!(enc instanceof PsArr) || !(base instanceof PsName) || !(made instanceof PsName) || !this.fonts.has(base.s)) return;
      const d = this.findFont(base);
      d.m.set("Encoding", enc);
      this.defineFont(made.s, d);
    });
    const text = (v: V, space?: Parameters<Interp["showText"]>[1]) => {
      if (v instanceof PsStr) this.showText(v.s, space);
    };
    this.op("show", () => text(this.pop()));
    this.op("ashow", () => {
      const s = this.pop();
      const [dx, dy] = this.popNums(2);
      text(s, { dx, dy });
    });
    this.op("widthshow", () => {
      const s = this.pop();
      const [cx, cy, code] = this.popNums(3);
      text(s, { cx, cy, code });
    });
    this.op("awidthshow", () => {
      const s = this.pop();
      const [cx, cy, code, dx, dy] = this.popNums(5);
      text(s, { cx, cy, code, dx, dy });
    });
    for (const n of ["xshow", "yshow", "xyshow", "kshow"]) {
      this.op(n, () => {
        const by = this.pop();
        const s = this.pop();
        const w = by instanceof PsArr && !by.exec ? by.a.map((v) => num(v) ?? 0) : null;
        text(s, !w ? {} : n === "xshow" ? { xs: w } : n === "yshow" ? { ys: w } : { xs: w.filter((_, i) => i % 2 === 0), ys: w.filter((_, i) => i % 2 === 1) });
      });
    }
    this.op("sh", () => {
      // The AGM shorthand for `show`; a dictionary can only be a shading.
      if (this.ostack[this.ostack.length - 1] instanceof PsDict) this.shadingFill(this.pop());
      else text(this.pop());
    });
    this.alias("xsh", "xshow");
    this.alias("ysh", "yshow");
    this.alias("xysh", "xyshow");
    this.op("stringwidth", () => {
      const s = this.pop();
      const m = this.gs.fontMatrix;
      const font = this.gs.font;
      if (font && !font.cid && s instanceof PsStr) {
        this.ops += s.s.length;
        const w = Array.from(s.s).reduce((n, c) => n + (font.glyph(c.charCodeAt(0))?.advance ?? 0), 0) * font.matrix[0];
        this.push(w * m[0]);
        this.push(w * m[1]);
        return;
      }
      const w = (s instanceof PsStr ? s.s.length : 0) * Math.hypot(m[0], m[1]) * 0.5;
      this.push(w);
      this.push(0);
    });
    this.op("charpath", () => {
      this.pop();
      const s = this.pop();
      const drawn = s instanceof PsStr && this.pt && this.gs.font && this.showGlyphs(s.s, {}, (subs) => {
        this.path.push(...subs);
        this.cur = null;
      });
      if (!drawn) this.unknown("charpath (glyph outlines)");
    });
  }
}

export { MARK };
