/**
 * F-08: a supplier's PDF is a drawing with a logo, hatched sections and, often, text in a font that says nothing about
 * its letters. The logo must land in its box the right way up, the hatching must become a hatch with the same lines
 * (not a black block), and the lettering must stay visible. Pictures are also where a small file asks for gigabytes.
 */
import { describe, expect, it } from "vitest";
import type { Entity, HatchEntity, ImageEntity } from "../entities";
import { bytesToBase64, encodePng } from "../eps/png";
import { hatchArt } from "../hatch/render";
import { dataUrlBytes, decodePng } from "../image/codec";
import { deflate } from "../image/deflate";
import { fakeJpeg } from "../image/testImages";
import "../kinds/builtin";
import { kindBounds } from "../kinds/registry";
import { buildCff, buildTtf, buildType1 } from "../testFonts";
import { importPdf } from "./index";
import { enc, pageDoc, type Obj } from "./testPdf";

const K = 25.4 / 72;
const images = (es: Entity[]) => es.filter((e): e is ImageEntity => e.type === "image");
const hatches = (es: Entity[]) => es.filter((e): e is HatchEntity => e.type === "hatch");
const box = (e: Entity) => {
  const b = kindBounds(e)!;
  return [b.minX, b.minY, b.maxX, b.maxY].map((v) => Math.round((v / K) * 1000) / 1000);
};
const px = (e: ImageEntity) => Array.from(decodePng(dataUrlBytes(e.dataUrl)!.bytes)!.rgba);
const withImage = (dict: string, data: Uint8Array | string, content = "q 20 0 0 10 30 40 cm /I Do Q", extra: Obj[] = []) =>
  importPdf(pageDoc(content, "/XObject << /I 5 0 R >>", { extraObjs: [{ dict: `/Type /XObject /Subtype /Image ${dict}`, data }, ...extra] }));

