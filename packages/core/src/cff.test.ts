/**
 * D-01: an OpenType `.otf` keeps its letters as Type 2 charstrings - a small stack program per glyph with subroutines,
 * hint masks to step over and a dozen curve shorthands. One operand read wrongly shifts everything after it, and the
 * laser cuts a mangled letter. The files come from users, so a damaged or hostile charstring must stop, never hang.
 * Fonts are built here byte by byte (no font files in the repo); the reader was also compared point for point with
 * fontTools on installed fonts, name-keyed and CID-keyed.
 */
import { describe, expect, it } from "vitest";
import type { Entity, TextEntity } from "./entities";
import { entitiesToEps } from "./eps/export";
import { importEps } from "./eps";
import "./kinds/builtin";
import { entitiesToSvgDocument } from "./svg";
import { textAsOutlines } from "./textOutline";
import { flattenContour, parseTtf, registerTtfFont, ttfTextOutlines, unregisterTtfFont, type TtfFont } from "./ttf";

/* ------------------------------ a tiny OpenType/CFF writer ------------------------------ */

const u16 = (v: number) => [(v >> 8) & 255, v & 255];
const u32 = (v: number) => [...u16(v >>> 16), ...u16(v & 65535)];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
/** A DICT / charstring number in its 3-byte form. */
const n = (v: number) => [28, ...u16(v & 65535)];
const n5 = (v: number) => [29, ...u32(v)];
const index = (items: number[][]): number[] => {
  if (!items.length) return [0, 0];
  let off = 1;
  const offs = [off, ...items.map((i) => (off += i.length))];
  return [...u16(items.length), 4, ...offs.flatMap(u32), ...items.flat()];
};
/** A charstring from numbers and operator names. */
const OPS: Record<string, number[]> = {
  hstem: [1], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], callsubr: [10], return: [11], endchar: [14], hstemhm: [18],
  hintmask: [19], rmoveto: [21], hmoveto: [22], rcurveline: [24], rlinecurve: [25], vvcurveto: [26], hhcurveto: [27], callgsubr: [29], vhcurveto: [30], hvcurveto: [31],
  hflex: [12, 34], flex: [12, 35], hflex1: [12, 36], flex1: [12, 37], div: [12, 12],
};
const cs = (src: string): number[] =>
  src.split(/\s+/).filter(Boolean).flatMap((t) => (OPS[t] ? OPS[t]! : t.startsWith("0x") ? [Number(t)] : n(Number(t))));

interface Spec {
  glyphs: string[];
  subrs?: string[];
  gsubrs?: string[];
  /** SIDs of glyphs 1.. (charset format 0). */
  charset?: number[];
  /** CID font: the FD of every glyph, each FD with its own subroutines. */
  cid?: { fds: string[][]; select: number[] };
}

function buildCff(o: Spec): number[] {
  const name = index([ascii("T")]);
  const strings = index([ascii("Adobe"), ascii("Identity")]);
  const gsubrs = index((o.gsubrs ?? []).map(cs));
  const chars = index(o.glyphs.map(cs));
  // Private DICT "4 Subrs" is 4 bytes long, so the subroutines start right after it.
  const priv = (subrs: string[]): number[] => [...n(4), 19, ...index(subrs.map(cs))];
  const top = (at: { charset: number; chars: number; priv: number; fdArray: number; fdSelect: number }): number[] => [
    ...(o.cid ? [...n(391), ...n(392), ...n(0), 12, 30] : []),
    ...n5(at.charset), 15, ...n5(at.chars), 17,
    ...(o.cid ? [...n5(at.fdArray), 12, 36, ...n5(at.fdSelect), 12, 37] : [...n(4), ...n5(at.priv), 18]),
  ];
  const zero = { charset: 0, chars: 0, priv: 0, fdArray: 0, fdSelect: 0 };
  const start = 4 + name.length + index([top(zero)]).length + strings.length + gsubrs.length;
  const charset = [0, ...(o.charset ?? o.glyphs.slice(1).map((_, i) => i + 1)).flatMap(u16)];
  const at = { ...zero, charset: start, chars: start + charset.length };
  let body = [...charset, ...chars];
  if (o.cid) {
    const fds = o.cid.fds.map((s) => {
      const off = start + body.length;
      body = [...body, ...priv(s)];
      return [...n(4), ...n5(off), 18];
    });
    at.fdArray = start + body.length;
    body = [...body, ...index(fds)];
    at.fdSelect = start + body.length;
    // Format 3: ranges.
    const ranges = o.cid.select.flatMap((fd, g) => (g === 0 || fd !== o.cid!.select[g - 1] ? [[g, fd]] : []));
    body = [...body, 3, ...u16(ranges.length), ...ranges.flatMap(([g, fd]) => [...u16(g!), fd!]), ...u16(o.glyphs.length)];
  } else {
    at.priv = start + body.length;
    body = [...body, ...priv(o.subrs ?? [])];
  }
  return [1, 0, 4, 4, ...name, ...index([top(at)]), ...strings, ...gsubrs, ...body];
}

