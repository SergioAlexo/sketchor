import { describe, expect, it } from "vitest";
import type { Constraint, PointRef } from "../constraints";
import type { ArcEntity, CircleEntity, Entity, LineEntity, PointEntity } from "../entities";
import type { Point } from "../geometry";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { solveDeadline, solveSketch } from "./solve";

/**
 * SK-10 / SK-11. A user types a new angle and the solver says "conflict"
 * though the drawing is plainly possible, or it succeeds and the triangle has
 * turned inside out. Each family below builds the *correct* layout for any
 * parameters in closed form, so for a random edit the right answer - reachable,
 * and on the same side - is known to exist before the solver is asked.
 *
 * SKETCH_FLIP_TRIALS=300 runs the wider probe and prints the counts.
 */

type Params = Record<string, number>;
interface Family {
  /** Random valid starting parameters. */
  draw: (r: () => number) => Params;
  /** The layout that satisfies `constraints(p)`, always on the same branch; null when `p` has no such layout. */
  build: (p: Params) => Entity[] | null;
  constraints: (p: Params) => Constraint[];
  /** Quantities whose signs say which mirror image this is. */
  signs: (at: (id: string) => Entity) => number[];
  /** Range of a random edit. */
  edit?: (key: string, value: number, r: () => number) => number;
}

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const P = (x: number, y: number): Point => ({ x, y });
const polar = (o: Point, len: number, a: number) => P(o.x + len * Math.cos(a), o.y + len * Math.sin(a));
const line = (id: string, a: Point, b: Point): LineEntity => ({ id, type: "line", a, b });
const circle = (id: string, center: Point, radius: number): CircleEntity => ({ id, type: "circle", center, radius });
const arc = (id: string, center: Point, radius: number, startAngle: number, endAngle: number): ArcEntity => ({ id, type: "arc", center, radius, startAngle, endAngle, ccw: true });
const point = (id: string, p: Point): PointEntity => ({ id, type: "point", p });
const ref = (s: string): PointRef => ({ entityId: s.split(".")[0], point: (s.split(".")[1] ?? "center") as "a" });
let k = 0;
const id = () => `k${k++}`;
const co = (a: string, b: string): Constraint => ({ id: id(), type: "coincident", a: ref(a), b: ref(b) });
const dist = (a: string, b: string, value: number, axis?: "x" | "y"): Constraint => ({ id: id(), type: "distance", a: ref(a), b: ref(b), value, ...(axis ? { axis } : {}) });
const len = (l: string, value: number) => dist(`${l}.a`, `${l}.b`, value);
const fix = (entityId: string): Constraint => ({ id: id(), type: "fix", entityId });
const rad = (entityId: string, value: number): Constraint => ({ id: id(), type: "radius", entityId, value });
const ang = (a: string, b: string, value: number): Constraint => ({ id: id(), type: "angle", a, b, value });
const tan = (a: string, b: string): Constraint => ({ id: id(), type: "tangent", a, b });
const on = (p: string, entityId: string): Constraint => ({ id: id(), type: "point-on-curve", point: ref(p), entityId });
const hor = (entityId: string): Constraint => ({ id: id(), type: "horizontal", entityId });
const ver = (entityId: string): Constraint => ({ id: id(), type: "vertical", entityId });

