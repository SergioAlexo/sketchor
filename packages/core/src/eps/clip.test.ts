/**
 * F-01 / F-08: art in EPS and PDF files is routinely larger than what shows - logos behind a crop, patterns clipped to
 * a shape. Without clipping the import is full of geometry nobody drew on the page; with a wrong clip, geometry that
 * is on the page goes missing, which is worse. So the core tests are properties: a point is painted after clipping
 * exactly when the art and the clip both hold it, and strokes keep exactly their visible length.
 */
import { describe, expect, it } from "vitest";
import type { Entity, HatchEntity } from "../entities";
import { hatchContains } from "../hatch/loops";
import "../kinds/builtin";
import { kindTessellate } from "../kinds/registry";
import { importPdf } from "../pdf/index";
import { Clipper, rectSubPath, type Clip } from "./clip";
import { importEps } from "./index";
import type { SubPath } from "./paint";

const same = (x: number, y: number) => ({ x, y });
const poly = (...p: [number, number][]): SubPath => ({ x0: p[0]![0], y0: p[0]![1], segs: p.slice(1).map(([x, y]) => ({ k: "L", x, y })), closed: true });
const open = (...p: [number, number][]): SubPath => ({ ...poly(...p), closed: false });
const rect = (x0: number, y0: number, x1: number, y1: number) => rectSubPath({ x0, y0, x1, y1 });
const circle = (x: number, y: number, r: number): SubPath => {
  const k = 0.5522847498 * r;
  return {
    x0: x + r, y0: y, closed: true,
    segs: [
      { k: "C", x1: x + r, y1: y + k, x2: x + k, y2: y + r, x3: x, y3: y + r },
      { k: "C", x1: x - k, y1: y + r, x2: x - r, y2: y + k, x3: x - r, y3: y },
      { k: "C", x1: x - r, y1: y - k, x2: x - k, y2: y - r, x3: x, y3: y - r },
      { k: "C", x1: x + k, y1: y - r, x2: x + r, y2: y - k, x3: x + r, y3: y },
    ],
  };
};
const clipOf = (c: Clipper, ...subs: SubPath[][]): Clip => subs.reduce<Clip | null>((k, s) => c.add(k, s, false), null)!;
const pts = (sp: SubPath) => [[sp.x0, sp.y0], ...sp.segs.map((s) => (s.k === "L" ? [s.x, s.y] : [s.x3, s.y3]))].map((p) => p.map((v) => Math.round(v! * 1e6) / 1e6));

describe("clipping strokes", () => {
  it("art a clip holds comes back as the same object, art outside is gone", () => {
    const c = new Clipper();
    const clip = clipOf(c, [rect(0, 0, 100, 100)]);
    const inside = [open([10, 10], [90, 90]), circle(50, 50, 50)]; // the circle touches all four sides
    expect(c.strokes(inside, clip)).toEqual(inside);
    expect(c.strokes(inside, clip)[1]).toBe(inside[1]);
    expect(c.strokes([open([110, 0], [120, 50])], clip)).toEqual([]);
    expect(c.strokes([rect(0, 0, 100, 100)], clip)).toEqual([rect(0, 0, 100, 100)]); // the clip path itself, stroked
    expect(c.strokes(inside, null)).toBe(inside);
  });

  it("lines are cut at the boundary; a closed path visible across its start stays one piece", () => {
    const c = new Clipper();
    const clip = clipOf(c, [rect(0, 0, 100, 100)]);
    expect(c.strokes([open([-50, 50], [150, 50])], clip).map(pts)).toEqual([[[0, 50], [100, 50]]]);
    expect(c.strokes([open([50, 50], [150, 50], [150, 70], [50, 70])], clip).map(pts)).toEqual([[[50, 50], [100, 50]], [[100, 70], [50, 70]]]);
    const got = c.strokes([poly([50, 50], [150, 50], [150, 70], [50, 70])], clip);
    expect(got.map(pts)).toEqual([[[100, 70], [50, 70], [50, 50], [100, 50]]]);
    expect(got[0]!.closed).toBe(false);
  });

  it("a Bezier piece lies on the original curve", () => {
    const c = new Clipper();
    const got = c.strokes([circle(0, 0, 100)], clipOf(c, [rect(-200, 50, 200, 200)]));
    expect(got).toHaveLength(1);
    expect(got[0]!.segs.every((s) => s.k === "C")).toBe(true);
    expect(got[0]!.y0).toBeCloseTo(50, 5);
    for (const [x, y] of pts(got[0]!)) expect(Math.abs(Math.hypot(x!, y!) - 100)).toBeLessThan(0.05);
  });

  it("polygon, curved, holed and nested clips", () => {
    const c = new Clipper();
    const line = [open([-100, 0], [100, 0])];
    expect(c.strokes(line, clipOf(c, [poly([0, -50], [50, 0], [0, 50], [-50, 0])])).map(pts)).toEqual([[[-50, 0], [50, 0]]]);
    const round = c.strokes(line, clipOf(c, [circle(0, 1, 50)])).map(pts);
    expect(round[0]![1]![0]).toBeCloseTo(Math.sqrt(2499), 1);
    // A ring (outer counter-clockwise, hole reversed) leaves two pieces under either rule.
    const hole = poly([-20, -20], [-20, 20], [20, 20], [20, -20]);
    expect(c.strokes(line, clipOf(c, [rect(-50, -50, 50, 50), hole])).map(pts)).toEqual([[[-50, 0], [-20, 0]], [[20, 0], [50, 0]]]);
    // Same direction: nonzero has no hole, even-odd does.
    const twice = [rect(-50, -50, 50, 50), rect(-20, -20, 20, 20)];
    expect(c.strokes(line, c.add(null, twice, false)!)).toHaveLength(1);
    expect(c.strokes(line, c.add(null, twice, true)!)).toHaveLength(2);
    expect(c.strokes(line, clipOf(c, [rect(-50, -50, 50, 50)], [circle(40, 0, 30)])).map(pts)[0]!.map((p) => Math.round(p[0]!))).toEqual([10, 50]);
  });

  it("a clip of no area hides everything", () => {
    const c = new Clipper();
    const clip = clipOf(c, [rect(0, 0, 10, 10)], [rect(20, 20, 30, 30)]);
    expect(c.strokes([open([0, 0], [30, 30])], clip)).toEqual([]);
    expect(c.fill([rect(0, 0, 30, 30)], clip, same)).toBe("none");
  });
});

