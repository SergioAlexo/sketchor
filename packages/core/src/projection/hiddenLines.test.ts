import { describe, expect, it } from "vitest";
import type { Entity, InsertEntity } from "../entities";
import { layoutFieldContext } from "../layouts/fields";
import { paperSpec } from "../layouts/types";
import { standardScaleName } from "../layouts/viewport";
import { boundsOf } from "../dxf";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { ellipsePointAt } from "../ellipse";
import { Occluder } from "./occlude";
import type { V3 } from "./outline";
import { asImported, box, round, together, torus, type Solid } from "./solidFixtures";
import { projectView } from "./view";
import { STANDARD_VIEWS, threeViews, viewCommand, viewSheetCommand } from "./views";

/**
 * Drawing views cut from a 3D model, checked on solids whose views anyone can
 * work out by hand. What goes wrong otherwise is expensive: a part drawn
 * mirrored is made mirrored, a dashed line drawn solid is a hole that is not
 * there, and an end that stops short of the edge it meets cannot be snapped to
 * or dimensioned.
 *
 * Tolerance: fixtures are exact doubles, so exact results are held to 1e-4 mm
 * on 100 mm parts; the code's own noise floor there is about 1.4e-4.
 */

/** A small seeded generator, so a failure repeats. */
const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const view = (s: Solid, dir: V3, up?: V3) => projectView(s.mesh, s.edges, dir, { keepOrigin: true, up })!;
const FRONT: V3 = [0, -1, 0], TOP: V3 = [0, 0, 1], RIGHT: V3 = [1, 0, 0];

/** Lines as sorted "x,y x,y" strings, so sets compare without caring about order or direction. */
const lines = (es: Entity[]) =>
  es.flatMap((e) => {
    if (e.type !== "line") return [];
    const p = [e.a, e.b].map((q) => `${(q.x + 1e-9).toFixed(3)},${(q.y + 1e-9).toFixed(3)}`.replace(/-0\.000/g, "0.000"));
    return [p.sort().join(" ")];
  }).sort();
const want = (...ls: [number, number, number, number][]) => lines(ls.map(([x, y, u, v]) => ({ id: "x", type: "line", a: { x, y }, b: { x: u, y: v } })));
const kinds = (es: Entity[]) => es.map((e) => e.type).sort().join(" ");