const orient = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const L = (e: Entity) => e as LineEntity;
const C = (e: Entity) => e as CircleEntity;
const A = (e: Entity) => e as ArcEntity;
const Q = (e: Entity) => (e as PointEntity).p;
const dot = (l: LineEntity, x: number, y: number) => (l.b.x - l.a.x) * x + (l.b.y - l.a.y) * y;
const ends = (a: ArcEntity): [Point, Point] => [polar(a.center, a.radius, a.startAngle), polar(a.center, a.radius, a.endAngle)];
/** Positive when line -> arc start (or arc end -> line) runs on without doubling back. */
const smoothIn = (l: LineEntity, a: ArcEntity) => dot(l, -Math.sin(a.startAngle), Math.cos(a.startAngle));
const smoothOut = (a: ArcEntity, l: LineEntity) => dot(l, -Math.sin(a.endAngle), Math.cos(a.endAngle));
/** Third corner at `ra` from a and `rb` from b, left of a->b. */
const apex = (a: Point, b: Point, ra: number, rb: number): Point | null => {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const x = (d * d + ra * ra - rb * rb) / (2 * d);
  const h2 = ra * ra - x * x;
  if (!(h2 > (0.05 * Math.min(ra, rb)) ** 2)) return null;
  const h = Math.sqrt(h2);
  const [ux, uy] = [(b.x - a.x) / d, (b.y - a.y) / d];
  return P(a.x + ux * x - uy * h, a.y + uy * x + ux * h);
};
const between = (r: () => number, lo: number, hi: number) => lo + r() * (hi - lo);
const deg = Math.PI / 180;

const strip = (n: number): Family => ({
  draw: (r) => Object.fromEntries([["d0", between(r, 40, 80)], ...Array.from({ length: n }, (_, i) => [[`p${i}`, between(r, 40, 80)], [`q${i}`, between(r, 40, 80)]]).flat()]),
  build: (p) => {
    const pts = [P(0, 0), P(p.d0, 0)];
    for (let i = 0; i < n; i++) {
      const [a, b] = i % 2 ? [pts[i + 1], pts[i]] : [pts[i], pts[i + 1]];
      const c = i % 2 ? apex(a, b, p[`q${i}`], p[`p${i}`]) : apex(a, b, p[`p${i}`], p[`q${i}`]);
      if (!c) return null;
      pts.push(c);
    }
    return pts.map((q, i) => point(`P${i}`, q));
  },
  constraints: (p) => [
    fix("P0"),
    dist("P0", "P1", p.d0),
    dist("P0", "P1", 0, "y"),
    ...Array.from({ length: n }, (_, i) => [dist(`P${i}`, `P${i + 2}`, p[`p${i}`]), dist(`P${i + 1}`, `P${i + 2}`, p[`q${i}`])]).flat(),
  ],
  signs: (at) => Array.from({ length: n }, (_, i) => orient(Q(at(`P${i}`)), Q(at(`P${i + 1}`)), Q(at(`P${i + 2}`)))),
});

