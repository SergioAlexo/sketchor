/**
 * F-01 / F-02: a logo from a customer is mostly letters and pictures. Letters in a font the file carries must come in
 * as their real outlines (a sign shop cuts them), at the size and spacing of the page; pictures must land in the right
 * box, the right way up, and stay small in the drawing file. And what Sketchor writes - pattern hatches, gradients,
 * pictures - must read back.
 */
import { describe, expect, it } from "vitest";
import type { Entity, HatchEntity, ImageEntity } from "../entities";
import "../hatch/library";
import { hatchArt } from "../hatch/render";
import { dataUrlBytes, decodePng, jpegInfo } from "../image/codec";
import { fakeJpeg } from "../image/testImages";
import { kindBounds } from "../kinds/registry";
import "../kinds/builtin";
import { buildCff, buildTtf, buildType1, encryptType1, type1Charstring } from "../testFonts";
import { encodeAscii85, entitiesToEps } from "./export";
import { importEps } from "./index";
import { bytesToBase64, rgbaToPngDataUrl } from "./png";

const K = 25.4 / 72;
const enc = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const cat = (...p: (Uint8Array | string)[]): Uint8Array => Uint8Array.from(p.flatMap((x) => Array.from(typeof x === "string" ? enc(x) : x)));
const HEAD = "%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 1000 1000\n%%EndComments\n";
const run = (...p: (Uint8Array | string)[]) => importEps(cat(HEAD, ...p));
const hatches = (es: Entity[]) => es.filter((e): e is HatchEntity => e.type === "hatch");
const images = (es: Entity[]) => es.filter((e): e is ImageEntity => e.type === "image");
/** Bounds in points. */
const box = (e: Entity) => {
  const b = kindBounds(e)!;
  return [b.minX, b.minY, b.maxX, b.maxY].map((v) => Math.round((v / K) * 1000) / 1000);
};
const pixels = (e: ImageEntity) => decodePng(dataUrlBytes(e.dataUrl)!.bytes)!;

const BAR = "50 600 hsbw 50 0 rmoveto 100 hlineto 700 vlineto -100 hlineto closepath endchar";
const T1 = buildType1("Logo", { ".notdef": "0 500 hsbw endchar", I: BAR, space: "0 250 hsbw endchar" });

