/**
 * MF-01: a relief that bulges the wrong way or misses the corner leaves the
 * part not seating in the pocket, found only after the sheet is cut.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { reliefCommands, relieveCorners } from "./cornerRelief";
import { SketchDocument } from "./document";
import type { Entity, PolylineEntity } from "./entities";
import { bulgeToArc, dist, type Point } from "./geometry";

const pocket = (points: Point[], closed = true): PolylineEntity => ({ id: "p", type: "polyline", points, closed });
const square = [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 30 }, { x: 0, y: 30 }];

/** The arcs of a result, each with the circle it is on. */
const arcs = (e: PolylineEntity) =>
  e.points.flatMap((a, i) => {
    const arc = bulgeToArc(a, e.points[(i + 1) % e.points.length], e.bulges?.[i] ?? 0);
    return arc ? [{ ...arc, from: a, to: e.points[(i + 1) % e.points.length] }] : [];
  });

describe("relieveCorners", () => {
  it.each([["counter-clockwise", square], ["clockwise", [...square].reverse()]])("dogbones every corner of a %s pocket, through the corner and outward", (_name, points) => {
    const r = relieveCorners(pocket(points), 3);
    expect(r).toMatchObject({ relieved: 4, skipped: 0 });
    const found = arcs(r.entity);
    expect(found).toHaveLength(4);
    for (const arc of found) {
      expect(arc.radius).toBeCloseTo(3, 9);
      const corner = square.reduce((best, c) => (dist(c, arc.center) < dist(best, arc.center) ? c : best));
      expect(dist(arc.center, corner)).toBeCloseTo(3, 9);
      // The cutter centre is inside the pocket, and the arc reaches beyond it past the corner.
      expect(arc.center.x).toBeGreaterThan(0);
      expect(arc.center.x).toBeLessThan(50);
      const sweep = (arc.ccw ? arc.endAngle - arc.startAngle : arc.startAngle - arc.endAngle) + 4 * Math.PI;
      const half = ((arc.ccw ? 1 : -1) * (sweep % (2 * Math.PI))) / 2;
      const apex = { x: arc.center.x + 3 * Math.cos(arc.startAngle + half), y: arc.center.y + 3 * Math.sin(arc.startAngle + half) };
      expect(dist(apex, corner)).toBeCloseTo(0, 9);
    }
    // A half circle per right-angle corner.
    for (const b of r.entity.bulges!.filter((x) => x)) expect(Math.abs(b)).toBeCloseTo(1, 9);
  });

  it("t-bones along the longer edge", () => {
    const r = relieveCorners(pocket(square), 3, "t-bone");
    expect(r.relieved).toBe(4);
    for (const arc of arcs(r.entity)) {
      expect(arc.radius).toBeCloseTo(3, 9);
      expect(arc.from.y).toBeCloseTo(arc.to.y, 9); // both ends on a 50 mm edge
    }
  });

  it("leaves outside corners alone", () => {
    // An L-shaped pocket has five inside corners and one that the cutter clears.
    const l = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 40 }, { x: 0, y: 40 }];
    const r = relieveCorners(pocket(l), 2);
    expect(r.relieved).toBe(5);
    expect(r.entity.points).toContainEqual({ x: 20, y: 20 });
  });

  it("dogbones the corners beside an arc, the arc staying on its own circle", () => {
    // A pocket whose right side is an arc curving in.
    const d = { ...pocket([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }]), bulges: [0, -0.5, 0, 0] };
    const leg = bulgeToArc(d.points[1], d.points[2], -0.5)!;
    const r = relieveCorners(d, 2);
    expect(r).toMatchObject({ relieved: 4, skipped: 0 });
    const found = arcs(r.entity);
    const relief = found.filter((a) => Math.abs(a.radius - 2) < 1e-6);
    expect(relief).toHaveLength(4);
    // Every corner is still reached: each sits on one relief circle.
    for (const corner of d.points) expect(relief.filter((a) => Math.abs(dist(a.center, corner) - 2) < 1e-6)).toHaveLength(1);
    const kept = found.find((a) => Math.abs(a.radius - 2) > 1e-6)!;
    expect(kept.radius).toBeCloseTo(leg.radius, 6);
    expect(dist(kept.center, leg.center)).toBeCloseTo(0, 6);
  });

  it.each([1, -1])("finds the inside of an outline that is mostly arc (bulge %s)", (b) => {
    // A half disc above or below a straight edge with a vertex in its middle: the vertices enclose no area.
    const d = { ...pocket([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }]), bulges: [0, 0, b] };
    // Walking the edge to the right, the disc is on the left for +1 (above) and on the right for -1 (below).
    const r = relieveCorners(d, 1);
    expect(r.relieved).toBe(2);
    for (const q of r.entity.points) expect(q.y * b).toBeGreaterThanOrEqual(-1e-9);
  });

  it("skips corners whose edges are too short, and ignores open or tangent outlines", () => {
    expect(relieveCorners(pocket(square), 40)).toMatchObject({ relieved: 0, skipped: 4 });
    expect(relieveCorners(pocket(square, false), 3).relieved).toBe(0);
    // A slot: its arcs run on smoothly from its sides, so there is no corner to relieve.
    const slot = { ...pocket([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 10 }, { x: 0, y: 10 }]), bulges: [0, 1, 0, 1] };
    expect(relieveCorners(slot, 2).relieved).toBe(0);
    expect(relieveCorners(pocket(square), 0).relieved).toBe(0);
  });
});

describe("reliefCommands", () => {
  /** The square as four lines, out of order and with one drawn backwards, as people draw them. */
  const sides = (): Entity[] => {
    const side = (i: number, flip = false): Entity => {
      const [a, b] = [square[i], square[(i + 1) % 4]];
      return { id: `l${i}`, type: "line", layer: "cut", a: flip ? b : a, b: flip ? a : b };
    };
    return [side(2), side(0, true), side(3), side(1)];
  };

  it("joins a rectangle drawn as four lines and relieves it, in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    for (const entity of sides()) bus.execute({ type: "add-entity", entity });
    const plan = reliefCommands(doc.all(), 3);
    expect(plan).toMatchObject({ loops: 1, relieved: 4, skipped: 0 });
    bus.execute({ type: "batch", commands: plan.commands });
    expect(doc.all()).toHaveLength(1);
    const out = doc.get(plan.outlines[0]) as PolylineEntity;
    expect(out).toMatchObject({ type: "polyline", closed: true, layer: "cut" });
    expect(arcs(out).map((a) => a.radius)).toEqual([3, 3, 3, 3].map((r) => expect.closeTo(r, 9)));
    bus.undo();
    expect(doc.all().map((e) => e.id).sort()).toEqual(["l0", "l1", "l2", "l3"]);
  });

  it("leaves open chains and loops it cannot relieve alone", () => {
    expect(reliefCommands(sides().slice(1), 3)).toMatchObject({ commands: [], loops: 0 });
    expect(reliefCommands(sides(), 40)).toMatchObject({ commands: [], loops: 1, relieved: 0, skipped: 4 });
  });

  it("updates a closed polyline in place beside a joined one", () => {
    const plan = reliefCommands([...sides(), pocket(square)], 3, "t-bone");
    expect(plan).toMatchObject({ loops: 2, relieved: 8 });
    expect(plan.commands.map((c) => c.type)).toEqual(["update-entity", "delete-entities", "add-entity"]);
  });
});