const FAMILIES: Record<string, Family> = {
  triangle: {
    draw: (r) => ({ l: between(r, 30, 90), m: between(r, 30, 90) }),
    build: (p) => {
      const c = apex(P(0, 0), P(60, 0), p.l, p.m);
      return c && [line("g", P(0, 0), P(60, 0)), line("l", P(0, 0), c), line("m", P(60, 0), c)];
    },
    constraints: (p) => [fix("g"), co("g.a", "l.a"), co("g.b", "m.a"), co("l.b", "m.b"), len("l", p.l), len("m", p.m)],
    signs: (at) => [orient(P(0, 0), P(60, 0), L(at("l")).b)],
  },
  strip3: strip(3),
  strip8: strip(8),
  fourBar: {
    draw: (r) => ({ crank: between(r, 15, 40), coupler: between(r, 60, 120), rocker: between(r, 40, 90), angle: between(r, 10, 350) * deg }),
    build: (p) => {
      const [a, d] = [P(0, 0), P(80, 0)];
      const b = polar(a, p.crank, p.angle);
      const c = apex(b, d, p.coupler, p.rocker);
      return c && [line("g", a, d), line("k", a, b), line("c", b, c), line("r", d, c)];
    },
    constraints: (p) => [fix("g"), co("g.a", "k.a"), co("k.b", "c.a"), co("c.b", "r.b"), co("r.a", "g.b"), len("k", p.crank), len("c", p.coupler), len("r", p.rocker), ang("g", "k", p.angle)],
    signs: (at) => [orient(L(at("k")).b, P(80, 0), L(at("c")).b)],
    edit: (key, v, r) => (key === "angle" ? between(r, 1, 359) * deg : v * 4 ** between(r, -1, 1)),
  },
  angle: {
    draw: (r) => ({ l: between(r, 20, 80), t: between(r, 1, 179) * deg }),
    build: (p) => [line("g", P(0, 0), P(50, 0)), line("l", P(0, 0), polar(P(0, 0), p.l, p.t))],
    constraints: (p) => [fix("g"), co("g.a", "l.a"), len("l", p.l), ang("g", "l", p.t)],
    signs: (at) => [orient(P(0, 0), P(50, 0), L(at("l")).b)],
    edit: (key, v, r) => (key === "t" ? (r() < 0.5 ? between(r, 0.5, 6) : between(r, 174, 179.5)) * deg : v * 10 ** between(r, -1, 1)),
  },
  angleFreeLength: {
    draw: (r) => ({ t: between(r, 1, 179) * deg }),
    build: (p) => [line("g", P(0, 0), P(50, 0)), line("l", P(0, 0), polar(P(0, 0), 40, p.t))],
    constraints: (p) => [fix("g"), co("g.a", "l.a"), ang("g", "l", p.t)],
    // The length is free, but a line that shrank to a tenth or grew tenfold is not what an angle edit means.
    signs: (at) => [orient(P(0, 0), P(50, 0), L(at("l")).b), Math.hypot(L(at("l")).b.x, L(at("l")).b.y) - 4, 400 - Math.hypot(L(at("l")).b.x, L(at("l")).b.y)],
    edit: (_k, _v, r) => (r() < 0.5 ? between(r, 0.5, 6) : between(r, 174, 179.5)) * deg,
  },
  polygon: {
    draw: (r) => ({ a: between(r, 20, 90), b: between(r, 20, 90), c: between(r, 20, 90), t: between(r, 20, 80) * deg, u: between(r, 20, 80) * deg }),
    build: (p) => {
      const q = [P(0, 0), P(p.a, 0)];
      q.push(polar(q[1], p.b, p.t), polar(polar(q[1], p.b, p.t), p.c, p.t + p.u));
      return [line("a", q[0], q[1]), line("b", q[1], q[2]), line("c", q[2], q[3]), line("d", q[3], q[0])];
    },
    constraints: (p) => [co("a.b", "b.a"), co("b.b", "c.a"), co("c.b", "d.a"), co("d.b", "a.a"), hor("a"), len("a", p.a), len("b", p.b), len("c", p.c), ang("a", "b", p.t), ang("b", "c", p.u)],
    signs: (at) => [orient(L(at("a")).a, L(at("a")).b, L(at("b")).b), orient(L(at("b")).a, L(at("b")).b, L(at("c")).b), dot(L(at("a")), 1, 0)],
    edit: (key, v, r) => (key.length && "tu".includes(key) ? between(r, 2, 178) * deg : v * 10 ** between(r, -1, 1)),
  },
  rectangle: {
    draw: (r) => ({ w: between(r, 20, 90), h: between(r, 20, 90) }),
    build: (p) => {
      const q = [P(0, 0), P(p.w, 0), P(p.w, p.h), P(0, p.h)];
      return [0, 1, 2, 3].map((i) => line("abcd"[i], q[i], q[(i + 1) % 4]));
    },
    constraints: (p) => [co("a.b", "b.a"), co("b.b", "c.a"), co("c.b", "d.a"), co("d.b", "a.a"), hor("a"), hor("c"), ver("b"), ver("d"), len("a", p.w), len("b", p.h)],
    signs: (at) => [dot(L(at("a")), 1, 0), dot(L(at("b")), 0, 1)],
  },
  axisChain: {
    draw: (r) => ({ a: between(r, 5, 40), b: between(r, 5, 40), c: between(r, 5, 40), d: between(r, 5, 40) }),
    build: (p) => {
      let x = 0;
      return [point("P0", P(0, 0)), ...["a", "b", "c", "d"].map((n, i) => point(`P${i + 1}`, P((x += p[n]), 0)))];
    },
    constraints: (p) => [fix("P0"), ...["a", "b", "c", "d"].map((n, i) => dist(`P${i}`, `P${i + 1}`, p[n], "x"))],
    signs: (at) => [0, 1, 2, 3].map((i) => Q(at(`P${i + 1}`)).x - Q(at(`P${i}`)).x),
  },
  circleCircle: {
    draw: (r) => ({ r: between(r, 25, 80), s: between(r, 25, 80) }),
    build: (p) => {
      const c = apex(P(0, 0), P(60, 0), p.r, p.s);
      return c && [circle("c", P(0, 0), p.r), circle("d", P(60, 0), p.s), point("O", P(0, 0)), point("X", P(60, 0)), point("p", c)];
    },
    constraints: (p) => [fix("O"), fix("X"), co("O", "c"), co("X", "d"), rad("c", p.r), rad("d", p.s), on("p", "c"), on("p", "d")],
    signs: (at) => [Q(at("p")).y, C(at("c")).radius, C(at("d")).radius],
  },
  circleLine: {
    draw: (r) => ({ r: between(r, 25, 80), h: between(r, 2, 20) }),
    build: (p) => (p.r <= p.h * 1.02 ? null : [point("O", P(0, 0)), circle("c", P(0, 0), p.r), line("l", P(-50, p.h), P(50, p.h)), point("p", P(Math.sqrt(p.r ** 2 - p.h ** 2), p.h))]),
    constraints: (p) => [fix("O"), co("O", "c"), rad("c", p.r), hor("l"), dist("O", "l.a", p.h, "y"), dist("O", "l.a", 50, "x"), len("l", 100), on("p", "c"), on("p", "l")],
    signs: (at) => [Q(at("p")).x, L(at("l")).a.y, dot(L(at("l")), 1, 0)],
  },
  circleTwoLines: {
    draw: (r) => ({ r: between(r, 5, 30), t: between(r, 20, 160) * deg }),
    build: (p) => {
      const c = polar(P(0, 0), p.r / Math.sin(p.t / 2), p.t / 2);
      return [line("g", P(0, 0), P(100, 0)), line("l", P(0, 0), polar(P(0, 0), 100, p.t)), circle("c", c, p.r)];
    },
    constraints: (p) => [fix("g"), co("g.a", "l.a"), len("l", 100), ang("g", "l", p.t), rad("c", p.r), tan("g", "c"), tan("l", "c")],
    signs: (at) => [C(at("c")).center.y, -orient(P(0, 0), L(at("l")).b, C(at("c")).center)],
    edit: (key, v, r) => (key === "t" ? between(r, 5, 175) * deg : v * 10 ** between(r, -1, 1)),
  },
  circleTwoCircles: {
    draw: (r) => ({ a: between(r, 10, 25), b: between(r, 10, 25), r: between(r, 15, 60) }),
    build: (p) => {
      if (p.a + p.b > 58) return null;
      const c = apex(P(0, 0), P(60, 0), p.a + p.r, p.b + p.r);
      return c && [point("O", P(0, 0)), point("X", P(60, 0)), circle("c", P(0, 0), p.a), circle("d", P(60, 0), p.b), circle("t", c, p.r)];
    },
    constraints: (p) => [fix("O"), fix("X"), co("O", "c"), co("X", "d"), rad("c", p.a), rad("d", p.b), rad("t", p.r), tan("t", "c"), tan("t", "d")],
    // External tangency on both, above the centre line.
    signs: (at) => ["c", "d"].map((n) => Math.hypot(C(at(n)).center.x - C(at("t")).center.x, C(at(n)).center.y - C(at("t")).center.y) - Math.max(C(at(n)).radius, C(at("t")).radius)).concat(C(at("t")).center.y),
  },
  fillet: {
    draw: (r) => ({ r: between(r, 3, 12), t: between(r, 40, 140) * deg }),
    build: (p) => {
      const d = p.r / Math.tan(p.t / 2);
      if (d > 95) return null;
      const c = polar(P(0, 0), p.r / Math.sin(p.t / 2), p.t / 2);
      const s = Math.PI / 2 + p.t;
      return [point("O", P(0, 0)), line("g", P(d, 0), P(100, 0)), line("l", polar(P(0, 0), 100, p.t), polar(P(0, 0), d, p.t)), arc("f", c, p.r, s, Math.PI * 1.5)];
    },
    constraints: (p) => [fix("O"), hor("g"), on("O", "g"), on("O", "l"), dist("O", "g.b", 100), dist("O", "l.a", 100), ang("l", "g", Math.PI - p.t), rad("f", p.r), co("l.b", "f.a"), co("f.b", "g.a"), tan("l", "f"), tan("f", "g")],
    signs: (at) => [smoothIn(L(at("l")), A(at("f"))), smoothOut(A(at("f")), L(at("g"))), L(at("g")).b.x, L(at("l")).a.y, A(at("f")).center.y],
    edit: (key, v, r) => (key === "t" ? between(r, 15, 165) * deg : v * 8 ** between(r, -1, 1)),
  },
  slot: {
    draw: (r) => ({ r: between(r, 4, 20), l: between(r, 20, 100) }),
    build: (p) => [
      line("t", P(p.l, p.r), P(0, p.r)),
      arc("w", P(0, 0), p.r, Math.PI / 2, Math.PI * 1.5),
      line("b", P(0, -p.r), P(p.l, -p.r)),
      arc("e", P(p.l, 0), p.r, -Math.PI / 2, Math.PI / 2),
    ],
    constraints: (p) => [co("t.b", "w.a"), co("w.b", "b.a"), co("b.b", "e.a"), co("e.b", "t.a"), tan("t", "w"), tan("w", "b"), tan("b", "e"), tan("e", "t"), hor("b"), rad("w", p.r), dist("w.center", "e.center", p.l)],
    signs: (at) => [smoothIn(L(at("t")), A(at("w"))), smoothOut(A(at("w")), L(at("b"))), smoothIn(L(at("b")), A(at("e"))), smoothOut(A(at("e")), L(at("t"))), dot(L(at("b")), 1, 0), L(at("t")).a.y - L(at("b")).a.y],
  },
  slider: {
    draw: (r) => ({ crank: between(r, 10, 30), rod: between(r, 50, 100), t: between(r, 5, 175) * deg }),
    build: (p) => {
      const b = polar(P(0, 0), p.crank, p.t);
      const h = p.rod ** 2 - b.y ** 2;
      return h < (0.1 * p.rod) ** 2 ? null : [line("g", P(0, 0), P(100, 0)), line("k", P(0, 0), b), line("c", b, P(b.x + Math.sqrt(h), 0))];
    },
    constraints: (p) => [fix("g"), co("g.a", "k.a"), co("k.b", "c.a"), on("c.b", "g"), len("k", p.crank), len("c", p.rod), ang("g", "k", p.t)],
    signs: (at) => [dot(L(at("c")), 1, 0)],
    edit: (key, v, r) => (key === "t" ? between(r, 2, 358) * deg : v * 5 ** between(r, -1, 1)),
  },
};

