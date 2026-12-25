/**
 * PDF content-stream interpreter (F-08): path construction and painting,
 * graphics state, colour, Form XObjects, optional-content layers and text
 * (as TEXT entities). Painting goes through the same `eps/paint.ts` the
 * PostScript importer uses, so a PDF and an EPS of the same artwork produce
 * the same entities. Pictures go through `image/place.ts` (a JPEG as it is),
 * tiling patterns through `tiling.ts`, and text without a Unicode mapping is
 * drawn with the outlines of its embedded font.
 *
 * Geometry is carried in page points with Y up (the CTM already contains the
 * page-box origin shift and /Rotate); `tf` only scales to millimetres. Hostile
 * input terminates: every operator ticks an op budget, q-nesting / Form
 * recursion / marked-content nesting are capped, operand stacks are capped, and
 * non-finite or absurd coordinates are rejected.
 */
import type { Entity, HatchEntity, HatchLoop, PatternFamily, TextEntity } from "../entities";
import { newEntityId } from "../entities";
import { nearestLinetype } from "../svgStyle";
import { cmykToRgb, isBlackRgb, rgbToCss, type Rgb } from "../eps/color";
import { loopsToFill, loopsToHatch, pureKind, subpathToEntities, subpathsToHatch, type PSeg, type SubPath } from "../eps/paint";
import { Clipper, rectSubPath, type Clip } from "../eps/clip";
import { averageColor, makeFunction, makeShading, placeShading, shadingLimits, shadingPaint, type DictView, type Shading } from "../eps/shading";
import { GlyphRun, glyphPaths } from "../eps/glyphs";
import { MAX_IMAGE_PIXELS } from "../image/codec";
import { jpegRaster, placeRaster, samplesToImage, unitBox, withSoftMask, type Raster } from "../image/place";
import type { PdfDoc, PageInfo } from "./doc";
import { loadFont, type GlyphDrawer, type PdfFont } from "./font";
import { cellAverage, cellBackground, latticeFamilies } from "./tiling";
import { Lexer, PdfCmd, PdfDict, PdfName, PdfRef, PdfStr, PdfStream, type PdfVal } from "./objects";

const K = 25.4 / 72;
const LIMIT = 1e9;

type Mat = [number, number, number, number, number, number];
const IDENT: Mat = [1, 0, 0, 1, 0, 0];
const mmul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[1] * n[2],
  m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2],
  m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4],
  m[4] * n[1] + m[5] * n[3] + n[5],
];
const mscale = (m: Mat): number => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const finiteMat = (m: number[]): boolean => m.length === 6 && m.every((v) => Number.isFinite(v) && Math.abs(v) < LIMIT);

class Halt {}
/** A pattern cell with more in it than a hatch could show. */
class CellTooBig {}
const MAX_CELL_ENTITIES = 1000;
/** All pictures of a page together, as the text they become in the drawing. */
const MAX_IMAGE_CHARS = 256 * 1024 * 1024;

/** A tiling pattern, once worked out: hatch lines, or just a colour. */
interface Tile {
  color: Rgb;
  lines?: { families: PatternFamily[]; background?: string; lineweight?: number };
}

interface ColorSpace {
  n: number;
  initial: Rgb;
  toRgb(c: number[]): Rgb;
  /** Work of one `toRgb` beyond a table lookup, charged to the op budget. */
  cost?: number;
  pattern?: boolean;
  /** Samples are table indexes. */
  indexed?: boolean;
  /** Pattern: the space of the colour an uncoloured pattern is painted in. */
  under?: ColorSpace;
}

/** Short keys of inline images. */
const INLINE_KEYS: Record<string, string> = { W: "Width", H: "Height", BPC: "BitsPerComponent", CS: "ColorSpace", D: "Decode", DP: "DecodeParms", F: "Filter", IM: "ImageMask", I: "Interpolate" };

const clamp01 = (v: number): number => (Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0);
const GRAY: ColorSpace = { n: 1, initial: [0, 0, 0], toRgb: (c) => [clamp01(c[0]), clamp01(c[0]), clamp01(c[0])] };
const RGB: ColorSpace = { n: 3, initial: [0, 0, 0], toRgb: (c) => [clamp01(c[0]), clamp01(c[1]), clamp01(c[2])] };
const CMYK: ColorSpace = { n: 4, initial: [0, 0, 0], toRgb: (c) => cmykToRgb(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]), clamp01(c[3])) };
const PATTERN: ColorSpace = { n: 0, initial: [0, 0, 0], toRgb: () => [0, 0, 0], pattern: true };

interface GState {
  ctm: Mat;
  fill: Rgb;
  stroke: Rgb;
  /** A shading pattern as the fill; `fill` is then its average colour. */
  fillShade: Shading | null;
  /** A tiling pattern of plain lines as the fill; `fill` is then the lines' colour. */
  fillTile: Tile | null;
  fillCS: ColorSpace;
  strokeCS: ColorSpace;
  lw: number;
  dash: number[];
  font: PdfFont | null;
  fs: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  rise: number;
  tr: number;
  /** The visible area; null = everything. */
  clip: Clip | null;
}

interface Marked {
  layer?: string;
  hidden: boolean;
}

export interface PdfInterpOptions {
  maxEntities: number;
  maxOps: number;
  maxDepth: number;
}

export interface PdfInterpResult {
  entities: Entity[];
  truncated: boolean;
  budgetHit: boolean;
  stats: Record<string, number>;
}

export class PdfInterp {
  private out: Entity[] = [];
  private truncated = false;
  private budgetHit = false;
  private ops = 0;
  private stats: Record<string, number> = {};
  private gs: GState;
  private stack: GState[] = [];
  private stackOverflow = 0;
  private path: SubPath[] = [];
  private cur: SubPath | null = null;
  private pen = { x: 0, y: 0 };
  private pendingClip: "nonzero" | "evenodd" | null = null;
  private clipper = new Clipper();
  /** Where the current stream started: pattern matrices are relative to it, not to the CTM. */
  private baseCtm: Mat;
  private shadings = new Map<PdfDict, Shading | null>();
  private textClip = false;
  private tm: Mat = IDENT;
  private tlm: Mat = IDENT;
  private res: PdfDict | null;
  private marked: Marked[] = [];
  private activeForms = new Set<PdfStream>();
  private fonts = new Map<PdfDict, PdfFont | null>();
  private csCache = new Map<string, ColorSpace>();
  private hiddenOcgs = new Set<number>();
  private tiles = new Map<string, Tile | null>();
  private dictIds = new Map<PdfDict, number>();
  /** Set while a pattern cell is drawn. */
  private inCell = false;
  private rasters = new Map<string, { raster: Raster | null; urls: Map<string, string> }>();
  private pixels = 0;
  private imageChars = 0;
  private pageBox: [number, number, number, number];
  private tf = (x: number, y: number) => ({ x: x * K, y: y * K });