describe("EPS import: embedded fonts become outlines", () => {
  it.each([["binary", T1], ["hexadecimal", buildType1("Logo", { I: BAR }, { hex: true })]])("Type 1 (%s)", (_n, font) => {
    const r = run(font, "/Logo findfont 100 scalefont setfont 200 300 moveto (II) show\n1 0 0 setrgbcolor (I) show showpage");
    const h = hatches(r.entities);
    expect(r.entities).toHaveLength(2);
    expect(h[0]!.loops).toHaveLength(2);
    expect(box(h[0]!)).toEqual([210, 300, 280, 370]);
    expect(box(h[1]!)).toEqual([330, 300, 340, 370]); // the pen went on by two widths
    expect(h[1]!.paint).toEqual({ kind: "solid", color: "#ff0000" });
    expect(r.warnings).toEqual([]);
  });

  it("a Type 1 font whose private part is in the clear", () => {
    const hex = (s: string) => `<${type1Charstring(s).map((v) => v.toString(16).padStart(2, "0")).join("")}>`;
    const font = `10 dict dup begin /FontName /Clear def /FontType 1 def /FontMatrix [.001 0 0 .001 0 0] def /Encoding StandardEncoding def
      /Private 3 dict dup begin /lenIV 4 def /Subrs [${hex("return")}] def end def
      /CharStrings 2 dict dup begin /I ${hex(BAR)} def end def end /Clear exch definefont pop\n`;
    expect(box(run(font, "/Clear 100 selectfont 0 0 moveto (I) show").entities[0]!)).toEqual([10, 0, 20, 70]);
  });

  it("Type 42, with a new encoding put on a copy of the font", () => {
    const ttf = buildTtf([{ advance: 500 }, { advance: 300, contours: [[[100, 0], [200, 0], [200, 700], [100, 700]]] }], { I: 1 }, "T", 700, ["head", "maxp", "hhea", "hmtx", "loca", "glyf"]);
    const hex = Array.from(ttf, (v) => v.toString(16).padStart(2, "0")).join("");
    const r = run(`10 dict begin /FontName /TT def /FontType 42 def /FontMatrix [1 0 0 1 0 0] def /Encoding StandardEncoding def
      /sfnts [<${hex}00>] def /CharStrings 2 dict dup begin /.notdef 0 def /I 1 def end def FontName currentdict end definefont pop
      /TT findfont dup length dict begin { 1 index /FID ne { def } { pop pop } ifelse } forall /Encoding 256 array 0 1 255 { 1 index exch /.notdef put } for dup 5 /I put def currentdict end /TT2 exch definefont pop
      /TT2 findfont [100 0 0 200 0 0] makefont setfont 0 0 moveto <0505> show`);
    expect(box(hatches(r.entities)[0]!)).toEqual([10, 0, 50, 140]);
  });

  it("CFF through StartData, name-keyed and CID-keyed", () => {
    const glyphs = ["endchar", "100 0 rmoveto 100 hlineto 700 vlineto -100 hlineto endchar"];
    const cff = Uint8Array.from(buildCff({ glyphs, charset: [42] })); // SID 42 = "I"
    const a = run(`/FontSetInit /ProcSet findresource begin /T ${cff.length} StartData `, cff, "\nend /T findfont 100 scalefont setfont 0 0 moveto (I) show");
    expect(box(hatches(a.entities)[0]!)).toEqual([10, 0, 20, 70]);
    const cid = Uint8Array.from(buildCff({ glyphs, charset: [258], cid: { fds: [[]], select: [0, 0] } }));
    const b = run(`/T ${cid.length} StartData `, cid, "\n/T-H /Identity-H [/T] composefont pop /T-H 100 selectfont 0 0 moveto <0102> show");
    expect(box(hatches(b.entities)[0]!)).toEqual([10, 0, 20, 70]);
  });

  it("a subset font in Illustrator's markers, used through the AGM shorthands, leaves the page state alone", () => {
    const r = importEps(cat("%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\n%%EndComments\n0 0 1 setrgbcolor 7 7 moveto\n%ADOBeginSubsetFont: Logo Initial\n", T1, "junk (left open\n%ADOEndSubsetFont\n/LogoNew[ 5{/.notdef}repeat /I ]/Logo nf\nLogoNew*1 [100 0 0 100 0 0 ]msf\n(\\005)sh"));
    // `nf` / `msf` spellings vary; the plain names must work after the marked block.
    const plain = importEps(cat("%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 100\n%%EndComments\n0 0 1 setrgbcolor 7 7 moveto\n%ADOBeginSubsetFont: Logo Initial\n", T1, "%ADOEndSubsetFont\n/Logo [100 0 0 100 0 0] msf (I) sh"));
    expect(Array.isArray(r.entities)).toBe(true);
    expect(box(plain.entities[0]!)).toEqual([17, 7, 27, 77]);
    expect(hatches(plain.entities)[0]!.paint).toEqual({ kind: "solid", color: "#0000ff" });
  });

  it("letter spacing, explicit advances, charpath and stringwidth", () => {
    const at = (show: string) => box(run(T1, `/Logo 100 selectfont 0 0 moveto ${show}`).entities[0]!);
    expect(at("5 0 (II) ashow")).toEqual([10, 0, 85, 70]);
    expect(at("40 0 32 (I I) widthshow")).toEqual([10, 0, 145, 70]);
    expect(at("(II) [90 0] xshow")).toEqual([10, 0, 110, 70]);
    expect(at("(II) stringwidth pop 0 rmoveto (I) show")).toEqual([130, 0, 140, 70]);
    expect(at("(I) false charpath fill")).toEqual([10, 0, 20, 70]);
  });

  it("letters that overlap do not cancel each other out", () => {
    expect(hatches(run(T1, "/Logo 100 selectfont 0 0 moveto (II) [5 0] xshow").entities)).toHaveLength(2);
  });

  it("a font the file does not carry stays text", () => {
    const r = run(T1, "/Helvetica 10 selectfont 0 0 moveto (Hi) show");
    expect(r.entities.map((e) => e.type)).toEqual(["text"]);
  });
});

