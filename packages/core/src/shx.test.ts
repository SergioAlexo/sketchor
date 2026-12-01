/**
 * D-01: SHX shape fonts are what most DXF text styles name (romans, simplex, isocp...). When a user loads theirs, a
 * laser engraves and TXTEXP explodes with the real lettering - so every shape code has to land the pen where
 * AutoCAD would, or letters come out skewed, with arcs on the wrong side, or overlapping their neighbours. The file
 * comes from the user, so damaged and hostile input (self-referencing subshapes, truncation) must terminate with a
 * result. The fonts are built byte by byte here: no font files in the repo.
 */
import { describe, expect, it } from "vitest";
import type { Point } from "./geometry";
import type { TextEntity } from "./entities";
import "./kinds/builtin";
import { parseShx, registerShxFont, shxFontFor, shxTextStrokes, unregisterShxFont } from "./shx";
import { entitiesToSvgDocument } from "./svg";
import { textAsGeometry } from "./textOutline";

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const le16 = (v: number) => [v & 255, (v >> 8) & 255];
const le32 = (v: number) => [...le16(v & 0xffff), ...le16(v >>> 16)];

/** A regular "shapes 1.0" font: shape 0 is the font info (name, above 10, below 2). */
function regular(shapes: Record<number, number[]>, above = 10): Uint8Array {
  const defs: [number, number[]][] = [[0, [...ascii("TESTFONT"), 0, above, 2, 0, 0]], ...Object.entries(shapes).map(([k, v]) => [Number(k), [...ascii("S"), 0, ...v]] as [number, number[]])];
  const out = [...ascii("AutoCAD-86 shapes 1.0\r\n"), 0x1a, ...le16(0), ...le16(255), ...le16(defs.length)];
  for (const [n, d] of defs) out.push(...le16(n), ...le16(d.length));
  for (const [, d] of defs) out.push(...d);
  return new Uint8Array(out);
}

function unifont(shapes: Record<number, number[]>): Uint8Array {
  const info = [...ascii("UNI"), 0, 10, 2, 0, 0, 0, 0];
  const out = [...ascii("AutoCAD-86 unifont 1.0\r\n"), 0x1a, ...le32(Object.keys(shapes).length + 1), ...le16(info.length), ...info];
  for (const [k, v] of Object.entries(shapes)) {
    const d = [0, ...v];
    out.push(...le16(Number(k)), ...le16(d.length), ...d);
  }
  return new Uint8Array(out);
}

const L = 76, O = 79, A = 65, B = 66, V = 86, R = 82;
const SHAPES: Record<number, number[]> = {
  // L: pen up to (0,10), down to (0,0), east 6, pen up east 2.
  [L]: [2, 0xa4, 1, 0xac, 0x60, 2, 0x20, 0],
  // O: full octant circle radius 5 starting at the bottom (octant 6), then on to x = 8.
  [O]: [2, 0x30, 1, 10, 5, 0x60, 2, 0x50, 0],
  // A: the L as a subshape.
  [A]: [7, L, 0],
  // B: a bulge-1 arc (half circle) from (0,0) to (10,0).
  [B]: [12, 10, 0, 127, 0],
  // V: the first vector is vertical-text only and skipped.
  [V]: [14, 0x44, 0x40, 0],
  // R: a subshape that is itself.
  [R]: [7, R, 0x10, 0],
};
const font = () => {
  const r = parseShx(regular(SHAPES));
  if (!r.font) throw new Error(r.error);
  return r.font;
};
const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
const bounds = (pts: Point[]) => ({ minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)), minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)) });

