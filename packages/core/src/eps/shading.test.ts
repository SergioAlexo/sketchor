/**
 * F-01 / F-08: logos and data plates are full of gradients. They used to be skipped, or drawn in whatever colour came
 * before. A Sketchor gradient is a much simpler thing than a PDF shading, so what matters is that the colours land on
 * the right side (a reversed or rotated gradient is plainly wrong), that a shading it cannot express says so, and that
 * a hostile function dictionary cannot hang or crash the import. Colours are compared where a viewer would look: at
 * points of the drawn hatch, through `gradientSpec`, against the shading's own definition.
 */
import { describe, expect, it } from "vitest";
import type { Entity, HatchEntity } from "../entities";
import { gradientSpec } from "../hatch/gradient";
import { hatchBounds } from "../hatch/loops";
import "../kinds/builtin";
import { importPdf } from "../pdf/index";
import { importEps } from "./index";
import { makeFunction, type DictView } from "./shading";

const K = 25.4 / 72;
const eps = (body: string) => importEps(new TextEncoder().encode(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 100\n%%HiResBoundingBox: 0 0 200 100\n%%EndComments\n${body}\nshowpage\n`));

type Obj = string | { dict: string; data: string };
/** A one-page PDF (200 x 100 pt); `objs` are objects 5, 6, ... The importer finds objects by scanning, so no xref. */
const pdf = (content: string, resources: string, ...objs: Obj[]) => {
  const all: Obj[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << ${resources} >> >>`,
    { dict: "", data: content },
    ...objs,
  ];
  const body = all.map((o, i) => `${i + 1} 0 obj\n${typeof o === "string" ? o : `<< ${o.dict} /Length ${o.data.length} >>\nstream\n${o.data}\nendstream`}\nendobj\n`).join("");
  return importPdf(Uint8Array.from(`%PDF-1.7\n${body}trailer\n<< /Root 1 0 R >>\n`, (c) => c.charCodeAt(0) & 255));
};
const hatches = (es: Entity[]) => es.filter((e): e is HatchEntity => e.type === "hatch");
const gradient = (h: HatchEntity) => {
  if (h.paint.kind !== "gradient") throw new Error(`painted ${JSON.stringify(h.paint)}`);
  return h.paint;
};
const box = (h: HatchEntity) => {
  const b = hatchBounds(h)!;
  return [b.minX, b.minY, b.maxX, b.maxY].map((v) => Math.round(v / K));
};
/** The end points and stop colours the hatch is drawn with, in page points. */
const ends = (h: HatchEntity) => {
  const s = gradientSpec(gradient(h), hatchBounds(h)!)!;
  if (s.kind !== "linear") throw new Error(s.kind);
  return { from: [s.x1 / K, s.y1 / K].map(Math.round), to: [s.x2 / K, s.y2 / K].map(Math.round), colors: s.stops.map((q) => q.color) };
};
const RB = "/Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >>";
const axial = (coords: string, extra = "/Extend [true true]", fn = RB) => `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [${coords}] ${extra} ${fn} >>`;