describe("clipping fills", () => {
  it("nothing to cut: all of it, or nothing", () => {
    const c = new Clipper();
    const clip = clipOf(c, [circle(0, 0, 50)]);
    expect(c.fill([rect(-10, -10, 10, 10)], clip, same)).toBe("all");
    expect(c.fill([circle(0, 0, 50)], clip, same)).toBe("all");
    expect(c.fill([rect(45, 45, 49, 49)], clip, same)).toBe("none"); // in the clip's box, not in the clip
    // The whole clip lies in the art: what shows is the clip.
    const left = c.fill([rect(-90, -90, 90, 90)], clip, same);
    expect(Array.isArray(left) && left.length === 1 && left[0]!.edges.length === 4 && left[0]!.edges.every((e) => e.type === "spline")).toBe(true);
  });

  it("a point is painted exactly when the art and every clip hold it (random shapes)", () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const v = () => rnd() * 100;
    const shape = (): SubPath[] => {
      const k = rnd();
      if (k < 0.25) return [circle(v(), v(), 10 + rnd() * 40)];
      if (k < 0.4) return [circle(50, 50, 40), circle(50 + rnd() * 5, 50, 10 + rnd() * 15)];
      if (k < 0.6) return [rect(rnd() * 50, rnd() * 50, 50 + rnd() * 50, 50 + rnd() * 50)];
      return [poly(...Array.from({ length: 3 + Math.floor(rnd() * 5) }, () => [v(), v()] as [number, number]))]; // may cross itself
    };
    const holds = (subs: SubPath[], x: number, y: number) => {
      const loops = subs.map((sp) => {
        const flat = kindTessellate({ id: "p", type: "polyline", closed: true, points: sp.segs[0]!.k === "L" ? pts(sp).map(([a, b]) => ({ x: a!, y: b! })) : ring(sp) } as Entity, 0.01)[0]!;
        return flat;
      });
      let odd = false;
      for (const r of loops) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i]!.y > y !== r[j]!.y > y && x < ((r[j]!.x - r[i]!.x) * (y - r[i]!.y)) / (r[j]!.y - r[i]!.y) + r[i]!.x) odd = !odd;
      return odd;
    };
    const ring = (sp: SubPath) => {
      // Circles of this test: centre and radius from the first two quarter points.
      const s = sp.segs[1]!;
      const left = s.k === "C" ? s.x3 : 0;
      const cx = (sp.x0 + left) / 2;
      const r = (sp.x0 - left) / 2;
      return Array.from({ length: 360 }, (_, i) => ({ x: cx + r * Math.cos((i * Math.PI) / 180), y: sp.y0 + r * Math.sin((i * Math.PI) / 180) }));
    };
    let cut = 0;
    let wrong = 0;
    let tested = 0;
    for (let n = 0; n < 150; n++) {
      const c = new Clipper();
      const art = shape();
      const clips = [shape(), ...(n % 3 === 0 ? [shape()] : [])];
      const clip = clips.reduce<Clip | null>((k, s) => c.add(k, s, true), null);
      const left = c.fill(art, clip, same);
      expect(left).not.toBe("uncropped");
      if (Array.isArray(left)) cut++;
      const h = { id: "h", type: "hatch", loops: Array.isArray(left) ? left : [], paint: { kind: "solid", color: "#000000" }, style: "normal" } as HatchEntity;
      for (let k = 0; k < 60; k++) {
        const [x, y] = [v(), v()];
        const want = holds(art, x, y) && clips.every((s) => holds(s, x, y));
        const got = left === "all" ? holds(art, x, y) : left === "none" ? false : hatchContains(h, { x, y });
        tested++;
        if (want !== got) wrong++;
      }
    }
    expect(cut).toBeGreaterThan(60);
    // Points within a flattening tolerance of an edge may differ; nothing else may.
    expect(wrong / tested).toBeLessThan(0.002);
  });
});