function runFamily(f: Family, trials: number, seed: number, one: boolean) {
  const r = rng(seed);
  const out = { trials: 0, failed: 0, flipped: 0, iterations: 0, bad: [] as { p: Params; q: Params; why: string }[] };
  for (let guard = 0; out.trials < trials && guard < trials * 50; guard++) {
    const p = f.draw(r);
    const start = f.build(p);
    if (!start) continue;
    const q = { ...p };
    const keys = Object.keys(p);
    const chosen = one ? [keys[Math.floor(r() * keys.length)]] : keys;
    for (const key of chosen) q[key] = f.edit ? f.edit(key, p[key], r) : p[key] * 10 ** between(r, -1, 1);
    if (!f.build(q)) continue;
    out.trials++;
    const cs = f.constraints(q);
    const s = solveSketch(start, cs);
    out.iterations += s.iterations;
    const look = (es: Entity[]) => (eid: string) => es.find((e) => e.id === eid)!;
    const before = f.signs(look(start)).map(Math.sign);
    const wanted = f.signs(look(f.build(q)!)).map(Math.sign);
    const after = f.signs(look(start.map((e) => s.updates.find((u) => u.id === e.id) ?? e))).map(Math.sign);
    if (String(before) !== String(wanted)) continue; // the family itself changes branch here
    const why = !s.converged ? "failed" : String(after) !== String(before) ? "flipped" : null;
    if (why) out.bad.push({ p, q, why });
    if (why === "failed") out.failed++;
    if (why === "flipped") out.flipped++;
  }
  return out;
}

