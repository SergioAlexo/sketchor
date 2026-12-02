/**
 * D-01: TrueType outlines are what a laser cuts when a text uses a real font. If glyph decoding slips (flag repeats,
 * coordinate deltas, implied on-curve midpoints, composite offsets) the letters come out as spikes or in the wrong
 * place, and the shop cuts them into the part. The reader also takes files from the user, so damaged and hostile
 * input must return an error, never throw or hang. The font is built here byte by byte: no font files in the repo.
 */
import { describe, expect, it } from "vitest";
import type { TextEntity } from "./entities";
import "./kinds/builtin";
import { entitiesToSvgDocument } from "./svg";
import { textAsOutlines } from "./textOutline";
import { flattenContour, parseTtf, registerTtfFont, ttfFontFor, ttfTextOutlines, unregisterTtfFont, type TtfFont } from "./ttf";

/* ------------------------------ a tiny TrueType writer ------------------------------ */

type Pt = [x: number, y: number, on?: boolean];
type Glyph = { advance: number; contours?: Pt[][]; component?: { glyph: number; dx: number; dy: number } };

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

function glyphBytes(g: Glyph): number[] {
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

function buildTtf(glyphs: Glyph[], cmap: Record<string, number>, family = "Testy", capHeight = 700): Uint8Array {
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

  const tags = Object.keys(tables).sort();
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

// I: a 100 x 700 bar. O: a 600 x 700 ring whose outer contour has quadratic corners. J: I moved 200 to the right (composite).
const GLYPHS: Glyph[] = [
  { advance: 500 },
  { advance: 250 },
  { advance: 300, contours: [[[100, 0], [200, 0], [200, 700], [100, 700]]] },
  {
    advance: 700,
    contours: [
      [[350, 0], [650, 0, false], [650, 350], [650, 700, false], [350, 700], [50, 700, false], [50, 350], [50, 0, false]],
      [[200, 200], [200, 500], [500, 500], [500, 200]],
    ],
  },
  { advance: 500, component: { glyph: 2, dx: 200, dy: 0 } },
];
const CMAP = { " ": 1, I: 2, O: 3, J: 4 };
const font = (): TtfFont => {
  const r = parseTtf(buildTtf(GLYPHS, CMAP));
  if (!r.font) throw new Error(r.error);
  return r.font;
};
const bounds = (pts: { x: number; y: number }[]) => ({
  minX: Math.min(...pts.map((p) => p.x)),
  maxX: Math.max(...pts.map((p) => p.x)),
  minY: Math.min(...pts.map((p) => p.y)),
  maxY: Math.max(...pts.map((p) => p.y)),
});

describe("TrueType reader", () => {
  it("reads family, cap height, character map and advances", () => {
    const f = font();
    expect(f.family).toBe("Testy");
    expect(f.capHeight).toBe(700);
    expect([" ", "I", "O", "J", "Z"].map((c) => f.glyphIndex(c.charCodeAt(0)))).toEqual([1, 2, 3, 4, 0]);
    expect(f.advance(3)).toBe(700);
    expect(f.contours(3)).toHaveLength(2);
  });

  it("a capital is exactly the text height; advances add up to the width", () => {
    const o = ttfTextOutlines(font(), "I O", 7);
    expect(o.missing).toEqual([]);
    expect(o.rings).toHaveLength(3); // I, O outer, O hole
    expect(o.width).toBeCloseTo((300 + 250 + 700) / 100, 9);
    const bar = bounds(o.rings[0]!);
    expect([bar.minX, bar.maxX, bar.minY, bar.maxY]).toEqual([1, 2, 0, 7]);
    const hole = bounds(o.rings[2]!);
    expect(hole.minX).toBeCloseTo(5.5 + 2, 9); // after I (3) and the space (2.5)
  });

  it("quadratic corners are flattened onto the curve: every point inside the control hull, within tolerance of the true curve", () => {
    const outer = font().contours(3)[0]!;
    const ring = flattenContour(outer, 0.5);
    expect(ring.length).toBeGreaterThan(outer.length);
    for (const p of ring) {
      expect(p.x).toBeGreaterThanOrEqual(50 - 1e-9);
      expect(p.x).toBeLessThanOrEqual(650 + 1e-9);
    }
    // Midpoint of the first quadratic (350,0)-(650,0)-(650,350) is (575, 87.5): some flattened point is near it.
    const segDist = (q: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(q.x - a.x - t * dx, q.y - a.y - t * dy);
    };
    const near = Math.min(...ring.map((a, i) => segDist({ x: 575, y: 87.5 }, a, ring[(i + 1) % ring.length]!)));
    expect(near).toBeLessThan(0.5);
    // Closed ring without a repeated closing point.
    expect(ring[0]).not.toEqual(ring[ring.length - 1]);
  });

  it("composite glyphs are their components moved by the offset", () => {
    const j = ttfTextOutlines(font(), "J", 700).rings;
    expect(j).toHaveLength(1);
    expect(bounds(j[0]!).minX).toBe(300);
  });

  it("characters without a glyph are reported", () => {
    expect(ttfTextOutlines(font(), "IZ", 7).missing).toEqual(["Z"]);
  });

  it("damaged and hostile files return an error, never throw", () => {
    const good = buildTtf(GLYPHS, CMAP);
    const cases = [new Uint8Array(0), good.slice(0, 40), good.slice(0, good.length / 2), new TextEncoder().encode("OTTO" + "\0".repeat(40)), new Uint8Array(4096).fill(255)];
    for (const c of cases) {
      const r = parseTtf(c);
      if (r.font) {
        // A truncated file may still parse its directory; reading glyphs must stay safe.
        for (let g = 0; g < Math.min(r.font.numGlyphs, 50); g++) r.font.contours(g);
        ttfTextOutlines(r.font, "IOJ", 5);
      } else expect(typeof r.error).toBe("string");
    }
    expect(parseTtf(cases[3]!).error).toMatch(/CFF/);
  });

  it("a composite glyph that includes itself terminates", () => {
    const loop = buildTtf([{ advance: 500 }, { advance: 500, component: { glyph: 1, dx: 10, dy: 0 } }], { A: 1 });
    const f = parseTtf(loop).font!;
    expect(f.contours(1)).toEqual([]);
  });
});

describe("text as TrueType outlines", () => {
  const text = (o: Partial<TextEntity> = {}): TextEntity => ({ id: "t", type: "text", at: { x: 10, y: 20 }, text: "IO", height: 7, rotation: 0, style: "Cut", layer: "L1", ...o });

  it("closed polylines at the text's place, centred and rotated like the canvas", () => {
    const parts = textAsOutlines(text({ halign: "center", rotation: Math.PI / 2 }), font())!;
    expect(parts).toHaveLength(3);
    for (const p of parts) expect(p.type === "polyline" && p.closed && p.layer === "L1").toBe(true);
    const all = parts.flatMap((p) => (p.type === "polyline" ? p.points : []));
    const b = bounds(all);
    // Rotated a quarter turn and centred on its 10-unit advance: the letters (I from 1, O to 9.5) run from y = 20 - 4
    // to 20 + 4.5, capitals reach x = 10 - 7.
    expect(b.minY).toBeCloseTo(16, 6);
    expect(b.maxY).toBeCloseTo(24.5, 6);
    expect(b.minX).toBeCloseTo(3, 6);
    expect(textAsOutlines(text({ text: "IZ" }), font())).toBeNull();
  });

  it("laser SVG cuts a text in a registered TrueType style along its outlines, and falls back to the stroke font otherwise", () => {
    const f = font();
    registerTtfFont(f);
    try {
      expect(ttfFontFor("ttf:testy")).toBe(f);
      const styles = [{ name: "Cut", font: "ttf:Testy", height: 0, widthFactor: 1, oblique: 0, backwards: false, upsideDown: false }];
      const svg = entitiesToSvgDocument([text()], { mode: "laser", textStyles: styles });
      expect(svg).not.toContain("<text");
      expect((svg.match(/Z"/g) ?? []).length).toBe(3);
      const plain = entitiesToSvgDocument([text({ style: undefined })], { mode: "laser", textStyles: styles });
      expect((plain.match(/Z"/g) ?? []).length).toBe(0); // stroke font: open single-line strokes
    } finally {
      unregisterTtfFont("Testy");
    }
    expect(ttfFontFor("ttf:Testy")).toBeUndefined();
  });
});

describe("TXTEXP", () => {
  it("replaces texts with outlines (registered font) or strokes in one undo step, and leaves a text no font can draw", async () => {
    const { SketchDocument } = await import("./document");
    const { CommandBus } = await import("./commands");
    const { explodeTextCommands } = await import("./textOutline");
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "textStyles", record: { name: "Cut", font: "ttf:Testy" } });
    const base = { type: "text" as const, at: { x: 0, y: 0 }, height: 7, rotation: 0 };
    bus.execute({ type: "add-entity", entity: { ...base, id: "a", text: "IO", style: "Cut" } });
    bus.execute({ type: "add-entity", entity: { ...base, id: "b", text: "AB" } });
    bus.execute({ type: "add-entity", entity: { ...base, id: "c", text: "\u4e2d", style: "Cut" } });
    registerTtfFont(font());
    try {
      const r = explodeTextCommands(doc, ["a", "b", "c"]);
      expect([r.exploded, r.skipped]).toEqual([2, 1]);
      bus.execute(r.command!);
      const all = doc.all();
      expect(all.some((e) => e.id === "a" || e.id === "b")).toBe(false);
      expect(all.find((e) => e.id === "c")?.type).toBe("text");
      const closed = all.filter((e) => e.type === "polyline" && e.closed).length;
      expect(closed).toBe(3); // I, O, O's hole; the stroke font's A and B are open strokes
      bus.undo();
      expect(doc.all().map((e) => e.id).sort()).toEqual(["a", "b", "c"]);
    } finally {
      unregisterTtfFont("Testy");
    }
  });
});