describe("hidden and visible lines", () => {
  const holed = box([0, 0, 0], [100, 60, 20], { x: 40, y: 30, r: 10 });

  it("a box from an angle shows nine edges and hides the three behind", () => {
    const r = view(box([0, 0, 0], [40, 30, 20]), [1, -1, 1]);
    expect(kinds(r.entities)).toBe(Array(9).fill("line").join(" "));
    expect(kinds(r.hidden)).toBe("line line line");
  });

  it("a through hole is a full circle from above, with nothing dashed under it", () => {
    const r = view(holed, TOP);
    expect(kinds(r.entities)).toBe("circle line line line line");
    expect(r.hidden).toEqual([]);
  });

  it("from the front the hole is two dashed lines at its true radius, not at its facets", () => {
    const r = view(holed, FRONT);
    expect(lines(r.entities)).toEqual(want([0, 0, 100, 0], [100, 0, 100, 20], [100, 20, 0, 20], [0, 20, 0, 0]));
    expect(lines(r.hidden)).toEqual(want([30, 0, 30, 20], [50, 0, 50, 20]));
  });

  it("a stepped block: the riser shows from the front and right, the tread line is dashed from behind the step", () => {
    const s = together(box([0, 0, 0], [100, 50, 20]), box([0, 0, 20], [40, 50, 50]));
    expect(lines(view(s, FRONT).entities)).toEqual(
      want([0, 0, 100, 0], [0, 20, 100, 20], [0, 50, 40, 50], [0, 20, 0, 50], [40, 20, 40, 50], [0, 0, 0, 20], [100, 0, 100, 20]),
    );
    const left = view(s, [-1, 0, 0]);
    expect(left.hidden).toEqual([]);
    expect(boundsOf(left.entities)).toMatchObject({ minX: -50, maxX: 0, minY: 0, maxY: 50 });
  });

  it("one box hiding part of another splits its edges exactly at the outline", () => {
    const s = together(box([0, 0, 0], [40, 10, 30]), box([25, 50, 10], [70, 60, 45]));
    const r = view(s, FRONT);
    expect(lines(r.entities)).toEqual(
      want([0, 0, 40, 0], [40, 0, 40, 30], [40, 30, 0, 30], [0, 30, 0, 0], [40, 10, 70, 10], [70, 10, 70, 45], [70, 45, 25, 45], [25, 45, 25, 30]),
    );
    expect(lines(r.hidden)).toEqual(want([25, 10, 25, 30], [25, 10, 40, 10]));
    // From behind (X runs the other way) it is the second box that does the covering.
    expect(lines(view(s, [0, 1, 0]).hidden)).toEqual(want([-40, 10, -40, 30], [-40, 30, -25, 30]));
  });

  it("an edge running along the diagonal between two covering triangles is hidden", () => {
    const s = box([0, 0, 10], [50, 50, 20]);
    const r = projectView(s.mesh, [{ kind: "line", points: [5, 5, 0, 45, 45, 0] }], TOP, { keepOrigin: true })!;
    expect(r.entities).toEqual([]);
    expect(lines(r.hidden)).toEqual(want([5, 5, 45, 45]));
  });

  it("no two entities of a view draw the same stretch twice", () => {
    for (const dir of [TOP, FRONT, RIGHT]) {
      const all = view(holed, dir);
      const ls = lines([...all.entities, ...all.hidden]);
      expect(new Set(ls).size).toBe(ls.length);
    }
  });
});