  constructor(private doc: PdfDoc, page: PageInfo, base: Mat, box: [number, number, number, number], private o: PdfInterpOptions) {
    this.res = page.resources;
    this.pageBox = box;
    this.baseCtm = base;
    this.gs = { ctm: base, clip: null, fillShade: null, fillTile: null, fill: [0, 0, 0], stroke: [0, 0, 0], fillCS: GRAY, strokeCS: GRAY, lw: 1, dash: [], font: null, fs: 0, tc: 0, tw: 0, th: 1, tl: 0, rise: 0, tr: 0 };
    const root = doc.dict(doc.trailer.m.get("Root"));
    const ocp = doc.dict(root?.m.get("OCProperties"));
    const dcfg = doc.dict(ocp?.m.get("D"));
    const off = doc.array(dcfg?.m.get("OFF"));
    if (off) for (const r of off) if (r instanceof PdfRef) this.hiddenOcgs.add(r.num);
    if (doc.name(dcfg?.m.get("BaseState")) === "OFF") {
      const on = new Set<number>();
      for (const r of doc.array(dcfg?.m.get("ON")) ?? []) if (r instanceof PdfRef) on.add(r.num);
      for (const r of doc.array(ocp?.m.get("OCGs")) ?? []) if (r instanceof PdfRef && !on.has(r.num)) this.hiddenOcgs.add(r.num);
    }
  }

  private bump(k: string, n = 1): void {
    this.stats[k] = (this.stats[k] ?? 0) + n;
  }

  /** Runs the page's /Contents. */
  runPage(page: PageInfo): PdfInterpResult {
    try {
      const c = this.doc.resolve(page.dict.m.get("Contents"));
      const parts: Uint8Array[] = [];
      const add = (v: PdfVal) => {
        const s = this.doc.resolve(v);
        if (s instanceof PdfStream) {
          const d = this.doc.streamData(s);
          if (d) parts.push(d);
        }
      };
      if (Array.isArray(c)) c.slice(0, 10_000).forEach(add);
      else add(c);
      let total = 0;
      for (const p of parts) total += p.length + 1;
      const all = new Uint8Array(total);
      let o = 0;
      for (const p of parts) {
        all.set(p, o);
        o += p.length;
        all[o++] = 10;
      }
      this.run(all, 0);
    } catch (e) {
      if (!(e instanceof Halt)) throw e;
    }
    if (this.clipper.uncropped) this.bump("uncropped", this.clipper.uncropped);
    return { entities: this.out, truncated: this.truncated, budgetHit: this.budgetHit, stats: this.stats };
  }

  private add(list: Entity[]): void {
    for (const e of list) {
      if (this.inCell && this.out.length >= MAX_CELL_ENTITIES) throw new CellTooBig();
      if (this.out.length >= this.o.maxEntities) {
        this.truncated = true;
        throw new Halt();
      }
      this.out.push(e);
    }
  }

  /* ------------------------------- run loop ------------------------------ */

  private run(data: Uint8Array, depth: number): void {
    const lx = new Lexer(data, 0, false);
    let args: PdfVal[] = [];
    const baseStack = this.stack.length;
    const baseMarked = this.marked.length;
    for (;;) {
      const v = lx.next();
      if (v === undefined) break;
      if (v instanceof PdfCmd) {
        if (++this.ops > this.o.maxOps) {
          this.budgetHit = true;
          throw new Halt();
        }
        if (v.c === "BI") {
          this.inlineImage(lx);
          args = [];
          continue;
        }
        try {
          this.exec(v.c, args, depth);
        } catch (e) {
          if (e instanceof Halt || e instanceof CellTooBig) throw e;
          this.bump("error");
        }
        args = [];
        continue;
      }
      args.push(v);
      if (args.length > 256) args.shift();
    }
    // unbalanced q / BMC inside a stream do not leak out of it
    while (this.stack.length > baseStack) this.gs = this.stack.pop()!;
    this.marked.length = baseMarked;
  }

  private inlineImage(lx: Lexer): void {
    const d = new PdfDict();
    for (let guard = 0; guard < 4096; guard++) {
      const t = lx.next();
      if (t === undefined || (t instanceof PdfCmd && t.c === "ID")) break;
      if (!(t instanceof PdfName)) continue;
      const v = lx.next();
      if (v === undefined || v instanceof PdfCmd) break;
      d.m.set(INLINE_KEYS[t.n] ?? t.n, v);
    }
    const b = lx.b;
    const start = Math.min(lx.end, lx.p + 1);
    let p = start;
    // Uncompressed samples may contain "EI" themselves: their length is known.
    if (!d.m.has("Filter")) {
      const w = this.doc.num(d.m.get("Width")), h = this.doc.num(d.m.get("Height"));
      const bits = d.m.get("ImageMask") === true ? 1 : this.doc.num(d.m.get("BitsPerComponent"), 8);
      const size = Math.ceil((w * bits * (d.m.get("ImageMask") === true ? 1 : this.colorSpace(d.m.get("ColorSpace")).n)) / 8) * h;
      if (size > 0 && start + size <= lx.end) p += size;
    }
    let end = lx.end;
    for (; p < lx.end - 1; p++) {
      if (b[p] === 69 && b[p + 1] === 73 && (p + 2 >= lx.end || b[p + 2] <= 32) && (p === start || b[p - 1] <= 32 || b[p - 1] === 62)) {
        end = p;
        p += 2;
        break;
      }
    }
    lx.p = Math.min(p, lx.end);
    this.image(new PdfStream(d, start, end, b));
  }

  /* -------------------------------- images ------------------------------- */

  private image(s: PdfStream): void {
    if (this.inHidden()) return this.bump("hiddenLayerShapes");
    // The unit square, first row on top.
    const m = mmul([1, 0, 0, -1, 0, 1], this.gs.ctm);
    if (this.clipper.hides(this.gs.clip, unitBox(m))) return;
    if (this.inCell && this.out.length >= MAX_CELL_ENTITIES) throw new CellTooBig();
    const stencil = this.doc.resolve(s.dict.m.get("ImageMask")) === true;
    const key = `${this.idOf(s.dict)}|${stencil ? this.gs.fill.join() : ""}`;
    let known = this.rasters.get(key);
    if (!known) {
      known = { raster: this.raster(s, stencil ? this.gs.fill : null), urls: new Map() };
      // Decoded pictures are big; a page rarely comes back to one after several others.
      if (this.rasters.size >= 6) this.rasters.delete(this.rasters.keys().next().value!);
      this.rasters.set(key, known);
    }
    if (!known.raster) return;
    const placed = placeRaster(known.raster, m, this.gs.clip, this.tf, this.layer(), known.urls);
    if (!placed) return;
    this.imageChars += placed.entity.dataUrl.length;
    if (this.imageChars > MAX_IMAGE_CHARS) return this.bump("imagesSkipped");
    if (placed.uncropped) this.bump("imagesUncropped");
    this.add([placed.entity]);
    this.bump("images");
  }

