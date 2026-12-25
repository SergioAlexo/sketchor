import { describe, expect, it } from "vitest";
import { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { kindBounds } from "../kinds/registry";
import {
  buildStrokeBuffers,
  dashTable,
  DASH_WORDS,
  displayListOf,
  FLAG_ARC,
  FLAG_FIRST,
  gpuCamera,
  MAX_STAGES,
  packHexColor,
  STROKE_WORDS,
  STYLE_SHIFT,
  visibleRuns,
  type StrokeBuffers,
} from "./index";

/**
 * What the GPU draws is decided here, without a GPU: which strokes, where, and in what order against the text and
 * hatches the canvas draws. A mistake is a line in the wrong place, geometry that vanishes only on big drawings, or a
 * hatch that suddenly covers its outline.
 */

const docOf = (es: Entity[]) => {
  const d = new SketchDocument();
  for (const e of es) d._put(e);
  return d;
};
const build = (es: Entity[], min = 1) => {
  const list = displayListOf(docOf(es), null, null);
  return { list, b: buildStrokeBuffers(list, min) };
};
const line = (id: string, x: number, y: number, x2: number, y2: number, more: object = {}): Entity => ({ id, type: "line", a: { x, y }, b: { x: x2, y: y2 }, ...more }) as Entity;
const text = (id: string, x: number, y: number): Entity => ({ id, type: "text", at: { x, y }, text: "abc", height: 5, rotation: 0 }) as Entity;

/** One instance back in world units. */
function read(b: StrokeBuffers, k: number) {
  const o = k * STROKE_WORDS;
  const i = new Int32Array(b.data.buffer), f = new Float32Array(b.data.buffer);
  const at = (w: number) => ({ x: b.origin.x + i[o + w] * b.unit, y: b.origin.y + i[o + w + 1] * b.unit });
  const flags = b.data[o + 7];
  return { arc: (flags & FLAG_ARC) !== 0, a: at(0), b: at(2), from: f[o + 2], to: f[o + 3], radius: f[o + 4], tanA: f[o + 4], tanB: f[o + 5], dist: f[o + 6], flags, style: flags >> STYLE_SHIFT, size: f[o + 8] };
}
const instances = (b: StrokeBuffers) => Array.from({ length: b.count }, (_, k) => read(b, k));

describe("buildStrokeBuffers", () => {
  it("places both ends of a line to a tenth of a pixel at its closest zoom, even far from the origin", () => {
    for (const off of [0, 3e7]) {
      const { b } = build([line("a", off + 1.2345, off - 7.77, off + 900, off + 400), line("b", off, off, off + 1000, off + 1000)]);
      const s = read(b!, 0);
      const error = Math.max(Math.abs(s.a.x - off - 1.2345), Math.abs(s.a.y - off + 7.77), Math.abs(s.b.x - off - 900), Math.abs(s.b.y - off - 400));
      expect(error * b!.maxScale).toBeLessThan(0.1);
      expect(b!.maxScale).toBeGreaterThan(50 * (1600 / 1000)); // 50 times closer than the whole drawing
    }
  });

  it("covers a circle with pieces that share their ends, clockwise from three o'clock as the canvas does", () => {
    const { b } = build([{ id: "c", type: "circle", center: { x: 5, y: 6 }, radius: 4 }]);
    const p = instances(b!);
    expect(p.length).toBe(6);
    expect(p[0].from).toBe(0);
    p.slice(1).forEach((x, k) => expect(x.from).toBe(p[k].to));
    expect(p[5].to).toBeCloseTo(-Math.PI * 2, 5);
    expect(p[5].dist).toBeCloseTo((4 * Math.PI * 2 * 5) / 6, 4);
    expect(p.every((x) => x.arc && x.radius === 4)).toBe(true);
    expect(p.map((x) => (x.flags & FLAG_FIRST) !== 0)).toEqual([true, false, false, false, false, false]);
  });

  it("runs an arc from its start angle to its end angle, either way round", () => {
    for (const ccw of [true, false]) {
      const { b } = build([{ id: "c", type: "arc", center: { x: 0, y: 0 }, radius: 4, startAngle: 5, endAngle: 1, ccw }]);
      const p = instances(b!);
      expect(p[0].from).toBeCloseTo(5, 5);
      const end = p[p.length - 1].to;
      expect(Math.cos(end)).toBeCloseTo(Math.cos(1), 5);
      expect(Math.sin(end)).toBeCloseTo(Math.sin(1), 5);
      expect(Math.sign(end - 5)).toBe(ccw ? 1 : -1);
      expect(Math.abs(end - 5)).toBeLessThan(Math.PI * 2);
    }
  });

  it("mitres a polyline's corners by the same half turn on both sides, and leaves the free ends alone", () => {
    const { b } = build([{ id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], closed: false }]);
    const p = instances(b!);
    expect(p).toHaveLength(2); // the repeated point adds nothing
    expect([p[0].tanA, p[1].tanB]).toEqual([0, 0]);
    expect(p[0].tanB).toBeCloseTo(1, 6); // a left turn of 90 degrees
    expect(p[1].tanA).toBe(p[0].tanB);
    expect(p[1].dist).toBe(10);
  });

  it("rounds a corner too sharp to mitre", () => {
    const { b } = build([{ id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 1 }], closed: false }]);
    expect(read(b!, 0).tanB).toBeNaN();
  });

  it("follows bulges, and takes a nearly flat one for the straight line it looks like", () => {
    const { b } = build([{ id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], bulges: [1, 1e-7, 0], closed: true }]);
    const p = instances(b!);
    expect(p.filter((x) => x.arc).every((x) => Math.abs(x.radius - 5) < 1e-6)).toBe(true);
    expect(p.filter((x) => !x.arc)).toHaveLength(2);
  });

  it("draws the contents of a block instance by part, and keeps something without length as a speck", () => {
    const { b, list } = build([line("a", 0, 0, 100, 100), line("z", 50, 50, 50, 50)]);
    expect([...b!.entity]).toEqual([0, 1]);
    expect(read(b!, 1).size).toBe(0);
    expect(list.strokes[0]).toEqual([list.shown[0]]);
  });

  it("never lets a later entity end up under an earlier one it may touch", () => {
    let s = 11;
    const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    const es: Entity[] = Array.from({ length: 1500 }, (_, k) => {
      const x = r() * 1000, y = r() * 1000;
      return r() < 0.1 ? text(`t${k}`, x, y) : line(`l${k}`, x, y, x + r() * 40, y + r() * 40);
    });
    const { b, list } = build(es);
    const onCanvas = new Set(b!.stages.flatMap((x) => x.canvas));
    const when = list.shown.map((_, i) => b!.stageOf[i] * 2 + (onCanvas.has(i) ? 1 : 0));
    const box = list.shown.map((e) => kindBounds(e)!);
    for (let i = 0; i < es.length; i++) {
      for (let j = i + 1; j < es.length; j++) {
        const p = box[i], q = box[j];
        if (p.maxX >= q.minX && q.maxX >= p.minX && p.maxY >= q.minY && q.maxY >= p.minY) expect(when[i]).toBeLessThanOrEqual(when[j]);
      }
    }
    expect(b!.stages.length).toBeGreaterThan(1);
    expect(b!.stages.length).toBeLessThanOrEqual(MAX_STAGES);
    // Everything is drawn once: on the GPU or on the canvas.
    expect(new Set([...b!.entity, ...onCanvas]).size).toBe(es.length);
    expect([...b!.entity].some((i) => onCanvas.has(i))).toBe(false);
    // Inside a stage the instances are in paint order.
    for (const st of b!.stages) for (const c of st.chunks) for (let k = c.first + 1; k < c.first + c.count; k++) expect(b!.entity[k]).toBeGreaterThanOrEqual(b!.entity[k - 1]);
  });

  it("puts strokes drawn over a hatch or an infinite line in a later stage, and those beside it in the first", () => {
    const hatch = { id: "i", type: "image", insert: { x: 0, y: 0 }, width: 50, height: 50, rotation: 0, dataUrl: "" } as unknown as Entity;
    const { b } = build([hatch, line("over", 10, 10, 20, 20), line("beside", 500, 500, 510, 510)]);
    expect([...b!.stageOf]).toEqual([0, 1, 0]);
    const x = build([line("x", 0, 0, 1, 1, { infinite: true }), line("over", 90, 110, 110, 90), line("off", 10, 180, 20, 190)]).b!;
    expect([...x.stageOf]).toEqual([0, 1, 0]);
  });

  it("leaves a drawing to the canvas when it is small, mostly text, or has no usable size", () => {
    expect(build([line("a", 0, 0, 1, 1)], 2).b).toBeNull();
    expect(build([line("a", 0, 0, 1, 1), ...Array.from({ length: 5 }, (_, k) => text(`t${k}`, k * 50, 0))]).b).toBeNull();
    expect(build([line("a", 0, 0, 0, 0)]).b).toBeNull();
    expect(build([]).b).toBeNull();
    expect(build([line("b", 0, 0, Infinity, 1)]).b).toBeNull();
  });

  it("draws nothing for an unusable coordinate instead of a line from somewhere else", () => {
    const { b } = build([line("a", NaN, 0, 90, 90), line("b", 0, 0, 100, 1)]);
    const first = read(b!, 0);
    expect(first.a).toEqual(first.b);
  });

  it("hands an arc bigger than the drawing to the canvas instead of spoiling the precision of the rest", () => {
    const flat: Entity = { id: "arc", type: "arc", center: { x: 0, y: -1e6 }, radius: 1e6, startAngle: Math.PI / 2 - 5e-5, endAngle: Math.PI / 2 + 5e-5, ccw: true };
    const { b } = build([flat, line("a", 0, 10, 100, 60), line("b", 0, 20, 100, 70)]);
    expect(b!.stages[0].canvas).toEqual([0]);
    expect(b!.maxScale).toBeGreaterThan(100);
  });
});