function buildOtf(o: Spec, cmap: Record<string, number> = { I: 1 }, cffTag = "CFF "): Uint8Array {
  const codes = Object.keys(cmap).map((c) => c.charCodeAt(0)).sort((a, b) => a - b);
  const groups = codes.flatMap((c) => [...u32(c), ...u32(c), ...u32(cmap[String.fromCharCode(c)]!)]);
  const count = o.glyphs.length;
  const nm = [...ascii("Otfy")].flatMap((c) => u16(c));
  const tables: Record<string, number[]> = {
    [cffTag]: buildCff(o),
    "OS/2": [...u16(2), ...new Array(86).fill(0), ...u16(700), ...new Array(6).fill(0)],
    cmap: [...u16(0), ...u16(1), ...u16(3), ...u16(10), ...u32(12), ...u16(12), ...u16(0), ...u32(16 + groups.length), ...u32(0), ...u32(codes.length), ...groups],
    head: [...new Array(18).fill(0), ...u16(1000), ...new Array(34).fill(0)],
    hhea: [...new Array(34).fill(0), ...u16(count)],
    hmtx: o.glyphs.flatMap(() => [...u16(600), 0, 0]),
    maxp: [...u32(0x5000), ...u16(count)],
    name: [...u16(0), ...u16(1), ...u16(18), ...u16(3), ...u16(1), ...u16(0x409), ...u16(1), ...u16(nm.length), ...u16(0), ...nm],
  };
  const tags = Object.keys(tables);
  const dir: number[] = [];
  const body: number[] = [];
  for (const t of tags) {
    dir.push(...ascii(t), ...u32(0), ...u32(12 + tags.length * 16 + body.length), ...u32(tables[t]!.length));
    body.push(...tables[t]!);
    while (body.length % 4) body.push(0);
  }
  return new Uint8Array([...ascii("OTTO"), ...u16(tags.length), 0, 0, 0, 0, 0, 0, ...dir, ...body]);
}

const load = (o: Spec, cmap?: Record<string, number>): TtfFont => {
  const r = parseTtf(buildOtf(o, cmap));
  if (!r.font) throw new Error(r.error);
  return r.font;
};
/** One glyph's contours as `[x, y]` (on the curve) and `[x, y, 3]` (cubic control). */
const draw = (src: string, extra: Partial<Spec> = {}): number[][][] =>
  load({ glyphs: ["endchar", src], ...extra }).contours(1).map((c) => c.map((p) => (p.on ? [p.x, p.y] : [p.x, p.y, 3])));

const BAR = "100 0 rmoveto 100 hlineto 700 vlineto -100 hlineto endchar";
const BAR_PTS = [[[100, 0], [200, 0], [200, 700], [100, 700]]];

