/**
 * Pictures travel through every file format as PNG or JPEG bytes this package packs and unpacks itself. A wrong bit
 * in the compressor makes a drawing whose picture no other program can open; a bad cap makes a hostile file hang the
 * import. So: our DEFLATE is read back by zlib and by our own inflate, PNGs in every layout decode to known pixels,
 * and damaged input ends in null.
 */
import { deflateSync, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bytesToBase64, encodePng, rgbaToPngDataUrl } from "../eps/png";
import { inflate } from "../pdf/inflate";
import { base64ToBytes, dataUrlBytes, decodePng, embeddableImage, imageSize, jpegInfo, jpegOriented } from "./codec";
import { deflate } from "./deflate";
import { placeRaster, samplesToImage, withSoftMask } from "./place";
import { fakeJpeg } from "./testImages";

const noise = (n: number, seed = 7): Uint8Array => {
  let s = seed;
  return Uint8Array.from({ length: n }, () => (s = (s * 1103515245 + 12345) & 0x7fffffff) >> 16);
};

describe("deflate", () => {
  const cases: [string, Uint8Array][] = [
    ["nothing", new Uint8Array(0)],
    ["one byte", Uint8Array.of(42)],
    ["a run longer than a match", new Uint8Array(100_000).fill(7)],
    ["noise (stored, more than one block)", noise(200_000)],
    ["text", new TextEncoder().encode("the quick brown fox ".repeat(9000) + "jumps")],
    ["a ramp with noise", noise(300_000).map((v, i) => ((i >> 8) + (v & 3)) & 255)],
    ["very uneven counts", Uint8Array.from({ length: 150_000 }, (_, i) => (i % 40_000 === 0 ? 200 : 31 - Math.clz32((i * 2654435761) >>> 0 || 1)))],
  ];
  it.each(cases)("%s comes back through zlib and through our inflate", (_, src) => {
    const z = deflate(src);
    expect(Buffer.compare(inflateSync(z), Buffer.from(src))).toBe(0);
    expect(Buffer.compare(Buffer.from(inflate(z)), Buffer.from(src))).toBe(0);
  });
  it("compresses what can be and never grows much", () => {
    expect(deflate(cases[2]![1]).length).toBeLessThan(600);
    expect(deflate(cases[4]![1]).length).toBeLessThan(3000);
    expect(deflate(cases[3]![1]).length).toBeLessThan(200_000 + 100);
  });
});

describe("PNG", () => {
  const w = 23;
  const h = 11;
  const pixels = (f: (x: number, y: number) => number[]) => Uint8Array.from(Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))).flat());
  it.each([
    ["gray", (x: number, y: number) => [x * 9 + y, x * 9 + y, x * 9 + y, 255], 0],
    ["colour", (x: number, y: number) => [x * 9, y * 20, 99, 255], 2],
    ["transparent", (x: number, y: number) => [x * 9, y * 20, 99, x * 11], 6],
  ] as const)("%s pixels survive encode and decode, in the smallest colour type", (_, f, type) => {
    const rgba = pixels(f);
    const png = encodePng(w, h, rgba);
    expect(png[25]).toBe(type);
    expect(decodePng(png)).toEqual({ width: w, height: h, rgba });
  });

  /** A PNG from raw scanlines, for layouts our writer never makes. */
  const build = (width: number, height: number, depth: number, type: number, raw: number[], extra: [string, number[]][] = [], interlace = 0): Uint8Array => {
    const out: number[] = [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10];
    const chunk = (k: string, d: ArrayLike<number>) => out.push(...[24, 16, 8, 0].map((s) => (d.length >> s) & 255), ...[...k].map((c) => c.charCodeAt(0)), ...Array.from(d), 0, 0, 0, 0);
    chunk("IHDR", [0, 0, 0, width, 0, 0, 0, height, depth, type, 0, 0, interlace]);
    for (const [k, d] of extra) chunk(k, d);
    chunk("IDAT", deflateSync(Uint8Array.from(raw)));
    chunk("IEND", []);
    return Uint8Array.from(out);
  };
  it("reads palettes with transparency, 1-bit and 16-bit samples, colour keys and Adam7", () => {
    const pal = decodePng(build(3, 1, 2, 3, [0, 0b00011000], [["PLTE", [255, 0, 0, 0, 255, 0, 0, 0, 255]], ["tRNS", [255, 128]]]))!;
    expect(Array.from(pal.rgba)).toEqual([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 255]);
    expect(Array.from(decodePng(build(2, 1, 1, 0, [0, 0b10000000]))!.rgba)).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
    expect(Array.from(decodePng(build(1, 1, 16, 2, [0, 200, 1, 100, 2, 50, 3]))!.rgba)).toEqual([200, 100, 50, 255]);
    expect(Array.from(decodePng(build(2, 1, 8, 0, [0, 7, 8], [["tRNS", [0, 7]]]))!.rgba)).toEqual([7, 7, 7, 0, 8, 8, 8, 255]);
    // 2x2 interlaced: pass 1 holds (0,0), pass 6 (1,0), pass 7 row 1.
    const a7 = decodePng(build(2, 2, 8, 0, [0, 10, 0, 20, 0, 30, 40], [], 1))!;
    expect([0, 4, 8, 12].map((i) => a7.rgba[i])).toEqual([10, 20, 30, 40]);
  });
  it("a cut-off or absurd file is null or partly black, never an exception", () => {
    const png = encodePng(w, h, pixels((x) => [x, 0, 0, 255]));
    for (let n = 0; n < png.length; n += 3) expect(() => decodePng(png.subarray(0, n))).not.toThrow();
    const huge = png.slice();
    huge.set([0x7f, 0xff, 0xff, 0xff, 0x7f, 0xff, 0xff, 0xff], 16);
    expect(decodePng(huge)).toBeNull();
    expect(decodePng(new Uint8Array(100))).toBeNull();
  });
});