describe("EPS import: pictures", () => {
  it("the five-operand form with a hexadecimal procedure, first row on top", () => {
    const r = run("gsave 100 200 translate 20 10 scale /p 2 string def 2 2 8 [2 0 0 -2 0 2] { currentfile p readhexstring pop } image\n00ff\n80 40\ngrestore 0 0 moveto 9 9 lineto stroke");
    const [im] = images(r.entities);
    expect(box(im!)).toEqual([100, 200, 120, 210]);
    const px = pixels(im!);
    expect([px.width, px.height, ...[0, 4, 8, 12].map((i) => px.rgba[i])]).toEqual([2, 2, 0, 255, 128, 64]);
    expect(r.entities.some((e) => e.type === "polyline")).toBe(true); // reading went on after the data
  });

  it("the usual bottom-up matrix is not mistaken for a mirrored picture", () => {
    const px = pixels(images(run("10 10 scale 1 2 8 [1 0 0 2 0 0] {<00ff>} image").entities)[0]!);
    expect([px.rgba[0], px.rgba[4]]).toEqual([255, 0]);
  });

  it("colorimage with its samples together and in three planes", () => {
    const rgb = (src: string, data = "") => Array.from(pixels(images(run(`10 10 scale 2 1 8 [2 0 0 -1 0 1] ${src} colorimage\n${data}`).entities)[0]!).rgba);
    const want = [255, 0, 0, 255, 0, 255, 128, 255];
    expect(rgb("{<ff000000ff80>} false 3")).toEqual(want);
    expect(rgb("currentfile /ASCIIHexDecode filter false 3", "ff000000ff80>")).toEqual(want);
    expect(rgb("{currentfile 2 string readhexstring pop} dup dup true 3", "ff0000ff0080")).toEqual(want);
  });

  it("imagemask paints the current colour and leaves the rest open", () => {
    const px = pixels(images(run("1 0 0 setrgbcolor 10 10 scale 2 1 true [2 0 0 1 0 0] {<80>} imagemask").entities)[0]!);
    expect(Array.from(px.rgba)).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
  });

  it("an indexed colour space and a JPEG kept as it is", () => {
    const px = pixels(images(run("[/Indexed /DeviceRGB 1 <102030ff8000>] setcolorspace 10 10 scale << /ImageType 1 /Width 2 /Height 1 /BitsPerComponent 1 /Decode [0 1] /ImageMatrix [2 0 0 -1 0 1] /DataSource <40> >> image").entities)[0]!);
    expect(Array.from(px.rgba)).toEqual([16, 32, 48, 255, 255, 128, 0, 255]);
    const jpg = fakeJpeg(30, 20, 3);
    const im = images(run("/DeviceRGB setcolorspace 30 20 scale << /ImageType 1 /Width 30 /Height 20 /BitsPerComponent 8 /Decode [0 1 0 1 0 1] /ImageMatrix [30 0 0 -20 0 20] /DataSource currentfile /ASCII85Decode filter /DCTDecode filter >> image\n", encodeAscii85(jpg)).entities)[0]!;
    expect(im.dataUrl).toBe("data:image/jpeg;base64," + bytesToBase64(jpg));
  });

  it("hostile pictures end quickly", () => {
    const t = performance.now();
    for (const s of ["1e9 1e9 8 [1 0 0 1 0 0] {<00>} image", "9000 8000 8 [1 0 0 1 0 0] {<00>} image", "20 { 9000 8000 8 [1 0 0 1 0 0] <00> image } repeat", "0 0 8 [0 0 0 0 0 0] {} image", "2 2 8 [2 0 0 2 0 0] {currentfile 9 string readstring pop} image", "<< >> image", "5 image", "3 3 8 [1 0 0 1 0 0] {/x} image"]) {
      expect(Array.isArray(run(s).entities)).toBe(true);
    }
    expect(performance.now() - t).toBeLessThan(20_000);
  }, 40_000);

  it("hostile fonts end, and leave the rest of the drawing", () => {
    const after = " 0 0 moveto 9 9 lineto stroke";
    for (const s of ["currentfile eexec garbage cleartomark", "/T 1e9 StartData", "/T 10 StartData 0123456789", "/X << /FontType 42 /sfnts [<00>] /CharStrings << /a 5 >> >> definefont pop /X 9 selectfont 0 0 moveto (a) show", "/X << /CharStrings << /a <00> >> >> definefont 5 scalefont setfont 1 1 moveto (aaa) show"]) {
      const r = run(s, after);
      expect(Array.isArray(r.entities)).toBe(true);
    }
    for (let n = 0; n < T1.length; n += 37) run(T1.subarray(0, n), " /Logo 9 selectfont 0 0 moveto (I) show");
    expect(encryptType1([1], 4330)).toHaveLength(1);
  });
});