  /** Decodes a picture; null (and a count for the warnings) when it cannot be. `paint` = it is a stencil in this colour. */
  private raster(s: PdfStream, paint: Rgb | null, isMask = false): Raster | null {
    const skip = (why: string) => {
      this.bump(why);
      return null;
    };
    const d = s.dict;
    const width = this.doc.num(d.m.get("Width") ?? d.m.get("W")), height = this.doc.num(d.m.get("Height") ?? d.m.get("H"));
    const { data, rest } = this.doc.partlyDecoded(s);
    if (rest.length) {
      const jpeg = rest[0] === "DCTDecode" && rest.length === 1 && !paint ? jpegRaster(data) : null;
      if (!jpeg) return skip(`image:${rest[0]}`);
      if (!isMask && (d.m.has("SMask") || this.doc.resolve(d.m.get("Mask")) instanceof PdfStream)) this.bump("imagesUnmasked");
      return jpeg;
    }
    const bits = paint ? 1 : this.doc.num(d.m.get("BitsPerComponent") ?? d.m.get("BPC"), 8);
    const cs = this.colorSpace(d.m.get("ColorSpace") ?? d.m.get("CS"));
    const n = width * height;
    if (!(n > 0) || n > MAX_IMAGE_PIXELS || cs.pattern) return skip("imagesSkipped");
    this.pixels += n;
    this.ops += (n >> 4) + Math.ceil((cs.cost ?? 0) * (cs.n === 1 ? 256 : n));
    if (this.pixels > 1.5 * MAX_IMAGE_PIXELS || this.ops > this.o.maxOps) return skip("imagesSkipped");
    const mask = this.doc.resolve(d.m.get("Mask"));
    const image = samplesToImage({
      width, height, bits, components: paint ? 1 : cs.n, data, decode: this.doc.nums(d.m.get("Decode") ?? d.m.get("D"), 64),
      indexed: cs.indexed, toRgb: paint ? () => paint : (c) => cs.toRgb(c), stencil: !!paint, colorKey: Array.isArray(mask) && !isMask ? this.doc.nums(mask, 64) : null,
    });
    if (!image) return skip("imagesSkipped");
    if (isMask || paint) return { kind: "pixels", image };
    const soft = this.doc.resolve(d.m.get("SMask"));
    if (soft instanceof PdfStream) {
      const m = this.raster(soft, null, true);
      if (m?.kind === "pixels") return { kind: "pixels", image: withSoftMask(image, m.image) };
      this.bump("imagesUnmasked");
    } else if (mask instanceof PdfStream) {
      const m = this.raster(mask, [1, 1, 1], true);
      if (m?.kind === "pixels") {
        const px = m.image.rgba;
        for (let i = 0; i < px.length; i += 4) px[i] = px[i + 3]!;
        return { kind: "pixels", image: withSoftMask(image, m.image) };
      }
      this.bump("imagesUnmasked");
    }
    return { kind: "pixels", image };
  }

  private idOf(d: PdfDict): number {
    let id = this.dictIds.get(d);
    if (id === undefined) this.dictIds.set(d, (id = this.dictIds.size));
    return id;
  }

  private n(args: PdfVal[], i: number): number {
    const v = args[i];
    return typeof v === "number" && Number.isFinite(v) ? v : NaN;
  }