describe("PDF import: pictures", () => {
  it("Flate RGB with a predictor lands in its box, first row on top", () => {
    const rgb = [255, 0, 0, 0, 255, 0, 0, 0, 255, 9, 8, 7];
    const rows = Uint8Array.from([0, ...rgb.slice(0, 6), 2, ...rgb.slice(6).map((v, i) => (v - rgb[i]!) & 255)]);
    const r = withImage("/Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /Columns 2 >>", deflate(rows));
    const [im] = images(r.entities);
    expect(box(im!)).toEqual([30, 40, 50, 50]);
    expect(px(im!)).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 9, 8, 7, 255]);
    expect(r.warnings).toEqual([]);
  });

  it("a JPEG is kept byte for byte, behind a transport filter too", () => {
    const jpg = fakeJpeg(8, 4, 3);
    const want = "data:image/jpeg;base64," + bytesToBase64(jpg);
    expect(images(withImage("/Width 8 /Height 4 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /DCTDecode", jpg).entities)[0]!.dataUrl).toBe(want);
    expect(images(withImage("/Width 8 /Height 4 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter [/FlateDecode /DCTDecode]", deflate(jpg)).entities)[0]!.dataUrl).toBe(want);
  });

  it("indexed, inverted gray, colour key and stencil", () => {
    const one = (dict: string, data: string, content?: string) => px(images(withImage(`/Width 2 /Height 1 ${dict}`, data, content).entities)[0]!);
    expect(one("/BitsPerComponent 1 /ColorSpace [/Indexed /DeviceRGB 1 <102030ff8000>]", "\x40")).toEqual([16, 32, 48, 255, 255, 128, 0, 255]);
    expect(one("/BitsPerComponent 8 /ColorSpace /DeviceGray /Decode [1 0]", "\x00\xff")).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
    expect(one("/BitsPerComponent 8 /ColorSpace /DeviceGray /Mask [255 255]", "\x00\xff")).toEqual([0, 0, 0, 255, 0, 0, 0, 0]);
    expect(one("/ImageMask true /BitsPerComponent 1", "\x40", "1 0 0 rg 10 0 0 10 0 0 cm /I Do")).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
  });

  it("a soft mask becomes transparency", () => {
    const r = withImage("/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /SMask 6 0 R", "\x10\x20", undefined, [{ dict: "/Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", data: "\x80\xff" }]);
    expect(px(images(r.entities)[0]!)).toEqual([16, 16, 16, 128, 32, 32, 32, 255]);
  });

  it("an inline picture whose samples spell the end marker", () => {
    const r = importPdf(pageDoc("q 10 0 0 10 0 0 cm BI /W 4 /H 1 /BPC 8 /CS /G ID  EI EI Q 5 5 m 9 9 l S"));
    expect(px(images(r.entities)[0]!).filter((_, i) => i % 4 === 0)).toEqual([32, 69, 73, 32]);
    expect(r.entities.at(-1)!.type).toBe("polyline");
  });

  it("a rectangular clip crops the pixels; a hidden layer hides them", () => {
    const r = withImage("/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", "\x10\x20", "0 0 40 100 re W n 20 0 0 10 30 40 cm /I Do");
    expect(box(images(r.entities)[0]!)).toEqual([30, 40, 40, 50]);
    expect(px(images(r.entities)[0]!)).toEqual([16, 16, 16, 255]);
    expect(images(withImage("/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", "\x10\x20", "0 0 9 9 re W n 20 0 0 10 30 40 cm /I Do").entities)).toEqual([]);
  });

  it("unsupported, damaged and enormous pictures are skipped with a warning, quickly", () => {
    const t = performance.now();
    expect(withImage("/Width 2 /Height 1 /Filter /JPXDecode", "xx").warnings.join()).toContain("JPX");
    for (const dict of ["/Width 1000000000 /Height 1000000000", "/Width -1 /Height 4", "", "/Width 3 /Height 3 /BitsPerComponent 5 /ColorSpace /DeviceGray", "/Width 3 /Height 3 /BitsPerComponent 8 /ColorSpace /Pattern", "/Width 3 /Height 3 /Filter /DCTDecode"]) {
      const r = withImage(dict, "x");
      expect(images(r.entities)).toEqual([]);
      expect(r.warnings.join()).toMatch(/skipped/);
    }
    // Its own soft mask, and one picture drawn thousands of times.
    withImage("/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /SMask 5 0 R", "ab");
    withImage("/Width 8000 /Height 9000 /BitsPerComponent 8 /ColorSpace /DeviceGray", "ab", "9 0 0 9 0 0 cm " + "/I Do ".repeat(5000));
    expect(performance.now() - t).toBeLessThan(15_000);
  }, 30_000);
});