const PROBE = Number(process.env.SKETCH_FLIP_TRIALS ?? 0);
const TRIALS = PROBE || 40;

describe("edits with a known answer on the same branch", () => {
  // Swinging a crank past the point where the links would have to be longer cuts the path to a layout that exists.
  const UNREACHABLE = new Set(["fourBar", "slider"]);
  const report: string[] = [];
  for (const [name, f] of Object.entries(FAMILIES)) {
    it(`${name}: reached, and not mirrored`, () => {
      const one = runFamily(f, TRIALS, 1, true);
      const all = runFamily(f, TRIALS, 1, false);
      const show = (label: string, o: typeof one) => report.push(`${name} ${label}: ${o.trials} trials, ${o.failed} failed, ${o.flipped} flipped, ${(o.iterations / Math.max(1, o.trials)).toFixed(1)} iterations`);
      show("one value", one);
      show("all values", all);
      if (PROBE) return;
      expect(one.trials).toBe(TRIALS);
      expect(one.bad).toEqual([]);
      expect(all.bad.length).toBeLessThanOrEqual(UNREACHABLE.has(name) ? 2 : 0);
    }, 120_000);
  }
  it.runIf(PROBE > 0)("prints the counts", () => console.log(report.join("\n")));
});

const applied = (entities: Entity[], updates: Entity[]) => entities.map((e) => updates.find((u) => u.id === e.id) ?? e);
const slotAt = (p: Params) => ({ entities: FAMILIES.slot.build(p)!, constraints: FAMILIES.slot.constraints(p) });