describe("PDF shadings", () => {
  it("`sh` fills the clip: position, direction and colours of a linear gradient", () => {
    const r = pdf("q 20 10 100 50 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("20 0 120 0"));
    const [h] = hatches(r.entities);
    expect(r.entities).toHaveLength(1);
    expect(box(h!)).toEqual([20, 10, 120, 60]);
    expect(ends(h!)).toEqual({ from: [20, 35], to: [120, 35], colors: ["#ff0000", "#0000ff"] });
    expect(r.warnings.join()).not.toMatch(/gradient|clip/);
  });

  it("the axis may run any way, start outside the shape, and be turned by the CTM", () => {
    const up = pdf("q 20 10 40 40 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("0 50 0 10"));
    expect(gradient(hatches(up.entities)[0]!)).toMatchObject({ angle: -90, colors: ["#ff0000", "#0000ff"] });
    // Only the middle half of the axis shows: the colours are those at the shape's edges.
    const part = pdf("q 50 10 50 50 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("25 0 125 0"));
    expect(gradient(hatches(part.entities)[0]!).colors).toEqual(["#bf0040", "#4000bf"]);
    const turned = pdf("q 20 10 40 40 re W n 0 1 -1 0 60 0 cm /S sh Q", "/Shading << /S 5 0 R >>", axial("10 0 50 0"));
    expect(gradient(hatches(turned.entities)[0]!).angle).toBeCloseTo(90, 6);
  });

  it("without /Extend the shading ends at its axis; under a skew the colour bands stay true", () => {
    const r = pdf("q 0 10 200 50 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("50 0 90 0", ""));
    expect(box(hatches(r.entities)[0]!)).toEqual([50, 10, 90, 60]);
    // x' = x + y: bands of equal x are lines of slope 1, so the colours change along (1, -1).
    const s = pdf("q 0 0 100 100 re W n 1 0 1 1 0 0 cm /S sh Q", "/Shading << /S 5 0 R >>", axial("0 0 40 0"));
    expect(gradient(hatches(s.entities)[0]!).angle).toBeCloseTo(-45, 6);
  });

  it("a shading pattern as the fill colour follows the pattern matrix, not the CTM; the stroke is its own entity", () => {
    const r = pdf(
      "2 0 0 2 0 0 cm /Pattern cs /P scn 1 w 10 5 50 20 re B 0 0 1 rg 70 5 10 10 re f",
      "/Pattern << /P 5 0 R >>",
      `<< /PatternType 2 /Matrix [1 0 0 1 20 0] /Shading ${axial("0 0 100 0")} >>`,
    );
    const [h] = hatches(r.entities);
    expect(box(h!)).toEqual([20, 10, 120, 50]);
    expect(ends(h!).colors).toEqual(["#ff0000", "#0000ff"]);
    const rest = r.entities.filter((e) => e.type === "polyline");
    expect(rest).toHaveLength(2);
    expect((rest[1] as { fill?: string }).fill).toBe("#0000ff"); // an ordinary colour ends the pattern
  });

  it("stitched and sampled functions; a bright middle becomes a cylinder", () => {
    const st = (a: string, b: string, bound: number) =>
      `/Function << /FunctionType 3 /Domain [0 1] /Bounds [${bound}] /Encode [0 1 0 1] /Functions [<< /FunctionType 2 /Domain [0 1] /C0 [${a}] /C1 [${b}] /N 1 >> << /FunctionType 2 /Domain [0 1] /C0 [${b}] /C1 [${a}] /N 1 >>] >>`;
    const at = (fn: string, ...o: Obj[]) => gradient(hatches(pdf("q 0 0 100 50 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("0 0 100 0", "", fn), ...o).entities)[0]!);
    expect(at(st("0 0 0", "1 1 1", 0.5))).toMatchObject({ name: "CYLINDER", colors: ["#000000", "#ffffff"] });
    expect(at(st("0 0 0", "1 1 1", 0.7))).toMatchObject({ name: "CYLINDER", centered: false, shift: 0.4 });
    const samples = { dict: "/FunctionType 0 /Domain [0 1] /Range [0 1 0 1 0 1] /Size [2] /BitsPerSample 8", data: "\xff\x00\x00\x00\x00\xff" };
    expect(at("/Function 6 0 R", samples)).toMatchObject({ name: "LINEAR", colors: ["#ff0000", "#0000ff"] });
    const calc = { dict: "/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]", data: "{ dup 1 exch sub exch 0 exch }" };
    expect(at("/Function 6 0 R", calc)).toMatchObject({ name: "LINEAR", colors: ["#ff0000", "#0000ff"] });
  });

  it("a radial gradient: bright centre, dark rim, the highlight on the right side", () => {
    const radial = (c: string, extend = "/Extend [true true]") => `<< /ShadingType 3 /ColorSpace /DeviceGray /Coords [${c}] ${extend} /Function << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >> >>`;
    const paint = (c: string) => gradient(hatches(pdf("q 50 0 100 100 re W n /S sh Q", "/Shading << /S 5 0 R >>", radial(c)).entities)[0]!);
    expect(paint("100 50 0 100 50 70.7107")).toMatchObject({ name: "SPHERICAL", colors: ["#000000", "#ffffff"] });
    const off = paint("80 50 0 100 50 70.7107"); // highlight 20 to the left of the centre
    const spec = gradientSpec(off, { minX: 50, minY: 0, maxX: 150, maxY: 100 })!;
    expect(spec.kind === "radial" && spec.fx < 95 && Math.abs(spec.fy - 50) < 1).toBe(true);
    // Not extended: a disc, not a square.
    const disc = pdf("/S sh", "/Shading << /S 5 0 R >>", radial("100 50 0 100 50 30", ""));
    expect(box(hatches(disc.entities)[0]!)).toEqual([70, 20, 130, 80]);
  });

  it("colours no gradient of ours can follow become their average, with a warning", () => {
    const stripes = `/Function << /FunctionType 3 /Domain [0 1] /Bounds [.2 .4 .6 .8] /Encode [0 1 0 1 0 1 0 1 0 1] /Functions [${["1 0 0", "0 1 0", "1 0 0", "0 1 0", "1 0 0"].map((c) => `<< /FunctionType 2 /Domain [0 1] /C0 [${c}] /C1 [${c}] /N 1 >>`).join(" ")}] >>`;
    const r = pdf("q 0 0 100 50 re W n /S sh Q", "/Shading << /S 5 0 R >>", axial("0 0 100 0", "", stripes));
    expect(hatches(r.entities)[0]!.paint.kind).toBe("solid");
    expect(r.warnings.join()).toMatch(/average colour/);
  });

  it("mesh shadings and text used as a clip are skipped and reported", () => {
    const mesh = pdf("/S sh", "/Shading << /S 5 0 R >>", { dict: "/ShadingType 4 /ColorSpace /DeviceRGB", data: "x" });
    expect(mesh.warnings.join()).toMatch(/skipped \(only linear and radial/);
    const text = pdf("q BT 7 Tr /F 20 Tf (A) Tj ET /S sh Q", "/Shading << /S 5 0 R >> /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >>", axial("0 0 100 0"));
    expect(hatches(text.entities)).toHaveLength(0);
    expect(text.warnings.join()).toMatch(/skipped/);
  });

  it("a spot colour with a sampled tint transform shows its real colour", () => {
    const r = pdf("/Spot cs 1 scn 10 10 20 20 re f", "/ColorSpace << /Spot [/Separation /Orange /DeviceRGB 5 0 R] >>", { dict: "/FunctionType 0 /Domain [0 1] /Range [0 1 0 1 0 1] /Size [2] /BitsPerSample 8", data: "\xff\xff\xff\xff\x80\x00" });
    expect((r.entities[0] as { fill?: string }).fill).toBe("#ff8000");
  });
});

describe("EPS shadings", () => {
  it("shfill in a clip, with a CMYK spot tint procedure", () => {
    const r = eps(`gsave 20 10 100 50 rectclip ${axial("20 0 120 0").replace(/true/g, "true ")} shfill grestore`);
    expect(ends(hatches(r.entities)[0]!)).toEqual({ from: [20, 35], to: [120, 35], colors: ["#ff0000", "#0000ff"] });
    const spot = eps(`0 0 100 50 rectclip << /ShadingType 2 /ColorSpace [/Separation (Gold) /DeviceCMYK {dup 0 exch 0 exch 0 exch pop exch 0 exch 0}] /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [0] /C1 [1] /N 1 >> >> shfill`);
    expect(hatches(spot.entities)).toHaveLength(1);
    expect(spot.unsupported).toEqual({});
  });

  it("a gradient pattern set as the colour, and the page as the area when nothing clips", () => {
    const r = eps(`<< /PatternType 2 /Shading ${axial("0 0 200 0")} >> matrix makepattern setpattern newpath 0 0 moveto 200 0 lineto 200 100 lineto closepath fill 0 setgray 0 0 10 10 rectfill`);
    expect(gradient(hatches(r.entities)[0]!)).toMatchObject({ name: "LINEAR", angle: 0 });
    expect(hatches(r.entities)).toHaveLength(1);
    expect(box(hatches(eps(`${axial("0 0 200 0")} shfill`).entities)[0]!)).toEqual([0, 0, 200, 100]);
  });
});

describe("hostile shadings", () => {
  const view = (o: Record<string, unknown>, data?: Uint8Array, code?: string): DictView => ({
    num: (k) => (typeof o[k] === "number" ? (o[k] as number) : null),
    nums: (k) => (o[k] as number[]) ?? null,
    bools: () => null,
    dicts: (k) => (o[k] as DictView[]) ?? [],
    bytes: () => data ?? null,
    code: () => code ?? null,
  });

  it("functions that nest without end, lie about their size or make no sense are refused", () => {
    const self: Record<string, unknown> = { FunctionType: 3, Bounds: [0.5], Encode: [0, 1, 0, 1] };
    self.Functions = [view(self), view(self)];
    expect(makeFunction(view(self))).toBeNull();
    expect(makeFunction(view({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [1e9], BitsPerSample: 8 }, new Uint8Array(4)))).toBeNull();
    expect(makeFunction(view({ FunctionType: 0, Domain: [0, 1], Range: [0, 1], Size: [2], BitsPerSample: 7 }, new Uint8Array(4)))).toBeNull();
    expect(makeFunction(view({ FunctionType: 4, Range: [0, 1] }, undefined, "{ { { "))).toBeNull();
    expect(makeFunction(view({ FunctionType: 4, Range: [0, 1] }, undefined, "{ pop pop 0 div ln 9 9 roll -5 copy bogus }"))!.eval([1])).toHaveLength(1);
    expect(makeFunction(view({ FunctionType: 2, N: NaN, C0: [], C1: [] }))!.eval([NaN])).toEqual([]);
  });

  it("a sampled function of two inputs interpolates in both", () => {
    const f = makeFunction(view({ FunctionType: 0, Domain: [0, 1, 0, 1], Range: [0, 1], Size: [2, 2], BitsPerSample: 8 }, Uint8Array.of(0, 255, 0, 255)))!;
    expect(f.eval([0.25, 0.9])[0]).toBeCloseTo(0.25, 9);
  });

  it("broken shadings and floods of them terminate without throwing", () => {
    const t0 = Date.now();
    for (const c of ["1 0 0", "0 0 0 0", "1e300 0 -1e300 0", "a b c d", ""]) {
      eps(`${axial(c)} shfill`);
      pdf("/S sh /Pattern cs /P scn 0 0 9 9 re f", "/Shading << /S 5 0 R >> /Pattern << /P << /PatternType 2 /Matrix [0 0 0 0 0 0] /Shading 5 0 R >> >>", axial(c));
    }
    eps("shfill << >> shfill 5 shfill setpattern << >> matrix makepattern setpattern fill");
    const flood = importEps(new TextEncoder().encode(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 100\n%%EndComments\n{ ${axial("0 0 9 9")} shfill } loop`), { maxOps: 2_000_000 });
    expect(flood.warnings.join()).toMatch(/too complex/);
    expect(Date.now() - t0).toBeLessThan(15_000);
  }, 30_000);
});