describe("clipping in files", () => {
  const eps = (body: string) => importEps(new TextEncoder().encode(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 200\n%%HiResBoundingBox: 0 0 200 200\n%%EndComments\n${body}\nshowpage\n`));
  const K = 25.4 / 72;
  const xs = (e: Entity) => (e.type === "polyline" ? e.points.map((p) => Math.round(p.x / K)) : []);

  it("EPS: clip, rectclip, gsave / grestore, initclip and AGM's clp", () => {
    const line = "newpath 0 50 moveto 200 50 lineto stroke";
    expect(eps(`gsave 20 20 60 60 rectclip ${line} grestore ${line}`).entities.map(xs)).toEqual([[20, 80], [0, 200]]);
    expect(eps(`newpath 20 20 moveto 80 20 lineto 80 80 lineto 20 80 lineto closepath clip ${line} initclip ${line}`).entities.map(xs)).toEqual([[20, 80], [0, 200]]);
    expect(eps(`20 20 mo 80 20 li 80 80 li 20 80 li cp clp ${line}`).entities.map(xs)).toEqual([[20, 80]]);
    expect(eps(`pgsv 20 20 60 60 rectclip ${line} pgrs ${line}`).entities.map(xs)).toEqual([[20, 80], [0, 200]]);
  });

  it("EPS: a cut fill keeps its colour; a stroke of the same path draws only the visible outline", () => {
    const r = eps("0 0 50 200 rectclip 1 0 0 setrgbcolor newpath 20 20 moveto 80 20 lineto 80 80 lineto 20 80 lineto closepath gsave fill grestore 0 0 1 setrgbcolor stroke");
    expect(r.entities).toHaveLength(2);
    const [f, s] = r.entities as Extract<Entity, { type: "polyline" }>[];
    expect([f!.closed, f!.fill, [...new Set(xs(f!))].sort()]).toEqual([true, "#ff0000", [20, 50]]);
    expect([s!.closed, s!.color, xs(s!)]).toEqual([false, "#0000ff", [50, 20, 20, 50]]);
  });

  it("text and strokes outside the clip are dropped, text it touches stays whole", () => {
    const r = eps("/Helvetica findfont 10 scalefont setfont 0 0 50 50 rectclip 10 10 moveto (in) show 100 100 moveto (out) show");
    expect(r.entities.map((e) => (e.type === "text" ? e.text : e.type))).toEqual(["in"]);
  });
});

describe("hostile clips", () => {
  const time = (f: () => void) => {
    const t0 = Date.now();
    f();
    return Date.now() - t0;
  };
  const star = (n: number, r: number): SubPath => poly(...Array.from({ length: n }, (_, i) => [100 + r * Math.cos(i * 2.399), 100 + r * Math.sin(i * 2.399)] as [number, number]));

  it("a self-crossing star of thousands of points is kept whole and counted, quickly", () => {
    const c = new Clipper();
    const clip = clipOf(c, [star(3000, 90)]);
    const ms = time(() => {
      expect(c.fill([star(3001, 95)], clip, same)).toBe("uncropped");
    });
    expect(ms).toBeLessThan(4000);
    expect(c.uncropped).toBe(1);
  });

  it("the work budget ends a flood of cuts; the rest is kept whole", () => {
    const c = new Clipper();
    const clip = clipOf(c, [star(3000, 90)]);
    const ms = time(() => {
      for (let i = 0; i < 400; i++) c.strokes([star(500, 95)], clip);
    });
    expect(c.uncropped).toBeGreaterThan(0);
    expect(ms).toBeLessThan(20_000);
  }, 30_000);

  it("clip storms and degenerate clips in a file terminate without throwing", () => {
    const enc = (s: string) => new TextEncoder().encode(`%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 200 200\n%%EndComments\n${s}\n`);
    const big = `newpath 0 0 moveto 1 1 20000 {dup 7 mul 200 mod exch 13 mul 200 mod lineto} for`;
    const ms = time(() => {
      importEps(enc(`${big} {clip} loop`), { maxOps: 2_000_000 });
      importEps(enc(`{newpath 0 0 moveto 5 0 lineto clip 0 0 moveto clip 1e300 1e300 1 1 rectclip 0 0 0 0 rectclip 0 0 9 9 rectfill} loop`), { maxOps: 500_000 });
      importEps(enc(`clip eoclip stroke fill initclip grestore clip pgrs pgrs`));
      importPdf(new TextEncoder().encode("%PDF-1.4\nW W* n sh scn"));
    });
    expect(ms).toBeLessThan(20_000);
  }, 30_000);
});