describe.each([
  ["with true normals", (x: Solid) => x],
  ["as imported: normals averaged from facets, 32-bit points", asImported],
])("exact curves, %s", (_how, load) => {
  const view = (x: Solid, dir: V3) => projectView(load(x).mesh, load(x).edges, dir, { keepOrigin: true })!;

  it("a cylinder from the side is a rectangle of its true diameter", () => {
    const r = view(round(0, 0, 0, 50, 10), FRONT);
    expect(lines(r.entities)).toEqual(want([-10, 0, 10, 0], [10, 0, 10, 50], [10, 50, -10, 50], [-10, 50, -10, 0]));
    expect(r.hidden).toEqual([]);
  });

  it("a cylinder at 45 degrees: a full ellipse, and a lower rim that turns dashed at the contour lines", () => {
    for (const turn of [0, 0.05, 0.1]) {
      const r = view(round(0, 0, 0, 50, 10, 10, 24, turn), [0, -1, 1]);
      const [low, high] = r.entities.flatMap((e) => (e.type === "ellipse" ? [e] : [])).sort((a, b) => a.center.y - b.center.y);
      expect(r.entities).toHaveLength(4);
      expect(high.ratio).toBeCloseTo(Math.SQRT1_2, 6);
      expect(high.end - high.start).toBeCloseTo(2 * Math.PI, 6);
      expect(low.end - low.start).toBeCloseTo(Math.PI, 4);
      const ends = [low.start, low.end].map((t) => ellipsePointAt(low, t));
      expect(ends.map((p) => p.x).sort((a, b) => a - b)[0]).toBeCloseTo(-10, 4);
      for (const p of ends) expect(p.y).toBeCloseTo(0, 4);
      // The seen half is the one nearer the viewer: the bottom of the paper.
      expect(ellipsePointAt(low, (low.start + low.end) / 2).y).toBeLessThan(0);
      expect(kinds(r.hidden)).toBe("ellipse");
    }
  });

  it("a contour that falls on the seam or between vertices is there either way", () => {
    for (const turn of [0, 0.01, 0.13, 0.26]) {
      const r = view(round(0, 0, 0, 50, 10, 6, 24, turn), FRONT);
      expect(lines(r.entities)).toEqual(want([-10, 0, 10, 0], [10, 0, 6, 50], [6, 50, -6, 50], [-6, 50, -10, 0]));
    }
  });

  it("a cone's outline meets at its tip", () => {
    const r = view(round(0, 0, 0, 50, 10, 0), FRONT);
    expect(lines(r.entities)).toEqual(want([-10, 0, 10, 0], [10, 0, 0, 50], [-10, 0, 0, 50]));
  });

  it("a sphere is a circle from anywhere, a torus from above is two", () => {
    for (const dir of [TOP, FRONT, [0.3, -1, 0.7] as V3]) {
      const r = view(torus(0, 10), dir);
      expect(kinds(r.entities)).toBe("circle");
      if (r.entities[0].type === "circle") expect(r.entities[0].radius).toBeCloseTo(10, 5);
    }
    const ring = view(torus(20, 5), TOP).entities.flatMap((e) => (e.type === "circle" ? [e.radius] : [])).sort((a, b) => a - b);
    expect(ring).toHaveLength(2);
    // A free-form contour, so interpolated: within 0.01 where the bare facets are 0.12 off.
    expect(ring[0]).toBeCloseTo(15, 2);
    expect(ring[1]).toBeCloseTo(25, 2);
  });

  it("an edge seen through a hole ends on the true circle, one behind a cylinder on its true contour", () => {
    const through = together(box([0, 0, 0], [100, 60, 20], { x: 40, y: 30, r: 10 }), box([0, 33, -10], [100, 40, -5]));
    const seen = view(through, TOP).entities.find((e) => e.type === "line" && Math.abs(e.a.y - 33) < 1e-6 && Math.abs(e.b.y - 33) < 1e-6);
    const half = Math.sqrt(100 - 9);
    if (seen?.type !== "line") throw new Error("the edge under the hole is missing");
    const xs = [seen.a.x, seen.b.x].sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(40 - half, 4);
    expect(xs[1]).toBeCloseTo(40 + half, 4);

    const behind = view(together(round(0, 0, 0, 50, 10), box([-30, 20, 10], [30, 25, 20])), FRONT);
    expect(lines(behind.hidden)).toEqual(want([-10, 10, 10, 10], [-10, 20, 10, 20]));
  });
});

describe("which way round", () => {
  // Three boxes along the axes, all different, so no turn or mirror of a view can pass for another.
  const s = together(box([0, 0, 0], [30, 5, 5]), box([0, 5, 0], [5, 20, 5]), box([0, 0, 5], [5, 5, 10]));
  it.each([
    ["front", FRONT, undefined, [0, 0, 30, 10]],
    ["back", [0, 1, 0], undefined, [-30, 0, 0, 10]],
    ["right", RIGHT, undefined, [0, 0, 20, 10]],
    ["left", [-1, 0, 0], undefined, [-20, 0, 0, 10]],
    ["top", TOP, undefined, [0, 0, 30, 20]],
    ["bottom", [0, 0, -1], [0, -1, 0], [0, -20, 30, 0]],
  ] as [string, V3, V3 | undefined, number[]][])("%s is not mirrored", (_n, dir, up, b) => {
    const got = boundsOf(view(s, dir, up).entities)!;
    [got.minX, got.minY, got.maxX, got.maxY].forEach((x, i) => expect(x).toBeCloseTo(b[i], 6));
  });

  it("third angle puts the top view above and the right view to the right; first angle the opposite; both line up", () => {
    for (const angle of ["third", "first"] as const) {
      const { frames: f, visible } = threeViews(s.mesh, s.edges, { angle, gap: 7 })!;
      expect([f.front.maxX - f.front.minX, f.front.maxY - f.front.minY].map(Math.round)).toEqual([30, 10]);
      expect(f.top.minX).toBeCloseTo(f.front.minX, 6);
      expect(f.top.maxX).toBeCloseTo(f.front.maxX, 6);
      expect(f.right.minY).toBeCloseTo(f.front.minY, 6);
      expect(f.right.maxY).toBeCloseTo(f.front.maxY, 6);
      if (angle === "third") {
        expect(f.top.minY - f.front.maxY).toBeCloseTo(7, 6);
        expect(f.right.minX - f.front.maxX).toBeCloseTo(7, 6);
      } else {
        expect(f.front.minY - f.top.maxY).toBeCloseTo(7, 6);
        expect(f.front.minX - f.right.maxX).toBeCloseTo(7, 6);
      }
      const all = boundsOf(visible)!;
      expect([all.minX, all.minY].map((x) => Math.abs(x) < 1e-9)).toEqual([true, true]);
    }
  });

  it("the standard views look from where their names say", () => {
    expect(STANDARD_VIEWS.front.dir).toEqual(FRONT);
    expect(threeViews({ positions: [], indices: [] }, [], { angle: "third" })).toBeNull();
  });
});

