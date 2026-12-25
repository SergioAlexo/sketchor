/**
 * F-01 / F-08: most PostScript files and many PDFs carry their lettering as Type 1 fonts - an encrypted dictionary of
 * small stack programs. A key applied from the wrong byte, a subroutine that loses its operands or a flex read as six
 * moves gives letters nobody can read, on the part. The bytes come from strangers: damage must end in "no font".
 */
import { describe, expect, it } from "vitest";
import { parseCff } from "./cff";
import { buildCff, buildType1 } from "./testFonts";
import { parseType1 } from "./type1";

const BAR = "50 600 hsbw 50 0 rmoveto 100 hlineto 700 vlineto -100 hlineto closepath endchar";
const BAR_PTS = [[[100, 0], [200, 0], [200, 700], [100, 700]]];
const pts = (f: ReturnType<typeof parseType1>, g: string) => f!.contours(g).map((c) => c.map((p) => (p.on ? [p.x, p.y] : [p.x, p.y, 3])));

describe("Type 1 fonts", () => {
  it.each([["binary", {}], ["hexadecimal", { hex: true }], ["PFB segments", { pfb: true }]])("reads a glyph, its width and the encoding (%s)", (_n, o) => {
    const f = parseType1(buildType1("T", { ".notdef": "0 500 hsbw endchar", I: BAR }, { ...o, encoding: "256 array 0 1 255 {1 index exch /.notdef put} for\ndup 7 /I put\nreadonly def" }));
    expect(pts(f, "I")).toEqual(BAR_PTS);
    expect(f!.advance("I")).toBe(600);
    expect(f!.encoding[7]).toBe("I");
    expect(f!.matrix).toEqual([0.001, 0, 0, 0.001, 0, 0]);
    expect(f!.contours("missing")).toEqual([]);
  });

  it("StandardEncoding names the codes", () => {
    const f = parseType1(buildType1("T", { quoteright: BAR }))!;
    expect([f.encoding[39], f.encoding[65], f.encoding[200]]).toEqual(["quoteright", "A", "dieresis"]);
  });

  it("subroutines, div and the shorthand curves", () => {
    const f = parseType1(buildType1("T", { a: "0 500 hsbw 100 0 rmoveto 0 callsubr 200 2 div hlineto 10 20 30 40 vhcurveto 10 20 30 40 hvcurveto closepath endchar" }, { subrs: ["0 10 rlineto return"] }));
    expect(pts(f, "a")).toEqual([[[100, 0], [100, 10], [200, 10], [200, 20, 3], [220, 50, 3], [260, 50], [270, 50, 3], [290, 80, 3], [290, 120]]]);
  });

  it("flex: seven moves through the othersubrs are two curves", () => {
    const subrs = ["3 0 callothersubr pop pop setcurrentpoint return", "0 1 callothersubr return", "0 2 callothersubr return"];
    const flex = "1 callsubr 50 0 rmoveto 2 callsubr -40 0 rmoveto 2 callsubr 10 5 rmoveto 2 callsubr 30 5 rmoveto 2 callsubr 30 0 rmoveto 2 callsubr 10 -5 rmoveto 2 callsubr 10 -5 rmoveto 2 callsubr 50 100 0 0 callsubr";
    const f = parseType1(buildType1("T", { a: `0 500 hsbw 0 0 rmoveto ${flex} 200 vlineto closepath endchar` }, { subrs }));
    expect(pts(f, "a")).toEqual([[[0, 0], [10, 0, 3], [20, 5, 3], [50, 10], [80, 10, 3], [90, 5, 3], [100, 0], [100, 200]]]);
  });

  it("seac puts an accent over its letter", () => {
    const f = parseType1(buildType1("T", { a: BAR, acute: "20 300 hsbw 0 0 rmoveto 10 hlineto 10 vlineto closepath endchar", aacute: "50 600 hsbw 20 80 500 97 194 seac" }))!;
    expect(pts(f, "aacute")).toEqual([...BAR_PTS, [[130, 500], [140, 500], [140, 510]]]);
    expect(f.advance("aacute")).toBe(600);
  });

  it("damaged and hostile fonts end, and never throw", () => {
    const good = buildType1("T", { I: BAR });
    expect(parseType1(new Uint8Array(0))).toBeNull();
    for (let n = 0; n < good.length; n += 13) {
      const f = parseType1(good.subarray(0, n));
      for (const g of f?.names ?? []) f!.contours(g);
    }
    const bomb = parseType1(buildType1("T", { a: "0 1 hsbw 0 callsubr endchar", b: "0 1 hsbw 0 0 0 98 98 seac" }, { subrs: Array.from({ length: 9 }, (_, i) => `${`${i + 1} callsubr `.repeat(12)} 1 1 rlineto return`) }))!;
    const t = performance.now();
    expect(bomb.contours("a").flat().length).toBeLessThan(70_000);
    expect(bomb.contours("b")).toEqual([]);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});

describe("a CFF font without an OpenType wrapper", () => {
  it("finds glyphs by name, by the standard encoding and by CID", () => {
    const f = parseCff(Uint8Array.from(buildCff({ glyphs: ["endchar", "100 0 rmoveto 100 hlineto 700 vlineto endchar"], charset: [34] })), 1000)!;
    expect([f.name, f.nameOf(1), f.glyphOfName("A"), f.glyphOfCode(65), f.glyphOfName("B")]).toEqual(["T", "A", 1, 1, 0]);
    const cid = parseCff(Uint8Array.from(buildCff({ glyphs: ["endchar", "0 0 rmoveto 5 hlineto 5 vlineto endchar"], charset: [900], cid: { fds: [[]], select: [0, 0] } })), 1000)!;
    expect([cid.cidKeyed, cid.glyphOfCid(900), cid.glyphOfCid(1), cid.contours(1).length]).toEqual([true, 1, 0, 1]);
  });
});