describe("tangency at a shared point", () => {
  it("counts as a real equation: a slot is not reported loose or redundant", () => {
    const { entities, constraints } = slotAt({ r: 10, l: 50 });
    const r = solveSketch(entities, constraints);
    // 18 unknowns, 15 equations: two to place the slot, one because nothing says its ends are equal.
    expect(r).toMatchObject({ dof: 3, redundant: [], conflicts: [] });
  });

  it("converges in a few steps instead of using up the iterations", () => {
    const { entities } = slotAt({ r: 10, l: 50 });
    const r = solveSketch(entities, FAMILIES.slot.constraints({ r: 11, l: 50 }));
    expect(r.converged).toBe(true);
    expect(r.iterations).toBeLessThan(12);
  });

  it("holds for a line ending on a full circle, and for two arcs", () => {
    const es = [circle("c", P(0, 0), 10), line("l", P(1, 9), P(30, 14)), arc("e", P(0, 0), 10, 0, 1.5), arc("f", P(4, 25), 14, -1.7, 0)];
    const cs = [fix("c"), on("l.a", "c"), tan("l", "c"), fix("e"), co("e.b", "f.a"), tan("e", "f")];
    const r = solveSketch(es, cs);
    expect(r).toMatchObject({ converged: true, redundant: [] });
    const now = applied(es, r.updates);
    const l = L(now[1]);
    expect(Math.hypot(l.a.x, l.a.y)).toBeCloseTo(10, 8);
    expect(dot(l, l.a.x, l.a.y)).toBeCloseTo(0, 7);
    const f = A(now[3]);
    expect(Math.hypot(f.center.x, f.center.y)).toBeCloseTo(10 + f.radius, 7);
  });
});