describe("CFF outlines", () => {
  it("reads the family, widths and cap height like a TrueType font", () => {
    const f = load({ glyphs: ["endchar", BAR] });
    expect([f.family, f.unitsPerEm, f.capHeight, f.numGlyphs, f.glyphIndex(0x49), f.advance(1)]).toEqual(["Otfy", 1000, 700, 2, 1, 600]);
    expect(f.contours(0)).toEqual([]);
    expect(f.contours(99)).toEqual([]);
  });

  it("lines, with or without the leading glyph width", () => {
    expect(draw(BAR)).toEqual(BAR_PTS);
    expect(draw(`55 ${BAR}`)).toEqual(BAR_PTS);
    expect(draw("55 100 hmoveto 100 700 -100 hlineto endchar")).toEqual(BAR_PTS);
    expect(draw("100 0 rmoveto 100 0 0 700 -100 0 rlineto endchar")).toEqual(BAR_PTS);
  });

  it("every curve operator is a shorthand of rrcurveto", () => {
    const at = (s: string) => draw(`0 vmoveto ${s} endchar`)[0];
    expect(at("10 20 30 40 vhcurveto")).toEqual(at("0 10 20 30 40 0 rrcurveto"));
    expect(at("10 20 30 40 5 hvcurveto")).toEqual(at("10 0 20 30 5 40 rrcurveto"));
    expect(at("10 20 30 40 1 2 3 4 5 hvcurveto")).toEqual(at("10 0 20 30 0 40 0 1 2 3 4 5 rrcurveto"));
    expect(at("7 10 20 30 40 hhcurveto")).toEqual(at("10 7 20 30 40 0 rrcurveto"));
    expect(at("7 10 20 30 40 vvcurveto")).toEqual(at("7 10 20 30 0 40 rrcurveto"));
    expect(at("1 2 3 4 5 6 7 8 rcurveline")).toEqual(at("1 2 3 4 5 6 rrcurveto 7 8 rlineto"));
    expect(at("7 8 1 2 3 4 5 6 rlinecurve")).toEqual(at("7 8 rlineto 1 2 3 4 5 6 rrcurveto"));
    expect(at("1 2 3 4 5 6 7 8 9 10 11 12 50 flex")).toEqual(at("1 2 3 4 5 6 7 8 9 10 11 12 rrcurveto"));
    expect(at("10 20 5 30 30 20 10 hflex")).toEqual(at("10 0 20 5 30 0 30 0 20 -5 10 0 rrcurveto"));
    expect(at("10 1 20 5 30 30 20 6 10 hflex1")).toEqual(at("10 1 20 5 30 0 30 0 20 6 10 -12 rrcurveto"));
    expect(at("10 1 20 5 30 0 30 0 20 6 10 flex1")).toEqual(at("10 1 20 5 30 0 30 0 20 6 10 -12 rrcurveto"));
  });

  it("hint masks are stepped over, counting stems left on the stack", () => {
    // 1 + 8 stems = 9 bits: the mask is two bytes, and 0x0e 0x0e would read as endchar if it were not skipped.
    expect(draw(`0 20 hstemhm ${"5 5 ".repeat(8)} hintmask 0x0e 0x0e ${BAR}`)).toEqual(BAR_PTS);
  });

  it("subroutines, local and global, with the index bias", () => {
    const o = { subrs: ["700 vlineto -100 hlineto return"], gsubrs: ["100 hlineto -107 callsubr return"] };
    expect(draw("100 0 rmoveto -107 callgsubr endchar", o)).toEqual(BAR_PTS);
    // 1240 subroutines: the bias becomes 1131.
    expect(draw("100 0 rmoveto 100 hlineto -1131 callsubr endchar", { subrs: [o.subrs[0]!, ...new Array(1239).fill("return")] })).toEqual(BAR_PTS);
  });

  it("a CID font takes each glyph's subroutines from its own font dict", () => {
    const f = load({
      glyphs: ["endchar", "0 0 rmoveto -107 callsubr endchar", "0 0 rmoveto -107 callsubr endchar"],
      cid: { fds: [["10 10 10 rlineto return"], ["50 0 0 50 rlineto return"]], select: [0, 0, 1] },
    });
    expect(f.contours(1)[0]!.map((p) => [p.x, p.y])).toEqual([[0, 0], [10, 10]]);
    expect(f.contours(2)[0]!.map((p) => [p.x, p.y])).toEqual([[0, 0], [50, 0], [50, 50]]);
  });

  it("endchar with four operands is a base letter plus an accent", () => {
    // A = code 65 = SID 34, acute = code 194 = SID 125.
    const f = load({ glyphs: ["endchar", BAR, "0 0 rmoveto 10 20 30 -20 rlineto endchar", "30 750 65 194 endchar"], charset: [34, 125, 200] });
    const got = f.contours(3).map((c) => c.map((p) => [p.x, p.y]));
    expect(got).toEqual([BAR_PTS[0], [[30, 750], [40, 770], [70, 750]]]);
  });

  it("cubics are flattened onto the true curve within the tolerance", () => {
    // A quarter-circle Bezier of radius 500.
    const k = 276;
    const c = load({ glyphs: ["endchar", `500 0 rmoveto 0 ${k} ${k - 500} ${500 - k} ${-k} 0 rrcurveto -500 vlineto endchar`] }).contours(1)[0]!;
    const ring = flattenContour(c, 1);
    const arc = ring.filter((p) => p.x > 0 && p.y > 0);
    expect(arc.length).toBeGreaterThan(5);
    for (const p of arc) expect(Math.abs(Math.hypot(p.x, p.y) - 500)).toBeLessThan(1);
    for (let i = 1; i < arc.length; i++) expect(Math.abs(Math.hypot((arc[i]!.x + arc[i - 1]!.x) / 2, (arc[i]!.y + arc[i - 1]!.y) / 2) - 500)).toBeLessThan(1.5);
  });
});