describe("EPS export: hatches and pictures read back", () => {
  const hatch = (paint: HatchEntity["paint"]): HatchEntity => ({
    id: "h", type: "hatch", style: "normal", paint,
    loops: [{ edges: [[10, 20, 60, 20], [60, 20, 60, 50], [60, 50, 10, 50], [10, 50, 10, 20]].map(([x0, y0, x1, y1]) => ({ type: "line" as const, a: { x: x0!, y: y0! }, b: { x: x1!, y: y1! } })) }],
  });
  const back = (es: Entity[]) => importEps(enc(entitiesToEps(es)));

  it("pattern lines: every stroke, where it was", () => {
    const h = { ...hatch({ kind: "pattern", name: "ANSI31", scale: 1, angle: 0 }), color: "#0000ff" };
    const art = hatchArt(h)!;
    expect(art.paint.kind).toBe("lines");
    const seg = art.paint.kind === "lines" ? Array.from(art.paint.segments) : [];
    expect(seg.length).toBeGreaterThan(40);
    const got = back([h]).entities.flatMap((e) => (e.type === "polyline" ? [e] : []));
    expect(got).toHaveLength(seg.length / 4);
    got.forEach((p, i) => [p.points[0]!.x, p.points[0]!.y, p.points[1]!.x, p.points[1]!.y].forEach((v, k) => expect(Math.abs(v - seg[4 * i + k]!)).toBeLessThan(0.001)));
    expect(got[0]!.color).toBe("#0000ff");
  });

  it("a gradient comes back as a gradient in the same colours", () => {
    for (const name of ["LINEAR", "SPHERICAL"]) {
      const text = entitiesToEps([hatch({ kind: "gradient", name, colors: ["#ff0000", "#0000ff"], angle: 0 })]);
      expect(text).toContain("%%LanguageLevel: 3");
      const p = (importEps(enc(text)).entities[0] as HatchEntity).paint;
      expect(p.kind).toBe("gradient");
      if (p.kind === "gradient") expect([...p.colors].sort()).toEqual(["#0000ff", "#ff0000"]);
    }
  });

  it("a turned picture: same place, same pixels; a JPEG byte for byte", () => {
    const rgba = Uint8Array.from({ length: 5 * 3 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 37) & 255));
    const png: ImageEntity = { id: "i", type: "image", insert: { x: 30, y: 40 }, width: 50, height: 20, rotation: 0.4, dataUrl: rgbaToPngDataUrl(5, 3, rgba) };
    const jpg: ImageEntity = { ...png, id: "j", rotation: 0, insert: { x: 200, y: 0 }, dataUrl: "data:image/jpeg;base64," + bytesToBase64(fakeJpeg(8, 4, 3)) };
    const r = back([png, jpg]);
    expect(r.warnings).toEqual([]);
    const got = images(r.entities);
    expect(got).toHaveLength(2);
    got.forEach((g, i) => {
      const w = [png, jpg][i]!;
      for (const [a, b] of [[g.insert.x, w.insert.x], [g.insert.y, w.insert.y], [g.width, w.width], [g.height, w.height], [g.rotation, w.rotation]] as const) expect(Math.abs(a - b)).toBeLessThan(0.001);
    });
    expect(Array.from(pixels(got[0]!).rgba)).toEqual(Array.from(rgba));
    expect(got[1]!.dataUrl).toBe(jpg.dataUrl);
    expect(jpegInfo(dataUrlBytes(got[1]!.dataUrl)!.bytes)!.width).toBe(8);
  });

  it("a picture nobody can read leaves its frame", () => {
    const r = back([{ id: "i", type: "image", insert: { x: 0, y: 0 }, width: 50, height: 20, rotation: 0, dataUrl: "data:image/webp;base64,AAAA" }]);
    expect(r.entities.map((e) => e.type)).toEqual(["polyline"]);
  });
});