describe("PDF import: tiling patterns", () => {
  const tiled = (cell: string, opts: { box?: string; step?: string; matrix?: string; paint?: number; set?: string; res?: string } = {}) =>
    importPdf(
      pageDoc(`/Pattern cs ${opts.set ?? ""} /P scn 10 10 60 40 re f`, "/Pattern << /P 5 0 R >> /ColorSpace << /U [/Pattern /DeviceRGB] >>", {
        extraObjs: [{ dict: `/PatternType 1 /PaintType ${opts.paint ?? 1} /TilingType 1 /BBox [${opts.box ?? "0 0 10 10"}] ${opts.step ?? "/XStep 10 /YStep 10"} /Matrix [${opts.matrix ?? "1 0 0 1 0 0"}] /Resources << >>`, data: cell }],
      }),
    );
  /** Total length of the hatch strokes, in points. */
  const ink = (h: HatchEntity) => {
    const art = hatchArt(h)!.paint;
    if (art.kind !== "lines") throw new Error(art.kind);
    const s = art.segments;
    let sum = 0;
    for (let i = 0; i < s.length; i += 4) sum += Math.hypot(s[i + 2]! - s[i]!, s[i + 3]! - s[i + 1]!);
    return sum / K;
  };

  it("horizontal lines become one continuous family at the right spacing and height", () => {
    const h = hatches(tiled("1 0 0 RG 0.5 w 0 3 m 10 3 l S").entities)[0]!;
    expect(h.color).toBe("#ff0000");
    expect(h.paint.kind === "pattern" && h.paint.def).toHaveLength(1);
    expect(ink(h)).toBeCloseTo(4 * 60, 3); // y = 13, 23, 33, 43
    const art = hatchArt(h)!.paint;
    if (art.kind === "lines") expect(Math.min(...[1, 5, 9, 13].map((i) => art.segments[i]! / K))).toBeCloseTo(13, 4);
  });

  it("the usual 45 degree cell, drawn in three pieces across its corners, is one unbroken line", () => {
    const h = hatches(tiled("-2 -2 m 12 12 l S -2 8 m 2 12 l S 8 -2 m 12 2 l S").entities)[0]!;
    const def = h.paint.kind === "pattern" ? h.paint.def! : [];
    expect(def).toHaveLength(1);
    expect(def[0]!.dashes).toEqual([]);
    expect(def[0]!.angle).toBeCloseTo(45);
    // Area over spacing: 60 x 40 over 10 / sqrt 2.
    expect(ink(h) / ((60 * 40 * Math.SQRT2) / 10)).toBeCloseTo(1, 1);
  });

  it("bricks: dashes, two directions, a scaled and turned cell", () => {
    const cell = "0 0 m 20 0 l S 0 5 m 20 5 l S 0 0 m 0 5 l S 10 5 m 10 10 l S";
    const straight = hatches(tiled(cell, { box: "0 0 20 10", step: "/XStep 20 /YStep 10" }).entities)[0]!;
    // Per cell (200 pt2): 40 of courses, 10 of joints.
    expect(ink(straight) / ((60 * 40 * 50) / 200)).toBeCloseTo(1, 1);
    const turned = hatches(tiled(cell, { box: "0 0 20 10", step: "/XStep 20 /YStep 10", matrix: "0.4 0.3 -0.3 0.4 1 2" }).entities)[0]!;
    expect(ink(turned) / ((60 * 40 * 50 * 2) / 200)).toBeCloseTo(1, 1);
  });

  it("an uncoloured pattern takes the colour it is given; a painted cell is the background", () => {
    const u = importPdf(pageDoc("/U cs 0 0 1 /P scn 10 10 60 40 re f", "/Pattern << /P 5 0 R >> /ColorSpace << /U [/Pattern /DeviceRGB] >>", { extraObjs: [{ dict: "/PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 5 5] /XStep 5 /YStep 5 /Resources << >>", data: "0 2 m 5 2 l S" }] }));
    expect(hatches(u.entities)[0]!.color).toBe("#0000ff");
    const b = hatches(tiled("1 1 0 rg 0 0 10 10 re f 0 3 m 10 3 l S").entities)[0]!;
    expect([b.backgroundColor, b.paint.kind]).toEqual(["#ffff00", "pattern"]);
  });

  it("anything else becomes the average colour, with a warning", () => {
    const r = tiled("0 0 5 10 re f"); // half black, half paper
    const e = r.entities.find((x) => "fill" in x && x.fill) as { fill?: string };
    expect(e.fill).toBe("#808080");
    expect(r.warnings.join()).toMatch(/average colour/);
  });

  it("hostile cells: endless, empty, drawing themselves", () => {
    for (const [cell, o] of [["", {}], ["0 0 m 10 10 l S ".repeat(5000), {}], ["/Pattern cs /P scn 0 0 5 5 re f", { res: "x" }], ["0 0 m 5 5 l S", { step: "/XStep 0 /YStep 0" }], ["0 0 m 5 5 l S", { matrix: "0 0 0 0 0 0" }], ["0 0 m 1 7.123 l S", {}], ["q q q Q Q Q Q Q Q", {}]] as const) {
      const r = tiled(cell, o as object);
      expect(r.error).toBeUndefined();
      expect(r.entities.length).toBeGreaterThan(0);
      expect(JSON.stringify(r.entities)).not.toMatch(/null|NaN/);
    }
  });
});