  private exec(op: string, a: PdfVal[], depth: number): void {
    const gs = this.gs;
    switch (op) {
      /* ------------------------ graphics state ---------------------------- */
      case "q":
        if (this.stack.length >= 256) this.stackOverflow++;
        else this.stack.push({ ...gs, dash: gs.dash });
        return;
      case "Q":
        if (this.stackOverflow > 0) this.stackOverflow--;
        else if (this.stack.length > 0) this.gs = this.stack.pop()!;
        return;
      case "cm": {
        const m = a.slice(0, 6).map((_, i) => this.n(a, i));
        if (m.length === 6 && finiteMat(m)) {
          const c = mmul(m as Mat, gs.ctm);
          if (finiteMat(c)) gs.ctm = c;
        }
        return;
      }
      case "w": {
        const v = this.n(a, 0);
        if (v >= 0) gs.lw = v;
        return;
      }
      case "d": {
        const arr = Array.isArray(a[0]) ? a[0] : [];
        const d = arr.map((x) => (typeof x === "number" && Number.isFinite(x) ? Math.abs(x) : 0)).slice(0, 32);
        gs.dash = d.some((x) => x > 0) ? d : [];
        return;
      }
      case "gs":
        return this.extGState(a[0]);
      case "J": case "j": case "M": case "i": case "ri": case "d0": case "d1": case "BX": case "EX": case "MP": case "DP":
        return;

      /* ------------------------------ paths ------------------------------- */
      case "m": {
        const p = this.pt(a, 0);
        if (!p) return;
        this.cur = { x0: p.x, y0: p.y, segs: [], closed: false };
        this.path.push(this.cur);
        this.pen = p;
        return;
      }
      case "l": {
        const p = this.pt(a, 0);
        if (!p) return;
        this.seg({ k: "L", x: p.x, y: p.y });
        this.pen = p;
        return;
      }
      case "c": {
        const p1 = this.pt(a, 0), p2 = this.pt(a, 2), p3 = this.pt(a, 4);
        if (!p1 || !p2 || !p3) return;
        this.seg({ k: "C", x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, x3: p3.x, y3: p3.y });
        this.pen = p3;
        return;
      }
      case "v": {
        const p2 = this.pt(a, 0), p3 = this.pt(a, 2);
        if (!p2 || !p3) return;
        this.seg({ k: "C", x1: this.pen.x, y1: this.pen.y, x2: p2.x, y2: p2.y, x3: p3.x, y3: p3.y });
        this.pen = p3;
        return;
      }
      case "y": {
        const p1 = this.pt(a, 0), p3 = this.pt(a, 2);
        if (!p1 || !p3) return;
        this.seg({ k: "C", x1: p1.x, y1: p1.y, x2: p3.x, y2: p3.y, x3: p3.x, y3: p3.y });
        this.pen = p3;
        return;
      }
      case "h":
        this.closeSub();
        return;
      case "re": {
        const x = this.n(a, 0), y = this.n(a, 1), w = this.n(a, 2), h = this.n(a, 3);
        if (![x, y, w, h].every(Number.isFinite)) return;
        const p0 = this.apply(x, y), p1 = this.apply(x + w, y), p2 = this.apply(x + w, y + h), p3 = this.apply(x, y + h);
        if (!p0 || !p1 || !p2 || !p3) return;
        this.cur = { x0: p0.x, y0: p0.y, segs: [], closed: false };
        this.path.push(this.cur);
        this.seg({ k: "L", x: p1.x, y: p1.y });
        this.seg({ k: "L", x: p2.x, y: p2.y });
        this.seg({ k: "L", x: p3.x, y: p3.y });
        this.closeSub();
        return;
      }
      case "W":
        this.pendingClip = "nonzero";
        return;
      case "W*":
        this.pendingClip = "evenodd";
        return;
      case "n":
        return this.paint(false, false, false, false);
      case "S":
        return this.paint(false, true, false, false);
      case "s":
        return this.paint(false, true, false, true);
      case "f": case "F":
        return this.paint(true, false, false, false);
      case "f*":
        return this.paint(true, false, true, false);
      case "B":
        return this.paint(true, true, false, false);
      case "B*":
        return this.paint(true, true, true, false);
      case "b":
        return this.paint(true, true, false, true);
      case "b*":
        return this.paint(true, true, true, true);

      /* ------------------------------ colour ------------------------------ */
      case "g": gs.fillShade = gs.fillTile = null; gs.fillCS = GRAY; gs.fill = GRAY.toRgb([this.n(a, 0)]); return;
      case "G": gs.strokeCS = GRAY; gs.stroke = GRAY.toRgb([this.n(a, 0)]); return;
      case "rg": gs.fillShade = gs.fillTile = null; gs.fillCS = RGB; gs.fill = RGB.toRgb([this.n(a, 0), this.n(a, 1), this.n(a, 2)]); return;
      case "RG": gs.strokeCS = RGB; gs.stroke = RGB.toRgb([this.n(a, 0), this.n(a, 1), this.n(a, 2)]); return;
      case "k": gs.fillShade = gs.fillTile = null; gs.fillCS = CMYK; gs.fill = CMYK.toRgb([this.n(a, 0), this.n(a, 1), this.n(a, 2), this.n(a, 3)]); return;
      case "K": gs.strokeCS = CMYK; gs.stroke = CMYK.toRgb([this.n(a, 0), this.n(a, 1), this.n(a, 2), this.n(a, 3)]); return;
      case "cs": case "CS": {
        const cs = this.colorSpace(a[0]);
        if (op === "cs") {
          gs.fillShade = gs.fillTile = null;
          gs.fillCS = cs;
          gs.fill = cs.initial;
        } else {
          gs.strokeCS = cs;
          gs.stroke = cs.initial;
        }
        return;
      }
      case "sc": case "scn": case "SC": case "SCN": {
        const stroke = op[0] === "S";
        const cs = stroke ? gs.strokeCS : gs.fillCS;
        const named = a[a.length - 1];
        if (cs.pattern || named instanceof PdfName) {
          const shade = named instanceof PdfName ? this.patternShading(named.n) : null;
          const tile = named instanceof PdfName && !shade ? this.tile(named.n, cs, a.slice(0, -1).map((x) => (typeof x === "number" ? x : 0)), depth) : null;
          const color = shade ? averageColor(shade) : tile?.color;
          if (!stroke) {
            gs.fillShade = shade;
            gs.fillTile = tile?.lines ? tile : null;
          }
          if (!color) this.bump("patterns");
          else if (stroke) gs.stroke = color;
          else gs.fill = color;
          return;
        }
        const comps = a.map((x) => (typeof x === "number" ? x : 0)).slice(0, 32);
        while (comps.length < cs.n) comps.push(0);
        this.ops += cs.cost ?? 0;
        const rgb = cs.toRgb(comps);
        if (stroke) gs.stroke = rgb;
        else {
          gs.fill = rgb;
          gs.fillShade = gs.fillTile = null;
        }
        return;
      }
      case "sh":
        return this.shadingFill(a[0]);

      /* ------------------------------- text ------------------------------- */
      case "BT":
        this.tm = IDENT;
        this.tlm = IDENT;
        return;
      case "ET":
        if (this.textClip) gs.clip = { box: { x0: -LIMIT, y0: -LIMIT, x1: LIMIT, y1: LIMIT }, rect: null, paths: [], ...gs.clip, unknown: true };
        this.textClip = false;
        return;
      case "Tc": gs.tc = this.n(a, 0) || 0; return;
      case "Tw": gs.tw = this.n(a, 0) || 0; return;
      case "Tz": gs.th = (this.n(a, 0) || 100) / 100; return;
      case "TL": gs.tl = this.n(a, 0) || 0; return;
      case "Ts": gs.rise = this.n(a, 0) || 0; return;
      case "Tr": gs.tr = this.n(a, 0) || 0; return;
      case "Tf": {
        const name = a[0] instanceof PdfName ? a[0].n : "";
        gs.fs = this.n(a, 1) || 0;
        gs.font = this.font(name);
        return;
      }
      case "Td": case "TD": {
        const tx = this.n(a, 0), ty = this.n(a, 1);
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) return;
        if (op === "TD") gs.tl = -ty;
        this.tlm = mmul([1, 0, 0, 1, tx, ty], this.tlm);
        this.tm = this.tlm;
        return;
      }
      case "Tm": {
        const m = a.slice(0, 6).map((_, i) => this.n(a, i));
        if (m.length === 6 && finiteMat(m)) {
          this.tm = m as Mat;
          this.tlm = m as Mat;
        }
        return;
      }
      case "T*":
        this.nextLine();
        return;
      case "Tj":
        if (a[0] instanceof PdfStr) this.showText([a[0]]);
        return;
      case "'":
        this.nextLine();
        if (a[0] instanceof PdfStr) this.showText([a[0]]);
        return;
      case '"':
        gs.tw = this.n(a, 0) || 0;
        gs.tc = this.n(a, 1) || 0;
        this.nextLine();
        if (a[2] instanceof PdfStr) this.showText([a[2]]);
        return;
      case "TJ":
        if (Array.isArray(a[0])) this.showText(a[0]);
        return;

      /* ----------------------- marked content / XObjects ------------------- */
      case "BMC":
        this.marked.push({ hidden: false });
        if (this.marked.length > 256) this.marked.shift();
        return;
      case "BDC": {
        const m: Marked = { hidden: false };
        if (a[0] instanceof PdfName && a[0].n === "OC") {
          const props = a[1] instanceof PdfName ? this.doc.dict(this.doc.dict(this.res?.m.get("Properties") ?? null)?.m.get(a[1].n)) : null;
          const raw = a[1] instanceof PdfName ? this.doc.dict(this.res?.m.get("Properties") ?? null)?.m.get(a[1].n) : undefined;
          const info = this.ocInfo(raw, props);
          m.layer = info.layer;
          m.hidden = info.hidden;
        }
        this.marked.push(m);
        if (this.marked.length > 256) this.marked.shift();
        return;
      }
      case "EMC":
        this.marked.pop();
        return;
      case "Do":
        if (a[0] instanceof PdfName) this.doXObject(a[0].n, depth);
        return;
      default:
        this.bump(`op:${op}`);
    }
  }

  /* -------------------------------- paths -------------------------------- */

  private apply(x: number, y: number): { x: number; y: number } | null {
    const m = this.gs.ctm;
    const px = m[0] * x + m[2] * y + m[4];
    const py = m[1] * x + m[3] * y + m[5];
    return Number.isFinite(px) && Number.isFinite(py) && Math.abs(px) < LIMIT && Math.abs(py) < LIMIT ? { x: px, y: py } : null;
  }

  private pt(a: PdfVal[], i: number): { x: number; y: number } | null {
    const x = this.n(a, i), y = this.n(a, i + 1);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return this.apply(x, y);
  }

  private seg(s: PSeg): void {
    if (!this.cur) {
      // a segment with no current point starts at the pen (after h) — or is dropped
      if (!this.path.length) return;
      this.cur = { x0: this.pen.x, y0: this.pen.y, segs: [], closed: false };
      this.path.push(this.cur);
    }
    if (this.cur.segs.length < 1_000_000) this.cur.segs.push(s);
  }

  private closeSub(): void {
    const c = this.cur ?? this.path[this.path.length - 1];
    if (!c) return;
    c.closed = true;
    this.pen = { x: c.x0, y: c.y0 };
    this.cur = null;
  }

  private nonEmpty(): SubPath[] {
    return this.path.filter((s) => s.segs.length > 0);
  }

  private endPath(): void {
    this.path = [];
    this.cur = null;
  }

  private inHidden(): boolean {
    return this.marked.some((m) => m.hidden);
  }

  private layer(): string | undefined {
    for (let i = this.marked.length - 1; i >= 0; i--) if (this.marked[i].layer) return this.marked[i].layer;
    return undefined;
  }

  private paint(fill: boolean, stroke: boolean, evenOdd: boolean, close: boolean): void {
    if (close) this.closeSub();
    const subs = this.nonEmpty();
    const clip = this.pendingClip;
    this.pendingClip = null;
    this.endPath();
    if (!subs.length) return;
    void evenOdd; // hatch islands use even-odd already
    if ((fill || stroke) && this.inHidden()) this.bump("hiddenLayerShapes");
    else {
      let ents: Entity[] | null = null;
      if (fill) ents = this.doFill(subs);
      if (stroke) this.doStroke(subs, ents);
    }
    // The path is painted under the old clip; only what follows is cut by it.
    if (clip) this.gs.clip = this.clipper.add(this.gs.clip, subs, clip === "evenodd");
  }

  private style(rgb: Rgb): { css: string; plain: boolean } {
    return { css: rgbToCss(rgb), plain: isBlackRgb(rgb) };
  }

  /** Fills a path. Returns the outlines a stroke of the same path may restyle, or null when it has to draw its own. */
  private doFill(subs: SubPath[]): Entity[] | null {
    const { css, plain } = this.style(this.gs.fill);
    const layer = this.layer();
    const shade = this.gs.fillShade;
    const left = this.clipper.fill(subs, shade ? this.limited(this.gs.clip, shade) : this.gs.clip, this.tf);
    if (left === "none") return null;
    if (shade) {
      const loops = Array.isArray(left) ? left : subpathsToHatch(subs, this.tf, css)?.loops;
      if (loops) this.addShaded(shade, loops);
      return null;
    }
    const tile = this.gs.fillTile?.lines;
    if (tile) {
      const loops = Array.isArray(left) ? left : subpathsToHatch(subs, this.tf, css)?.loops;
      if (loops) {
        const h: HatchEntity = { id: newEntityId(), type: "hatch", loops, paint: { kind: "pattern", name: "PDF", scale: 1, angle: 0, def: tile.families }, style: "normal" };
        if (layer) h.layer = layer;
        if (!plain) h.color = css;
        if (tile.lineweight) h.lineweight = tile.lineweight;
        if (tile.background) h.backgroundColor = tile.background;
        this.add([h]);
      }
      return null;
    }
    if (Array.isArray(left)) {
      this.add([loopsToFill(left, css, { ...(layer ? { layer } : {}), ...(plain ? {} : { color: css }) })]);
      return null;
    }
    const st = { ...(layer ? { layer } : {}), ...(plain ? {} : { color: css }) };
    const made: Entity[] = [];
    const pure = subs.length === 1 && this.singlePureClosed(subs[0]);
    if (pure) made.push(...subpathToEntities(subs[0], this.tf, st, true, css));
    else {
      for (const sp of subs) made.push(...subpathToEntities(sp, this.tf, st, true));
      const h = subpathsToHatch(subs, this.tf, css, layer);
      if (h) made.push(h);
    }
    this.add(made);
    return made.filter((e) => e.type !== "hatch");
  }

  /** A hatch painted with the closest gradient Sketchor has. */
  private addShaded(shade: Shading, loops: HatchLoop[]): void {
    this.ops += 2000; // sampling and fitting are far dearer than one operator
    const p = shadingPaint(shade, loops, (q) => ({ x: q.x / K, y: q.y / K }));
    if (!p) return;
    if (p.match !== "exact") this.bump(p.match === "average" ? "gradientsAveraged" : "gradientsSimplified");
    const h: HatchEntity = { id: newEntityId(), type: "hatch", loops, paint: p.paint, style: "normal" };
    const layer = this.layer();
    if (layer) h.layer = layer;
    this.add([h]);
  }

  /** `sh`: paints the whole visible area with a shading. */
  private shadingFill(v: PdfVal | undefined): void {
    if (this.inHidden()) return;
    const raw = v instanceof PdfName ? this.doc.dict(this.res?.m.get("Shading") ?? null)?.m.get(v.n) : undefined;
    const shade = this.shading(raw, this.gs.ctm);
    const [x0, y0, x1, y1] = this.pageBox;
    if (!shade || this.gs.clip?.unknown) {
      this.bump("shadings");
      return;
    }
    shade.background = undefined; // only patterns paint it
    const clip = this.limited(this.clipper.add(this.gs.clip, [rectSubPath({ x0, y0, x1, y1 })], false), shade)!;
    const area = clip.paths[0]?.subs ?? [rectSubPath(clip.rect ?? clip.box)];
    const left = this.clipper.fill(area, clip, this.tf);
    if (left === "none") return;
    const loops = Array.isArray(left) ? left : subpathsToHatch(area, this.tf, "#000000")?.loops;
    if (loops) this.addShaded(shade, loops);
  }

  private limited(clip: Clip | null, shade: Shading): Clip | null {
    return shadingLimits(shade).reduce((c, sp) => this.clipper.add(c, [sp], false), clip);
  }

  private patternShading(name: string): Shading | null {
    const raw = this.doc.dict(this.res?.m.get("Pattern") ?? null)?.m.get(name);
    const d = this.doc.dict(raw);
    if (!d || this.doc.num(d.m.get("PatternType")) !== 2) return null;
    const m = this.doc.nums(d.m.get("Matrix"), 6);
    return this.shading(d.m.get("Shading"), m && finiteMat(m) ? mmul(m as Mat, this.baseCtm) : this.baseCtm);
  }

  /** A tiling pattern in the colour `comps` (used by uncoloured ones): its cell is drawn aside and turned into hatch lines or a colour. */
  private tile(name: string, cs: ColorSpace, comps: number[], depth: number): Tile | null {
    const s = this.doc.resolve(this.doc.dict(this.res?.m.get("Pattern") ?? null)?.m.get(name));
    if (!(s instanceof PdfStream) || this.doc.num(s.dict.m.get("PatternType")) !== 1) return null;
    const uncoloured = this.doc.num(s.dict.m.get("PaintType"), 1) === 2;
    const under = cs.under ?? GRAY;
    while (comps.length < under.n) comps.push(0);
    const rgb: Rgb = uncoloured ? under.toRgb(comps) : [0, 0, 0];
    const key = `${this.idOf(s.dict)}|${this.baseCtm.join()}|${rgb.join()}`;
    let t = this.tiles.get(key);
    if (t !== undefined) return t;
    this.tiles.set(key, (t = this.drawTile(s, rgb, depth)));
    if (t && !t.lines) this.bump("patternsAveraged");
    return t;
  }

  private drawTile(s: PdfStream, rgb: Rgb, depth: number): Tile | null {
    const bb = this.doc.nums(s.dict.m.get("BBox"), 4);
    const xs = this.doc.num(s.dict.m.get("XStep")), ys = this.doc.num(s.dict.m.get("YStep"));
    const own = this.doc.nums(s.dict.m.get("Matrix"), 6);
    const data = this.doc.streamData(s);
    const m = own && own.length === 6 && finiteMat(own) ? mmul(own as Mat, this.baseCtm) : this.baseCtm;
    if (!bb || bb.length !== 4 || !xs || !ys || !data || !finiteMat(m) || depth >= this.o.maxDepth || this.activeForms.has(s)) return null;
    const u = [xs * m[0] * K, xs * m[1] * K] as const;
    const v = [ys * m[2] * K, ys * m[3] * K] as const;
    const cell = Math.abs(u[0] * v[1] - u[1] * v[0]);
    if (!(cell > 1e-9)) return null;
    const { gs, res, path, cur, pendingClip, tm, tlm, baseCtm, out, marked, stack, inCell } = this;
    this.out = [];
    this.inCell = true;
    this.marked = [];
    this.stack = [];
    this.path = [];
    this.cur = null;
    this.pendingClip = null;
    this.gs = { ...gs, ctm: m, clip: null, fillShade: null, fillTile: null, fill: rgb, stroke: rgb, fillCS: GRAY, strokeCS: GRAY, lw: 1, dash: [], tr: 0 };
    this.baseCtm = m;
    this.res = this.doc.dict(s.dict.m.get("Resources")) ?? res;
    this.activeForms.add(s);
    let made: Entity[];
    let whole = true;
    try {
      const p = [this.apply(bb[0], bb[1]), this.apply(bb[2], bb[1]), this.apply(bb[2], bb[3]), this.apply(bb[0], bb[3])];
      if (p.every((q) => q)) this.gs.clip = this.clipper.add(null, [{ x0: p[0]!.x, y0: p[0]!.y, segs: p.slice(1).map((q) => ({ k: "L", x: q!.x, y: q!.y })), closed: true }], false);
      this.run(data, depth + 1);
    } catch (e) {
      if (!(e instanceof CellTooBig)) throw e;
      whole = false;
    } finally {
      made = this.out;
      this.activeForms.delete(s);
      Object.assign(this, { gs, res, path, cur, pendingClip, tm, tlm, baseCtm, out, marked, stack, inCell });
    }
    this.ops += made.length * 200;
    const average = (): Tile => ({ color: cellAverage(made, cell) });
    if (!whole) return average();
    const { background, rest } = cellBackground(made, cell);
    const color = rest[0] && "color" in rest[0] ? rest[0].color : undefined;
    if (rest.some((e) => ("color" in e ? e.color : undefined) !== color || ("linetype" in e && e.linetype))) return average();
    const families = latticeFamilies(rest, u, v);
    if (!families) return average();
    const lineweight = Math.max(0, ...rest.map((e) => ("lineweight" in e ? (e.lineweight ?? 0) : 0)));
    const c = /^#(..)(..)(..)$/.exec(color ?? "#000000");
    return { color: c ? [parseInt(c[1]!, 16) / 255, parseInt(c[2]!, 16) / 255, parseInt(c[3]!, 16) / 255] : [0, 0, 0], lines: { families, background, lineweight: lineweight || undefined } };
  }

  private shading(raw: PdfVal | undefined, toPage: Mat): Shading | null {
    const d = this.doc.dict(raw);
    if (!d) return null;
    let s = this.shadings.get(d);
    if (s === undefined) {
      const cs = this.colorSpace(d.m.get("ColorSpace"));
      this.ops += 2000 + 256 * (cs.cost ?? 0); // its function is evaluated 256 times, once per dictionary
      s = makeShading(this.view(d), IDENT, (c) => cs.toRgb(c));
      this.shadings.set(d, s);
    }
    return s && placeShading(s, toPage);
  }

  private view(v: PdfVal | undefined): DictView {
    const s = this.doc.resolve(v);
    const d = s instanceof PdfStream ? s.dict : s instanceof PdfDict ? s : new PdfDict();
    return {
      num: (k) => (d.m.has(k) ? this.doc.num(d.m.get(k), NaN) : null),
      nums: (k) => this.doc.nums(d.m.get(k), 4096),
      bools: (k) => this.doc.array(d.m.get(k))?.map((x) => this.doc.resolve(x) === true) ?? null,
      dicts: (k) => {
        const f = this.doc.resolve(d.m.get(k));
        if (f === null) return [];
        return (Array.isArray(f) ? f.slice(0, 1024) : [f]).map((x) => this.view(x));
      },
      bytes: () => (s instanceof PdfStream ? this.doc.streamData(s) : null),
      code: () => {
        const b = s instanceof PdfStream ? this.doc.streamData(s) : null;
        return b ? new PdfStr(b.subarray(0, 200_000)).s : null;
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

  private strokeStyle(): { color?: string; lineweight?: number; linetype?: string; plain: boolean; css: string } {
    const { css, plain } = this.style(this.gs.stroke);
    const sc = mscale(this.gs.ctm);
    const lwMm = this.gs.lw * sc * K;
    const lineweight = lwMm > 0.005 ? Math.round(lwMm * 1000) / 1000 : undefined;
    let linetype: string | undefined;
    if (this.gs.dash.length) {
      const d = this.gs.dash.map((v) => v * sc * K);
      if (d.some((v) => v > 0)) linetype = nearestLinetype(d.length % 2 ? [...d, ...d] : d);
    }
    return { css, plain, lineweight, linetype };
  }

  /** `restyle` = entities made by the fill half of a fill+stroke op: they take the stroke style instead of duplicating. */
  private doStroke(all: SubPath[], restyle: Entity[] | null): void {
    const s = this.strokeStyle();
    const subs = this.clipper.strokes(all, this.gs.clip);
    if (!subs.length) return;
    if (restyle) {
      for (const e of restyle) {
        const r = e as Entity & { color?: string; lineweight?: number; linetype?: string };
        if (s.plain) delete r.color;
        else r.color = s.css;
        if (s.lineweight !== undefined) r.lineweight = s.lineweight;
        if (s.linetype) r.linetype = s.linetype;
      }
      return;
    }
    const layer = this.layer();
    const st = { ...(layer ? { layer } : {}), ...(s.plain ? {} : { color: s.css }), ...(s.lineweight !== undefined ? { lineweight: s.lineweight } : {}), ...(s.linetype ? { linetype: s.linetype } : {}) };
    const made: Entity[] = [];
    for (const sp of subs) made.push(...subpathToEntities(sp, this.tf, st, sp.closed));
    this.add(made);
  }

  /* --------------------------- colour spaces ----------------------------- */

  private colorSpace(v: PdfVal | undefined, depth = 0): ColorSpace {
    if (depth > 6) return GRAY;
    if (v instanceof PdfName) {
      switch (v.n) {
        case "DeviceGray": case "G": case "CalGray": return GRAY;
        case "DeviceRGB": case "RGB": case "CalRGB": return RGB;
        case "DeviceCMYK": case "CMYK": return CMYK;
        case "Pattern": return PATTERN;
      }
      const cached = this.csCache.get(v.n);
      if (cached) return cached;
      const def = this.doc.resolve(this.doc.dict(this.res?.m.get("ColorSpace") ?? null)?.m.get(v.n));
      if (def !== null && !(def instanceof PdfName && def.n === v.n)) {
        const cs = this.colorSpace(def, depth + 1);
        this.csCache.set(v.n, cs);
        return cs;
      }
      return GRAY;
    }
    const r = this.doc.resolve(v);
    if (r instanceof PdfName) return this.colorSpace(r, depth + 1);
    if (!Array.isArray(r) || !r.length) return GRAY;
    const kind = this.doc.name(r[0]);
    switch (kind) {
      case "CalGray": return GRAY;
      case "CalRGB": case "Lab": return RGB;
      case "ICCBased": {
        const s = this.doc.resolve(r[1]);
        const n = s instanceof PdfStream ? this.doc.num(s.dict.m.get("N"), 3) : 3;
        return n === 1 ? GRAY : n === 4 ? CMYK : RGB;
      }
      case "Pattern": return r.length > 1 ? { ...PATTERN, under: this.colorSpace(r[1], depth + 1) } : PATTERN;
      case "Indexed": case "I": {
        const base = this.colorSpace(r[1], depth + 1);
        const hival = Math.max(0, Math.min(255, this.doc.num(r[2])));
        const lk = this.doc.resolve(r[3]);
        const table = lk instanceof PdfStr ? lk.b : lk instanceof PdfStream ? (this.doc.streamData(lk) ?? new Uint8Array(0)) : new Uint8Array(0);
        return {
          n: 1,
          indexed: true,
          initial: [0, 0, 0],
          toRgb: (c) => {
            const i = Math.max(0, Math.min(hival, Math.round(c[0] || 0)));
            const comps: number[] = [];
            for (let k = 0; k < base.n; k++) comps.push((table[i * base.n + k] ?? 0) / 255);
            return base.toRgb(comps);
          },
        };
      }
      case "Separation": case "DeviceN": {
        const names = kind === "Separation" ? [this.doc.name(r[1]) ?? ""] : (this.doc.array(r[1]) ?? []).map((x) => this.doc.name(x) ?? "");
        const n = Math.max(1, names.length);
        const alt = this.colorSpace(r[2], depth + 1);
        const fn = this.doc.dict(r[3]);
        const ftype = this.doc.num(fn?.m.get("FunctionType"), -1);
        // Sampled, stitched and calculator tint transforms (spot colours): evaluate them, they are what the page shows.
        const tint = fn && ftype !== 2 ? makeFunction(this.view(r[3])) : null;
        if (tint && tint.inputs === n) {
          const toRgb = (c: number[]): Rgb => alt.toRgb(tint.eval(c));
          return { n, initial: toRgb(new Array<number>(n).fill(1)), toRgb, cost: tint.cost + (alt.cost ?? 0) };
        }
        const c0 = this.doc.nums(fn?.m.get("C0")) ?? [0];
        const c1 = this.doc.nums(fn?.m.get("C1")) ?? [1];
        const N = this.doc.num(fn?.m.get("N"), 1);
        const tintGray = (c: number[]): Rgb => {
          const t = clamp01(Math.max(...c.map((x) => x || 0)));
          return [1 - t, 1 - t, 1 - t];
        };
        return {
          n,
          initial: tintGray(new Array(n).fill(1)),
          toRgb: (c) => {
            if (ftype === 2 && n === 1 && c0.length === alt.n && c1.length === alt.n) {
              const t = clamp01(c[0]);
              const x = c0.map((v, i) => v + Math.pow(t, N) * (c1[i] - v));
              return alt.toRgb(x);
            }
            return tintGray(c);
          },
        };
      }
      default:
        return this.colorSpace(r[0], depth + 1);
    }
  }

  /* ----------------------------- ext gstate ------------------------------ */

  private extGState(nameV: PdfVal | undefined): void {
    if (!(nameV instanceof PdfName)) return;
    const d = this.doc.dict(this.doc.dict(this.res?.m.get("ExtGState") ?? null)?.m.get(nameV.n));
    if (!d) return;
    const lw = d.m.get("LW");
    if (lw !== undefined) {
      const v = this.doc.num(lw, -1);
      if (v >= 0) this.gs.lw = v;
    }
    const dash = this.doc.array(d.m.get("D"));
    if (dash && dash.length) {
      const arr = this.doc.nums(dash[0]) ?? [];
      const dd = arr.map(Math.abs).slice(0, 32);
      this.gs.dash = dd.some((x) => x > 0) ? dd : [];
    }
  }

  /* -------------------------------- text --------------------------------- */

  private font(name: string): PdfFont | null {
    const fd = this.doc.dict(this.doc.dict(this.res?.m.get("Font") ?? null)?.m.get(name));
    if (!fd) return null;
    if (this.fonts.has(fd)) return this.fonts.get(fd)!;
    let f: PdfFont | null = null;
    try {
      f = loadFont(this.doc, fd);
    } catch {
      f = null;
    }
    this.fonts.set(fd, f);
    return f;
  }

  private nextLine(): void {
    this.tlm = mmul([1, 0, 0, 1, 0, -this.gs.tl], this.tlm);
    this.tm = this.tlm;
  }

  private showText(items: PdfVal[]): void {
    const gs = this.gs;
    const font = gs.font;
    const start = mmul(this.tm, gs.ctm);
    const size = gs.fs * Math.hypot(start[2], start[3]) * K;
    let text = "";
    let unreadable = false;
    const drawn: { code: number; tm: Mat }[] = [];
    const texts: string[] = [];
    for (const it of items) {
      if (typeof it === "number") {
        if (!Number.isFinite(it)) continue;
        if (it <= -200 && text && !text.endsWith(" ")) text += " ";
        this.tm = mmul([1, 0, 0, 1, (-it / 1000) * gs.fs * gs.th, 0], this.tm);
      } else if (it instanceof PdfStr) {
        const glyphs = font ? font.glyphs(it.b) : [];
        if (font && !font.readable) unreadable = true;
        for (const g of glyphs) {
          text += g.ch;
          if (!g.ch) unreadable = true;
          drawn.push({ code: g.code, tm: this.tm });
          texts.push(g.ch);
          const tx = (g.w * gs.fs + gs.tc + (g.space ? gs.tw : 0)) * gs.th;
          this.tm = mmul([1, 0, 0, 1, tx, 0], this.tm);
        }
      }
    }
    // Letters added to the clip: their outlines are not known, so what is painted through them cannot be cropped.
    if (gs.tr >= 4) this.textClip = true;
    if (gs.tr === 3 || gs.tr === 7) return; // invisible / clip-only
    if (unreadable) {
      const drawer = font!.drawer();
      // A code without a letter may be a stray control character: only a visible one makes the text outlines.
      if (drawer && (!font!.readable || drawn.some((g, i) => !texts[i] && drawer.contours(g.code)?.length))) return this.drawLetters(drawn, drawer);
      // Without a mapping for the whole font there is nothing to write; single unknown codes are left out as before.
      if (!font!.readable) return this.bump("textNoUnicode");
    }
    const clean = text.replace(/[\u0000-\u0008\u000b-\u001f]/g, "").replace(/\s+$/, "");
    const trimmed = clean.replace(/^\s+/, "");
    if (!trimmed || size < 1e-4 || !Number.isFinite(size) || this.inHidden()) return;
    const origin = this.apply2(start, 0, gs.rise);
    if (!origin) return;
    const pen = this.apply2(mmul(this.tm, gs.ctm), 0, gs.rise) ?? origin;
    const reach = size / K;
    if (this.clipper.hides(gs.clip, { x0: Math.min(origin.x, pen.x) - reach, y0: Math.min(origin.y, pen.y) - reach, x1: Math.max(origin.x, pen.x) + reach, y1: Math.max(origin.y, pen.y) + reach })) return;
    const lead = clean.length - trimmed.length;
    const rot = Math.atan2(start[1], start[0]);
    const { css, plain } = this.style(gs.fill);
    const e: TextEntity = { id: newEntityId(), type: "text", at: this.tf(origin.x + Math.cos(rot) * lead * size / K * 0.5, origin.y + Math.sin(rot) * lead * size / K * 0.5), text: trimmed, height: size, rotation: Number.isFinite(rot) ? rot : 0 };
    const layer = this.layer();
    if (layer) e.layer = layer;
    if (!plain) e.color = css;
    this.add([e]);
    this.bump("texts");
  }

  /** Text as the outlines of its letters: one solid hatch for a run of them. */
  private drawLetters(drawn: { code: number; tm: Mat }[], font: GlyphDrawer): void {
    if (this.inHidden()) return this.bump("hiddenLayerShapes");
    const gs = this.gs;
    const run = new GlyphRun((subs) => {
      if (gs.tr === 1 || gs.tr === 5) return this.doStroke(subs, null);
      const { css } = this.style(gs.fill);
      const shade = gs.fillShade;
      const left = this.clipper.fill(subs, shade ? this.limited(gs.clip, shade) : gs.clip, this.tf);
      if (left === "none") return;
      const layer = this.layer();
      const h = Array.isArray(left) ? loopsToHatch(left, css, layer) : subpathsToHatch(subs, this.tf, css, layer);
      if (!h) return;
      if (shade) this.addShaded(shade, h.loops);
      else this.add([h]);
    });
    const size: Mat = mmul(font.matrix as Mat, [gs.fs * gs.th, 0, 0, gs.fs, 0, gs.rise]);
    let missing = 0;
    for (const g of drawn) {
      const contours = font.contours(g.code);
      if (!contours) {
        missing++;
        continue;
      }
      this.ops += 20 + contours.reduce((n, c) => n + c.length, 0);
      if (this.ops > this.o.maxOps) {
        this.budgetHit = true;
        throw new Halt();
      }
      const m = mmul(size, mmul(g.tm, gs.ctm));
      if (finiteMat(m) && m.every((v) => Math.abs(v) < LIMIT)) run.add(glyphPaths(contours, m));
    }
    run.flush();
    this.bump(missing === drawn.length ? "textNoUnicode" : "textOutlined");
  }

  private apply2(m: Mat, x: number, y: number): { x: number; y: number } | null {
    const px = m[0] * x + m[2] * y + m[4];
    const py = m[1] * x + m[3] * y + m[5];
    return Number.isFinite(px) && Number.isFinite(py) && Math.abs(px) < LIMIT && Math.abs(py) < LIMIT ? { x: px, y: py } : null;
  }

  /* ------------------------ XObjects / optional content ------------------ */

  private ocInfo(raw: PdfVal | undefined, d: PdfDict | null): { layer?: string; hidden: boolean } {
    if (!d) return { hidden: false };
    let ocg: PdfDict | null = d;
    let ref = raw instanceof PdfRef ? raw : undefined;
    if (this.doc.name(d.m.get("Type")) === "OCMD") {
      const g = d.m.get("OCGs");
      const first = Array.isArray(this.doc.resolve(g)) ? (this.doc.resolve(g) as PdfVal[])[0] : g;
      ref = first instanceof PdfRef ? first : undefined;
      ocg = this.doc.dict(first);
    }
    const nm = ocg?.m.get("Name");
    const nmv = this.doc.resolve(nm);
    let layer: string | undefined;
    if (nmv instanceof PdfStr) layer = nmv.b[0] === 0xfe && nmv.b[1] === 0xff ? Array.from(nmv.b.subarray(2)).reduce((s, _, i, arr) => (i % 2 === 0 && i + 1 < arr.length ? s + String.fromCharCode((arr[i] << 8) | arr[i + 1]) : s), "") : nmv.s;
    layer = layer?.replace(/[<>/\\":;?*|=`]/g, "_").trim().slice(0, 64) || undefined;
    return { layer, hidden: !!ref && this.hiddenOcgs.has(ref.num) };
  }

  private doXObject(name: string, depth: number): void {
    const xo = this.doc.dict(this.res?.m.get("XObject") ?? null);
    const raw = xo?.m.get(name);
    const s = this.doc.resolve(raw);
    if (!(s instanceof PdfStream)) return;
    const sub = this.doc.name(s.dict.m.get("Subtype"));
    if (sub === "Image") {
      const oc = s.dict.m.get("OC");
      const info = oc !== undefined ? this.ocInfo(oc, this.doc.dict(oc)) : { hidden: false };
      this.marked.push(info);
      try {
        this.image(s);
      } finally {
        this.marked.pop();
      }
      return;
    }
    if (sub !== "Form") return;
    if (depth >= this.o.maxDepth || this.activeForms.has(s)) {
      this.bump("formDepth");
      return;
    }
    const ocRaw = s.dict.m.get("OC");
    const oc = ocRaw !== undefined ? this.ocInfo(ocRaw, this.doc.dict(ocRaw)) : { hidden: false };
    const data = this.doc.streamData(s);
    if (!data) return;
    const m = this.doc.nums(s.dict.m.get("Matrix"), 6);
    const saved = this.gs;
    const savedRes = this.res;
    const savedPath = [this.path, this.cur, this.pendingClip] as const;
    const savedTm = [this.tm, this.tlm] as const;
    const savedBase = this.baseCtm;
    this.gs = { ...saved };
    if (m && m.length === 6 && finiteMat(m)) {
      const c = mmul(m as Mat, saved.ctm);
      if (finiteMat(c)) this.gs.ctm = c;
    }
    const fr = this.doc.dict(s.dict.m.get("Resources"));
    if (fr) this.res = fr;
    this.path = [];
    this.cur = null;
    this.pendingClip = null;
    this.baseCtm = this.gs.ctm;
    // A form shows only what lies in its /BBox.
    const bb = this.doc.nums(s.dict.m.get("BBox"), 4);
    if (bb && bb.length === 4) {
      const p = [this.apply(bb[0], bb[1]), this.apply(bb[2], bb[1]), this.apply(bb[2], bb[3]), this.apply(bb[0], bb[3])];
      if (p.every((q) => q)) this.gs.clip = this.clipper.add(this.gs.clip, [{ x0: p[0]!.x, y0: p[0]!.y, segs: p.slice(1).map((q) => ({ k: "L", x: q!.x, y: q!.y })), closed: true }], false);
    }
    this.marked.push({ layer: oc.layer, hidden: oc.hidden });
    this.activeForms.add(s);
    try {
      this.run(data, depth + 1);
    } finally {
      this.activeForms.delete(s);
      this.marked.pop();
      this.gs = saved;
      this.res = savedRes;
      this.path = savedPath[0];
      this.cur = savedPath[1];
      this.pendingClip = savedPath[2];
      this.tm = savedTm[0];
      this.tlm = savedTm[1];
      this.baseCtm = savedBase;
    }
  }
}
