/**
 * Fonts for the tests, built byte by byte (no font files in the repo): TrueType, OpenType/CFF, bare CFF and Type 1.
 * Only what the readers look at is written.
 */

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

export interface CffSpec {
  glyphs: string[];
  subrs?: string[];
  gsubrs?: string[];
  /** SIDs of glyphs 1.. (charset format 0). */
  charset?: number[];
  /** CID font: the FD of every glyph, each FD with its own subroutines. */
  cid?: { fds: string[][]; select: number[] };
}

export function buildCff(o: CffSpec): number[] {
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

export function buildOtf(o: CffSpec, cmap: Record<string, number> = { I: 1 }, cffTag = "CFF "): Uint8Array {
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

/* ------------------------------ a tiny TrueType writer ------------------------------ */

type Pt = [x: number, y: number, on?: boolean];
export type TtfGlyph = { advance: number; contours?: Pt[][]; component?: { glyph: number; dx: number; dy: number } };

class W {
  bytes: number[] = [];
  u8(v: number) {
    this.bytes.push(v & 255);
    return this;
  }
  u16(v: number) {
    return this.u8(v >> 8).u8(v);
  }
  i16(v: number) {
    return this.u16(v < 0 ? v + 65536 : v);
  }
  u32(v: number) {
    return this.u16(Math.floor(v / 65536)).u16(v % 65536);
  }
  tag(s: string) {
    for (const c of s) this.u8(c.charCodeAt(0));
    return this;
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
    return this;
  }
}

function glyphBytes(g: TtfGlyph): number[] {
  const w = new W();
  if (g.component) {
    w.i16(-1).i16(0).i16(0).i16(0).i16(0);
    w.u16(0x0003).u16(g.component.glyph).i16(g.component.dx).i16(g.component.dy);
    return w.bytes;
  }
  const cs = g.contours ?? [];
  if (cs.length === 0) return [];
  w.i16(cs.length).i16(0).i16(0).i16(0).i16(0);
  let n = 0;
  for (const c of cs) w.u16((n += c.length) - 1);
  w.u16(0); // no instructions
  const pts = cs.flat();
  for (const p of pts) w.u8(p[2] === false ? 0 : 1);
  let x = 0;
  for (const p of pts) {
    w.i16(p[0] - x);
    x = p[0];
  }
  let y = 0;
  for (const p of pts) {
    w.i16(p[1] - y);
    y = p[1];
  }
  return w.bytes;
}

export function buildTtf(glyphs: TtfGlyph[], cmap: Record<string, number>, family = "Testy", capHeight = 700, only?: string[]): Uint8Array {
  const tables: Record<string, number[]> = {};
  const head = new W().u32(0x00010000).u32(0x00010000).u32(0).u32(0x5f0f3cf5).u16(0).u16(1000).zeros(16).i16(0).i16(0).i16(1000).i16(1000).u16(0).u16(8).i16(2).i16(1).i16(0);
  tables.head = head.bytes;
  tables.maxp = new W().u32(0x00005000).u16(glyphs.length).bytes;
  tables.hhea = new W().u32(0x00010000).i16(800).i16(-200).i16(0).zeros(24).u16(glyphs.length).bytes;
  const hmtx = new W();
  for (const g of glyphs) hmtx.u16(g.advance).i16(0);
  tables.hmtx = hmtx.bytes;
  const glyf: number[] = [];
  const loca = new W();
  for (const g of glyphs) {
    loca.u32(glyf.length);
    glyf.push(...glyphBytes(g));
    if (glyf.length % 2) glyf.push(0);
  }
  loca.u32(glyf.length);
  tables.loca = loca.bytes;
  tables.glyf = glyf;
  const codes = Object.keys(cmap).map((c) => c.charCodeAt(0)).sort((a, b) => a - b);
  const segs = [...codes.map((c) => ({ start: c, end: c, delta: (cmap[String.fromCharCode(c)]! - c + 65536) % 65536 })), { start: 0xffff, end: 0xffff, delta: 1 }];
  const sub = new W().u16(4).u16(16 + segs.length * 8).u16(0).u16(segs.length * 2).u16(0).u16(0).u16(0);
  for (const s of segs) sub.u16(s.end);
  sub.u16(0);
  for (const s of segs) sub.u16(s.start);
  for (const s of segs) sub.u16(s.delta);
  for (let i = 0; i < segs.length; i++) sub.u16(0);
  tables.cmap = [...new W().u16(0).u16(1).u16(3).u16(1).u32(12).bytes, ...sub.bytes];
  tables["OS/2"] = new W().u16(2).zeros(86).i16(capHeight).zeros(6).bytes;
  const nameStr = new W();
  for (const c of family) nameStr.u16(c.charCodeAt(0));
  tables.name = [...new W().u16(0).u16(1).u16(18).u16(3).u16(1).u16(0x409).u16(1).u16(nameStr.bytes.length).u16(0).bytes, ...nameStr.bytes];

  const tags = Object.keys(tables).filter((k) => !only || only.includes(k)).sort();
  const out = new W().u32(0x00010000).u16(tags.length).u16(0).u16(0).u16(0);
  let off = 12 + tags.length * 16;
  const body: number[] = [];
  for (const t of tags) {
    const data = tables[t]!;
    out.tag(t).u32(0).u32(off + body.length).u32(data.length);
    body.push(...data);
    while (body.length % 4) body.push(0);
  }
  return new Uint8Array([...out.bytes, ...body]);
}

/* ------------------------------ a tiny Type 1 writer ------------------------------ */

const T1_OPS: Record<string, number[]> = {
  hstem: [1], vmoveto: [4], rlineto: [5], hlineto: [6], vlineto: [7], rrcurveto: [8], closepath: [9], callsubr: [10], return: [11], hsbw: [13], endchar: [14],
  rmoveto: [21], hmoveto: [22], vhcurveto: [30], hvcurveto: [31], dotsection: [12, 0], seac: [12, 6], sbw: [12, 7], div: [12, 12], callothersubr: [12, 16], pop: [12, 17], setcurrentpoint: [12, 33],
};
export const encryptType1 = (plain: number[], key: number): number[] => {
  let r = key;
  return plain.map((p) => {
    const c = p ^ (r >> 8);
    r = ((c + r) * 52845 + 22719) & 0xffff;
    return c;
  });
};
/** A Type 1 charstring from numbers and operator names, encrypted with four leading bytes. */
export const type1Charstring = (src: string): number[] =>
  encryptType1([0, 0, 0, 0, ...src.split(/\s+/).filter(Boolean).flatMap((t) => T1_OPS[t] ?? [255, ...u32(Number(t))])], 4330);

/** The bytes of a Type 1 font program (PFA with a binary or hexadecimal `eexec` part). */
export function buildType1(name: string, glyphs: Record<string, string>, o: { subrs?: string[]; hex?: boolean; encoding?: string; pfb?: boolean } = {}): Uint8Array {
  const data = (src: string, before: string, after: string) => {
    const c = type1Charstring(src);
    return [...ascii(`${before} ${c.length} RD `), ...c, ...ascii(` ${after}\n`)];
  };
  const subrs = o.subrs ?? [];
  const secret = [
    0, 0, 0, 0,
    ...ascii(`dup /Private 8 dict dup begin /RD {string currentfile exch readstring pop} executeonly def /ND {noaccess def} def /NP {noaccess put} def /lenIV 4 def\n/Subrs ${subrs.length} array\n`),
    ...subrs.flatMap((s, i) => data(s, `dup ${i}`, "NP")),
    ...ascii(`ND 2 index /CharStrings ${Object.keys(glyphs).length} dict dup begin\n`),
    ...Object.entries(glyphs).flatMap(([k, s]) => data(s, `/${k}`, "ND")),
    ...ascii("end end readonly put noaccess put dup /FontName get exch definefont pop mark currentfile closefile\n"),
  ];
  const cipher = encryptType1(secret, 55665);
  const head = ascii(`%!PS-AdobeFont-1.0: ${name}\n11 dict begin\n/FontName /${name} def /PaintType 0 def /FontType 1 def\n/FontMatrix [0.001 0 0 0.001 0 0] readonly def\n/Encoding ${o.encoding ?? "StandardEncoding def"}\n/FontBBox {0 0 1000 1000} readonly def\ncurrentdict end\ncurrentfile eexec\n`);
  const body = o.hex ? ascii(cipher.map((c) => c.toString(16).padStart(2, "0")).join("").replace(/.{64}/g, "$&\n")) : cipher;
  const tail = ascii(`\n${`${"0".repeat(64)}\n`.repeat(8)}cleartomark\n`);
  const seg = (kind: number, d: number[]) => [0x80, kind, d.length & 255, (d.length >> 8) & 255, 0, 0, ...d];
  return Uint8Array.from(o.pfb ? [...seg(1, head), ...seg(2, body), ...seg(1, tail), 0x80, 3] : [...head, ...body, ...tail]);
}