describe("data URIs and JPEG headers", () => {
  it("base64 is its own inverse", () => {
    for (const n of [0, 1, 2, 3, 100]) expect(Array.from(base64ToBytes(bytesToBase64(noise(n))))).toEqual(Array.from(noise(n)));
    expect(new TextDecoder().decode(dataUrlBytes("data:text/plain,a%20b")!.bytes)).toBe("a b");
    expect(dataUrlBytes("https://example.com/a.png")).toBeNull();
  });
  it("reads size, colours and orientation, and re-tags without touching the picture", () => {
    const j = fakeJpeg(40, 30, 3);
    expect(jpegInfo(j)).toEqual({ width: 40, height: 30, components: 3, adobe: false, orientation: 1 });
    const turned = jpegOriented(j, 6);
    expect(jpegInfo(turned)!.orientation).toBe(6);
    expect(imageSize("data:image/jpeg;base64," + bytesToBase64(turned))).toEqual({ width: 30, height: 40 });
    expect(Array.from(jpegOriented(turned, 1))).toEqual(Array.from(j));
    for (let n = 0; n < turned.length; n++) expect(() => jpegInfo(turned.subarray(0, n))).not.toThrow();
  });
  it("what core cannot read is null", () => {
    expect(embeddableImage("data:image/webp;base64,UklGRg==")).toBeNull();
    expect(embeddableImage("")).toBeNull();
    expect(imageSize(rgbaToPngDataUrl(3, 2, new Uint8Array(24)))).toEqual({ width: 3, height: 2 });
  });
});

describe("samples and placement", () => {
  const gray = (c: number[]): [number, number, number] => [c[0]!, c[0]!, c[0]!];
  it("averages down, honours Decode, stencils and colour keys", () => {
    const im = samplesToImage({ width: 4, height: 2, bits: 8, components: 1, data: Uint8Array.of(0, 100, 200, 200, 100, 200, 200, 200), toRgb: gray }, 2)!;
    expect([im.width, im.height, im.rgba[0], im.rgba[4]]).toEqual([2, 1, 100, 200]);
    expect(samplesToImage({ width: 1, height: 1, bits: 8, components: 1, data: Uint8Array.of(255), decode: [1, 0], toRgb: gray })!.rgba[0]).toBe(0);
    const st = samplesToImage({ width: 2, height: 1, bits: 1, components: 1, data: Uint8Array.of(0b01000000), stencil: true, toRgb: () => [1, 0, 0] })!;
    expect(Array.from(st.rgba)).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
    expect(samplesToImage({ width: 2, height: 1, bits: 8, components: 1, data: Uint8Array.of(5, 6), colorKey: [5, 5], toRgb: gray })!.rgba[3]).toBe(0);
    expect(samplesToImage({ width: 0, height: 5, bits: 8, components: 1, data: new Uint8Array(1), toRgb: gray })).toBeNull();
  });
  it("a mask sharper than the picture keeps its own size", () => {
    const one = { width: 1, height: 1, rgba: Uint8Array.of(9, 9, 9, 255) };
    const mask = { width: 2, height: 1, rgba: Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 255) };
    expect(Array.from(withSoftMask(one, mask).rgba)).toEqual([9, 9, 9, 0, 9, 9, 9, 255]);
  });
  const two = { kind: "pixels" as const, image: { width: 1, height: 2, rgba: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255) } };
  const tf = (x: number, y: number) => ({ x, y });
  const topPixel = (url: string) => Array.from(embeddableImage(url)!.kind === "pixels" ? (embeddableImage(url) as { image: { rgba: Uint8Array } }).image.rgba.subarray(0, 3) : []);
  it("upright, mirrored and turned pictures cover the same place with the right side up", () => {
    const up = placeRaster(two, [10, 0, 0, -20, 5, 27], null, tf)!.entity;
    expect(up).toMatchObject({ insert: { x: 5, y: 7 }, width: 10, height: 20, rotation: 0 });
    expect(topPixel(up.dataUrl)).toEqual([255, 0, 0]);
    const mirrored = placeRaster(two, [10, 0, 0, 20, 5, 7], null, tf)!.entity;
    expect(mirrored).toMatchObject({ insert: { x: 5, y: 7 }, width: 10, height: 20, rotation: 0 });
    expect(topPixel(mirrored.dataUrl)).toEqual([0, 0, 255]);
    expect(placeRaster(two, [0, 10, 20, 0, 0, 0], null, tf)!.entity.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(placeRaster(two, [0, 0, 0, 0, 0, 0], null, tf)).toBeNull();
    expect(placeRaster(two, [NaN, 0, 0, 1, 0, 0], null, tf)).toBeNull();
  });
  it("a rectangular clip crops pixels; a JPEG is kept whole and says so", () => {
    const box = { x0: 0, y0: 10, x1: 10, y1: 20 };
    const clip = { box, rect: box, paths: [] };
    const r = placeRaster(two, [10, 0, 0, -20, 0, 20], clip, tf)!;
    expect(r.uncropped).toBe(false);
    expect(r.entity).toMatchObject({ insert: { x: 0, y: 10 }, width: 10, height: 10 });
    const j = placeRaster({ kind: "jpeg", bytes: fakeJpeg(4, 4, 3) }, [10, 0, 0, -20, 0, 20], clip, tf)!;
    expect(j).toMatchObject({ uncropped: true, entity: { height: 20 } });
  });
});