describe("PDF import: text without a Unicode mapping", () => {
  const T1_BAR = "50 600 hsbw 50 0 rmoveto 100 hlineto 700 vlineto -100 hlineto closepath endchar";
  const T2_BAR = "100 0 rmoveto 100 hlineto 700 vlineto -100 hlineto endchar";
  const ttf = buildTtf([{ advance: 500 }, { advance: 600, contours: [[[100, 0], [200, 0], [200, 700], [100, 700]]] }], {}, "T", 700, ["head", "maxp", "hhea", "hmtx", "loca", "glyf"]);
  const type0 = (sub: string, file: string, data: Uint8Array, str: string, more: Obj[] = [], extra = "") =>
    importPdf(
      pageDoc(`BT /F 100 Tf 1 0 0 1 20 10 Tm <${str}> Tj ET`, "/Font << /F 5 0 R >>", {
        extraObjs: ["<< /Type /Font /Subtype /Type0 /BaseFont /X /Encoding /Identity-H /DescendantFonts [6 0 R] >>", `<< /Type /Font /Subtype /${sub} /DW 600 /FontDescriptor 7 0 R ${extra} >>`, `<< /Type /FontDescriptor /${file} 8 0 R >>`, { dict: "/Subtype /CIDFontType0C", data }, ...more],
      }),
    );

  it("CID fonts: TrueType, through a glyph map, and CFF", () => {
    const r = type0("CIDFontType2", "FontFile2", ttf, "00010001");
    expect(box(hatches(r.entities)[0]!)).toEqual([30, 10, 100, 80]);
    expect(r.warnings.join()).toMatch(/outlines/);
    expect(box(hatches(type0("CIDFontType2", "FontFile2", ttf, "0003", [{ dict: "", data: "\0\0\0\0\0\0\0\x01" }], "/CIDToGIDMap 9 0 R").entities)[0]!)).toEqual([30, 10, 40, 80]);
    const cff = Uint8Array.from(buildCff({ glyphs: ["endchar", T2_BAR], charset: [77], cid: { fds: [[]], select: [0, 0] } }));
    expect(box(hatches(type0("CIDFontType0", "FontFile3", cff, "004D").entities)[0]!)).toEqual([30, 10, 40, 80]);
  });

  it("a simple font whose codes mean nothing; the same font with readable codes stays text", () => {
    const font = buildType1("L", { g1: T1_BAR, A: T1_BAR }, { encoding: "256 array 0 1 255 {1 index exch /.notdef put} for dup 2 /g1 put dup 65 /A put readonly def" });
    const show = (s: string) =>
      importPdf(pageDoc(`BT /F 100 Tf 20 10 Td (${s}) Tj ET`, "/Font << /F 5 0 R >>", { extraObjs: ["<< /Type /Font /Subtype /Type1 /BaseFont /L /FirstChar 0 /Widths [0 0 600] /FontDescriptor 6 0 R >>", "<< /Type /FontDescriptor /FontFile 7 0 R >>", { dict: "", data: font }] })).entities;
    expect(box(show("\\002\\002")[0]!)).toEqual([30, 10, 100, 80]);
    expect(show("A").map((e) => e.type)).toEqual(["text"]);
  });

  it("a damaged font program leaves the old warning", () => {
    const r = type0("CIDFontType2", "FontFile2", enc("nonsense"), "0001");
    expect(r.entities).toEqual([]);
    expect(r.warnings.join()).toMatch(/no Unicode mapping/);
    for (let n = 0; n < ttf.length; n += 11) type0("CIDFontType2", "FontFile2", ttf.subarray(0, n), "0001");
  });
});

it("a PNG written here reads back (guards the helpers above)", () => {
  expect(decodePng(encodePng(1, 1, Uint8Array.of(1, 2, 3, 255)))!.rgba[2]).toBe(3);
});