describe("SHX reader", () => {
  it("reads the font name and cap height; vectors and pen up/down give the strokes and the advance", () => {
    const f = font();
    expect(f.name).toBe("TESTFONT");
    expect(f.above).toBe(10);
    const g = f.glyph(L)!;
    expect(g.advance).toBe(8);
    expect(g.strokes).toHaveLength(1);
    expect(g.strokes[0]).toEqual([{ x: 0, y: 10 }, { x: 0, y: 0 }, { x: 6, y: 0 }]);
  });

  it("an 8-octant arc is a full circle about the right centre", () => {
    const g = font().glyph(O)!;
    const b = bounds(g.strokes.flat());
    expect([b.minX, b.maxX, b.minY, b.maxY].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([-2, 8, 0, 10]);
    expect(g.advance).toBeCloseTo(8, 9);
  });

  it("subshapes draw the referenced shape; a self-referencing one terminates", () => {
    expect(font().glyph(A)!.strokes).toEqual(font().glyph(L)!.strokes);
    const r = font().glyph(R)!;
    expect(r.advance).toBeGreaterThan(0);
  });

  it("a positive bulge arcs counter-clockwise (below the chord when going east)", () => {
    const pts = font().glyph(B)!.strokes.flat();
    expect(bounds(pts).minY).toBeCloseTo(-5, 6);
    expect(near(pts[pts.length - 1]!, { x: 10, y: 0 })).toBe(true);
  });

  it("code 14 skips the vertical-text-only command", () => {
    expect(font().glyph(V)!.strokes).toEqual([[{ x: 0, y: 0 }, { x: 4, y: 0 }]]);
  });

  it("unifont files map Unicode code points (Cyrillic here)", () => {
    const f = parseShx(unifont({ 0x414: [0x40, 0] })).font!;
    expect(f.name).toBe("UNI");
    expect(f.glyph(0x414)!.advance).toBe(4);
  });

  it("text: capitals are the text height, characters advance, missing ones are reported", () => {
    const t = shxTextStrokes(font(), "LL?", 5);
    expect(t.missing).toEqual(["?"]);
    expect(t.strokes[1]![0]).toEqual({ x: 4, y: 5 });
  });

  it("damaged and hostile files return an error or a usable font, never throw", () => {
    const good = regular(SHAPES);
    for (const bad of [new Uint8Array(0), good.slice(0, 20), good.slice(0, good.length - 7), new Uint8Array(500).fill(0x1a), new TextEncoder().encode("AutoCAD-86 bigfont 1.0\r\n\x1a....")]) {
      const r = parseShx(bad);
      if (r.font) for (const c of [L, O, A, B, V, R]) r.font.glyph(c);
      else expect(typeof r.error).toBe("string");
    }
    expect(parseShx(new TextEncoder().encode("AutoCAD-86 bigfont 1.0\r\n\x1a")).error).toMatch(/Big fonts/);
  });
});

describe("SHX in output", () => {
  const text = (o: Partial<TextEntity> = {}): TextEntity => ({ id: "t", type: "text", at: { x: 100, y: 0 }, text: "LO", height: 5, rotation: 0, style: "Romans", ...o });

  it("a shx: style with a loaded font engraves its lettering; without the font the built-in strokes stand in", () => {
    registerShxFont("romans.shx", font());
    try {
      expect(shxFontFor("shx:ROMANS")).toBeDefined();
      const geo = textAsGeometry(text(), "shx:romans")!;
      const pts = geo.flatMap((e) => (e.type === "polyline" ? e.points : []));
      expect(bounds(pts).maxY).toBeCloseTo(5, 9);
      // L from x = 100 (advance 8 x 0.5 = 4), then the O's circle (-2..8 x 0.5) from 104: 103..108.
      expect(bounds(pts).minX).toBeCloseTo(100, 9);
      expect(bounds(pts).maxX).toBeCloseTo(108, 6);
      const svg = entitiesToSvgDocument([text()], { mode: "laser", textStyles: [{ name: "Romans", font: "shx:romans", height: 0, widthFactor: 1, oblique: 0, backwards: false, upsideDown: false }] });
      expect(svg).not.toContain("<text");
    } finally {
      unregisterShxFont("romans");
    }
    expect(textAsGeometry(text(), "shx:romans")).not.toBeNull(); // built-in stroke font
  });
});

describe("SHX on the canvas", () => {
  it("a text in a loaded shx: style is drawn as its strokes (same lettering as the engraving), else as canvas text", async () => {
    const { drawEntity } = await import("./render2d/entity");
    const record = () => {
      const calls = { lineTo: 0, fillText: 0 };
      const ctx = new Proxy({} as Record<string, unknown>, {
        get(t, k) {
          if (k in t) return t[k as string];
          if (k === "lineTo" || k === "fillText") return () => calls[k]++;
          if (k === "measureText") return () => ({ width: 0 });
          return () => {};
        },
        set(t, k, v) {
          t[k as string] = v;
          return true;
        },
      }) as unknown as CanvasRenderingContext2D;
      return { ctx, calls };
    };
    const env = { ink: "#fff", bg: "#000", textStyle: (n: string) => (n === "Romans" ? { name: "Romans", font: "shx:romans" } : undefined) };
    const view = { ox: 0, oy: 0, scale: 10 } as never;
    const t: TextEntity = { id: "t", type: "text", at: { x: 0, y: 0 }, text: "LO", height: 5, rotation: 0, style: "Romans" };
    registerShxFont("romans", font());
    try {
      const a = record();
      drawEntity(a.ctx, view, t, "#fff", 1, env);
      expect(a.calls.fillText).toBe(0);
      expect(a.calls.lineTo).toBeGreaterThan(10);
    } finally {
      unregisterShxFont("romans");
    }
    const b = record();
    drawEntity(b.ctx, view, { ...t, id: "t2" }, "#fff", 1, env);
    expect(b.calls.fillText).toBe(1);
  });
});

describe("loaded fonts in PDF and EPS", () => {
  it("a text in a loaded shx: style is written as its lettering; other texts stay real text", async () => {
    const { entitiesToEps } = await import("./eps/export");
    const { drawEntitiesToPdf } = await import("./entitiesPdf");
    const { PdfBuilder } = await import("./pdf");
    const styles = [{ name: "Romans", font: "shx:romans" }];
    const t: TextEntity = { id: "t", type: "text", at: { x: 0, y: 0 }, text: "LO", height: 5, rotation: 0, style: "Romans" };
    const plain: TextEntity = { ...t, id: "p", text: "plain", style: undefined, at: { x: 0, y: 20 } };
    registerShxFont("romans", font());
    try {
      const eps = entitiesToEps([t, plain], { textStyles: styles });
      expect(eps).not.toContain("(LO)");
      expect(eps).toContain("(plain)");
      const pdf = new PdfBuilder();
      drawEntitiesToPdf(pdf, [t, plain], { x: 0, y: 0, width: 300, height: 300 }, { textStyles: styles });
      const raw = new TextDecoder("latin1").decode(pdf.bytes());
      expect(raw).not.toContain("(LO) Tj");
      expect(raw).toContain("(plain) Tj");
    } finally {
      unregisterShxFont("romans");
    }
    // Font not loaded: the text stays text.
    expect(entitiesToEps([t], { textStyles: styles })).toContain("(LO)");
  });
});