describe("viewCommand", () => {
  const s = box([0, 0, 0], [100, 60, 20], { x: 40, y: 30, r: 10 });
  const sheet = threeViews(s.mesh, s.edges, { angle: "first" })!;
  const run = (hidden: boolean) => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute(viewCommand(sheet, { hidden }));
    return { doc, bus };
  };
  it("puts dashed lines on HIDDEN, in one undo step", () => {
    const { doc, bus } = run(true);
    expect(doc.getRecord("layers", "HIDDEN")).toMatchObject({ linetype: "HIDDEN" });
    expect(doc.all().filter((e) => e.layer === "HIDDEN")).toHaveLength(4); // the hole, from the front and the right
    expect(doc.all().filter((e) => e.layer === "VISIBLE")).toHaveLength(sheet.visible.length);
    bus.undo();
    expect(doc.all()).toEqual([]);
    expect(doc.getRecord("layers", "HIDDEN")).toBeUndefined();
  });
  it("without hidden lines there is no HIDDEN layer", () => {
    const { doc } = run(false);
    expect(doc.getRecord("layers", "HIDDEN")).toBeUndefined();
    expect(doc.all().every((e) => e.layer === "VISIBLE")).toBe(true);
  });
});

describe("viewSheetCommand", () => {
  // The scale printed in the title block is what a shop reads off the paper: it must be the one the views are drawn at.
  const s = box([0, 0, 0], [1000, 600, 200], { x: 400, y: 300, r: 100 });
  const sheet = threeViews(s.mesh, s.edges, { angle: "first" })!;
  it("puts the views on paper at a standard scale the title block reads, in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const made = viewSheetCommand(sheet, { hidden: true, paper: paperSpec("A3", "landscape"), title: "Bracket" });
    bus.execute(made.command);
    const vp = doc.all().find((e) => e.type === "viewport");
    expect(vp?.type === "viewport" && [vp.space, vp.scale]).toEqual([made.layout, made.scale]);
    expect(standardScaleName(made.scale)).not.toBeNull();
    const block = doc.all().find((e) => e.type === "insert")!;
    const fields = layoutFieldContext(doc, block as InsertEntity)!;
    expect(fields.scale).toBe(standardScaleName(made.scale));
    expect(fields.custom?.title).toBe("Bracket");
    bus.undo();
    expect(doc.all()).toEqual([]);
  });
  it("still draws the views when the sheet is too small", () => {
    const made = viewSheetCommand(sheet, { hidden: false, paper: paperSpec("Custom", "landscape", { w: 20, h: 20 }), title: "x" });
    expect(made.layout).toBeNull();
    const doc = new SketchDocument();
    new CommandBus(doc).execute(made.command);
    expect(doc.all()).toHaveLength(sheet.visible.length);
  });
});