describe("the camera and the dash table", () => {
  it("puts a point where the canvas does, to a hundredth of a pixel, with 32-bit floats", () => {
    const off = 4e6;
    const { b } = build([line("a", off, off, off + 2000, off + 1000), line("b", off + 700.123, off + 300.456, off + 701, off + 301)]);
    const view = { scale: 40, ox: 960 - (off + 700.5) * 40, oy: 540 + (off + 300.5) * 40 };
    const c = gpuCamera(b!, view, 1920, 1080, 1.5);
    const i = new Int32Array(b!.data.buffer);
    const f = Math.fround;
    const x = f(f(c.px) + f(f(i[STROKE_WORDS] - c.cx) * f(c.perUnit)));
    const y = f(f(c.py) - f(f(i[STROKE_WORDS + 1] - c.cy) * f(c.perUnit)));
    expect(x).toBeCloseTo(((off + 700.123) * view.scale + view.ox) * 1.5, 1);
    expect(y).toBeCloseTo((view.oy - (off + 300.456) * view.scale) * 1.5, 1);
  });

  it("is the canvas's own dash pattern in device pixels, solid once it is too fine to see", () => {
    const styles = [{ linetype: "CONTINUOUS", ltscale: 1 }, { linetype: "DASHED", ltscale: 2 }];
    const t = dashTable(styles, 3, 2);
    expect(t[0]).toBe(0);
    expect([...t.slice(DASH_WORDS, DASH_WORDS + 4)]).toEqual([108, 2, 72, 108]); // 6 on, 3 off, times 2 x 3 x 2
    expect(dashTable(styles, 0.01)[DASH_WORDS]).toBe(0);
  });

  it("draws only the chunks in view, joined where they follow each other", () => {
    const c = (first: number, x: number) => ({ first, count: 10, minX: x, maxX: x + 1, minY: 0, maxY: 1 });
    expect(visibleRuns([c(0, 0), c(10, 1), c(20, 50), c(30, 2)], { minX: 0, minY: 0, maxX: 10, maxY: 10 })).toEqual([{ first: 0, count: 20 }, { first: 30, count: 10 }]);
  });

  it("packs hex colours in memory order and leaves other syntax to the caller", () => {
    expect(packHexColor("#102030")).toBe(0xff302010);
    expect(packHexColor("#fff", 0.45)! >>> 24).toBe(115);
    expect(packHexColor("#10203080", 0.5)! >>> 24).toBe(64);
    expect(packHexColor("rebeccapurple")).toBeNull();
  });
});