describe("walking to a hard edit", () => {
  const p = { l: 60, t: 5 * deg };
  const swing = { l: 60, t: 178 * deg };

  it("undoes and redoes exactly", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const [g, l] = FAMILIES.angle.build(p)!;
    const cs = FAMILIES.angle.constraints(p);
    bus.execute({ type: "batch", commands: [{ type: "add-entity", entity: g }, { type: "add-entity", entity: l }, ...cs.map((constraint) => ({ type: "add-constraint" as const, constraint }))] });
    const before = JSON.stringify(doc.all());
    bus.execute({ type: "add-constraint", constraint: { ...cs[3], value: swing.t } as Constraint });
    expect(bus.lastSolve).toMatchObject({ converged: true, conflicts: [], dof: 0 });
    const after = JSON.stringify(doc.all());
    bus.undo();
    expect(JSON.stringify(doc.all())).toBe(before);
    bus.redo();
    expect(JSON.stringify(doc.all())).toBe(after);
  });

  it("also works where a constraint is repeated", () => {
    const cs = FAMILIES.angle.constraints(swing);
    expect(solveSketch(FAMILIES.angle.build(p)!, [...cs, { ...cs[2], id: "again" }]).converged).toBe(true);
  });

  it("costs a contradictory sketch nothing extra", () => {
    // Two lengths for one line: no path leads anywhere, and the flat error says so.
    const es = [line("a", P(0, 0), P(50, 0))];
    const cs = [len("a", 50), len("a", 70)];
    const full = solveSketch(es, cs);
    expect(full.conflicts).toHaveLength(2);
    expect(full.iterations).toBe(solveSketch(es, cs, { maxIterations: 64 }).iterations); // an explicit budget never walks
  });

  it("leaves the usual best fit when the value is impossible", () => {
    const es = FAMILIES.triangle.build({ l: 50, m: 50 })!;
    const cs = FAMILIES.triangle.constraints({ l: 10, m: 20 }); // on a 60 mm base
    const r = solveSketch(es, cs);
    expect(r.conflicts.length).toBeGreaterThan(0);
    expect(r.updates).toEqual(solveSketch(es, cs, { maxIterations: 64 }).updates);
  });
});

describe("giving up", () => {
  const { entities } = slotAt({ r: 10, l: 50 });
  const edited = FAMILIES.slot.constraints({ r: 14, l: 90 });

  it("a cancelled solve moves nothing, however far it got", () => {
    const needed = solveSketch(entities, edited).iterations;
    for (const after of [0, 1, 3, needed - 1]) {
      let looks = 0;
      const r = solveSketch(entities, edited, { signal: { get aborted() { return looks++ >= after; } } });
      expect(r).toMatchObject({ aborted: "cancelled", updates: [], converged: false });
      expect(looks).toBe(after + 1);
    }
    expect(solveSketch(entities, edited, { signal: new AbortController().signal }).aborted).toBeUndefined();
    expect(solveDeadline(0).aborted).toBe(true);
    expect(solveDeadline(60_000).aborted).toBe(false);
  });

  it("the size limit looks only at the sketch being dragged", () => {
    const drag = { ref: ref("t.a"), to: P(55, 12) };
    const settled = FAMILIES.slot.constraints({ r: 10, l: 50 });
    const other = Array.from({ length: 20 }, (_, i) => line(`z${i}`, P(i, 200), P(i, 210)));
    const others = other.slice(1).map((e, i) => co(`z${i}.b`, `${e.id}.b`));
    expect(solveSketch(entities, settled, { drag, maxParameters: 17 })).toMatchObject({ aborted: "too-large", updates: [] });
    expect(solveSketch([...entities, ...other], [...settled, ...others], { drag, maxParameters: 18 }).aborted).toBeUndefined();
    expect(solveSketch(entities, settled, { maxParameters: 17 }).aborted).toBeUndefined(); // not a drag
  });

  it("skipping the diagnosis changes nothing about where things go", () => {
    const drag = { ref: ref("t.a"), to: P(55, 12) };
    const settled = FAMILIES.slot.constraints({ r: 10, l: 50 });
    expect(solveSketch(entities, settled, { drag, diagnose: false }).updates).toEqual(solveSketch(entities, settled, { drag }).updates);
  });
});