describe("a text in an .otf style", () => {
  // An O: outer ring of four cubics, inner square hole.
  const O = "350 0 rmoveto 166 0 134 157 0 193 rrcurveto 0 193 -134 157 -166 0 rrcurveto -166 0 -134 -157 0 -193 rrcurveto 0 -193 134 -157 166 0 rrcurveto -50 300 rmoveto 100 vlineto 100 hlineto -100 vlineto endchar";
  const font = () => load({ glyphs: ["endchar", BAR, O] }, { I: 1, O: 2 });
  const text: TextEntity = { id: "t", type: "text", at: { x: 10, y: 20 }, text: "IO", height: 7, rotation: 0, style: "Cut" };
  const styles = [{ name: "Cut", font: "ttf:Otfy", height: 0, widthFactor: 1, oblique: 0, backwards: false, upsideDown: false }];

  it("becomes closed outlines, holes included, a capital exactly the text height", () => {
    const parts = textAsOutlines(text, font())!;
    expect(parts).toHaveLength(3);
    const ys = parts.flatMap((p: Entity) => (p.type === "polyline" ? p.points.map((q) => q.y) : []));
    expect(Math.min(...ys)).toBeCloseTo(20, 9);
    expect(Math.max(...ys)).toBeCloseTo(27, 9);
  });

  it("reaches laser SVG and EPS as geometry", () => {
    registerTtfFont(font());
    try {
      const svg = entitiesToSvgDocument([text], { mode: "laser", textStyles: styles });
      expect(svg).not.toContain("<text");
      expect((svg.match(/Z"/g) ?? []).length).toBe(3);
      const back = importEps(new TextEncoder().encode(entitiesToEps([text], { textStyles: styles })));
      expect(back.entities.filter((e) => e.type === "polyline" && e.closed)).toHaveLength(3);
      expect(back.entities.some((e) => e.type === "text")).toBe(false);
    } finally {
      unregisterTtfFont("Otfy");
    }
  });
});

describe("hostile CFF input", () => {
  it("runaway and nonsense charstrings end with whatever they drew", () => {
    const loop = { subrs: ["-107 callsubr -107 callsubr return"] };
    expect(draw("0 0 rmoveto 5 5 rlineto -107 callsubr endchar", loop)).toEqual([[[0, 0], [5, 5]]]);
    // Each level calls the next ten times: 10^10 calls without a budget.
    const bomb = Array.from({ length: 12 }, (_, i) => `${`${i + 1 - 107} callsubr `.repeat(10)} return`);
    const t0 = Date.now();
    draw("0 0 rmoveto -107 callsubr endchar", { subrs: bomb });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(draw("callsubr callgsubr endchar")).toEqual([]);
    expect(draw("1 0 div 0 rmoveto rlineto rrcurveto endchar")).toEqual([]);
    expect(draw("0 0 65 65 endchar", { charset: [34] })).toEqual([]); // an accented letter made of itself
  });

  it("truncated or corrupted at any byte: an error or a font, never an exception", () => {
    const good = buildOtf({ glyphs: ["endchar", BAR, "30 750 65 194 endchar"], subrs: ["return"] });
    const probe = (b: Uint8Array) => {
      const r = parseTtf(b);
      if (!r.font) return expect(typeof r.error).toBe("string");
      for (let g = 0; g < Math.min(4, r.font.numGlyphs); g++) r.font.contours(g);
      ttfTextOutlines(r.font, "IO", 5);
    };
    for (let i = 0; i < good.length; i += 3) probe(good.slice(0, i));
    for (let i = 0; i < good.length; i++) {
      for (const v of [0, 255]) {
        const b = good.slice();
        b[i] = v;
        probe(b);
      }
    }
  });

  it("a variable CFF2 font says what to use instead", () => {
    expect(parseTtf(buildOtf({ glyphs: ["endchar"] }, {}, "CFF2")).error).toMatch(/static/);
  });
});