describe("robustness and cost", () => {
  it("NaN, truncated and degenerate input gives a result, never a throw or NaN", () => {
    const s = box([0, 0, 0], [10, 10, 10]);
    const bad = { ...s.mesh, positions: s.mesh.positions.map((x, i) => (i === 4 ? NaN : x)), indices: [...s.mesh.indices.slice(0, -1), 9999, 3] };
    const r = projectView(bad, [...s.edges, { kind: "circle", points: [0, 0], center: [0, 0, 0], radius: 1, normal: [0, 0, 0] }, { kind: "line", points: [NaN, 0, 0, 1, 1, 1] }], [1, 2, 3])!;
    expect(JSON.stringify([r.entities, r.hidden])).not.toMatch(/null|NaN/);
    expect(projectView(s.mesh, s.edges, [NaN, 0, 1])).toBeNull();
  });

  it("the clipper agrees with a ray cast on random triangles", () => {
    const rnd = mulberry32(7);
    const n = 60;
    const P = Float64Array.from({ length: n * 9 }, (_, i) => (i % 3 === 2 ? rnd() * 100 : rnd() * 40 + 60 * Math.floor(((i / 9) | 0) / 30) * rnd()));
    const I = Array.from({ length: n * 3 }, (_, i) => i);
    const occ = new Occluder(P, I, 0, 0, 100, 100, 1e-7);
    const over = (u: number, v: number) => {
      let best = -Infinity;
      for (let t = 0; t < n; t++) {
        const f = [0, 1, 2, 3].map((k) => occ.boundary(t, k));
        if (f[0] && f[1]!(u, v, 0) > 0 && f[2]!(u, v, 0) > 0 && f[0](u, v, 0) > 0) best = Math.max(best, f[3]!(u, v, 0));
      }
      return best;
    };
    let hiddenSeen = 0;
    for (let k = 0; k < 150; k++) {
      const a = [rnd() * 100, rnd() * 100, rnd() * 100], b = [rnd() * 100, rnd() * 100, rnd() * 100];
      const spans = occ.hidden(a[0], a[1], a[2], b[0], b[1], b[2]);
      for (let j = 0; j < 40; j++) {
        const t = rnd();
        if (spans.some((s) => Math.abs(s.a - t) < 1e-5 || Math.abs(s.b - t) < 1e-5)) continue;
        const [u, v, d] = a.map((x, i) => x + (b[i] - x) * t);
        const truth = over(u, v) > d;
        if (truth) hiddenSeen++;
        expect(spans.some((s) => t > s.a && t < s.b)).toBe(truth);
      }
    }
    expect(hiddenSeen).toBeGreaterThan(500);
  });

  it("an assembly of 3,000 parts projects in seconds", () => {
    const parts: Solid[] = [];
    for (let i = 0; i < 3000; i++) {
      const x = (i % 20) * 30, y = (Math.floor(i / 20) % 15) * 30, z = Math.floor(i / 300) * 30;
      parts.push(i % 2 ? round(x + 10, y + 10, z, z + 20, 8) : box([x, y, z], [x + 22, y + 22, z + 12], { x: x + 11, y: y + 11, r: 5 }));
    }
    const s = together(...parts);
    const took: string[] = [];
    for (const [name, dir] of [["front", FRONT], ["iso", [1, -1, 1]]] as [string, V3][]) {
      const t = performance.now();
      const r = view(s, dir);
      took.push(`${name} ${Math.round(performance.now() - t)} ms, ${r.entities.length} + ${r.hidden.length} entities`);
      expect(r.entities.length).toBeGreaterThan(100);
      // Generous: this guards against quadratic growth, not a slow machine.
      expect(performance.now() - t).toBeLessThan(30_000);
    }
    console.info(`${s.mesh.indices.length / 3} triangles, ${s.edges.length} edges: ${took.join("; ")}`);
  }, 90_000);
});
