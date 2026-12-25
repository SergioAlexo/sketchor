/**
 * T-27 vertex grip menu: add/remove vertex and straight/arc conversion on a
 * polyline must keep the per-segment bulges aligned with the points (a slip
 * silently bends the wrong segment), never leave a degenerate polyline, and
 * keep the drawn curve the same when an arc segment is split.
 */
import { describe, expect, it } from "vitest";
import type { ArcEntity, LineEntity, PolylineEntity } from "./entities";
import { applyGripMenuAction, DEFAULT_ARC_BULGE, endGripActions, endGripTo, endGripValue, endGripWithValue, gripMenuActions, polylineAddVertex, polylineRemoveVertex, polylineSetSegmentBulge } from "./gripMenu";
import { arcPointAt, arcSweep, bulgeToArc, dist } from "./geometry";

const open = (over: Partial<PolylineEntity> = {}): PolylineEntity => ({
  id: "p",
  type: "polyline",
  points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
  closed: false,
  ...over,
});

describe("polylineAddVertex", () => {
  it("inserts at the chord midpoint of a straight segment and keeps later bulges on their segments", () => {
    const e = polylineAddVertex(open({ bulges: [0, 0, 0.5] }), 1)!;
    expect(e.points).toHaveLength(5);
    expect(e.points[2]).toEqual({ x: 10, y: 5 });
    // the old third segment (now the fourth) keeps its 0.5 bulge
    expect(e.bulges).toEqual([0, 0, 0, 0.5]);
  });

  it("splits an arc segment into two equal arcs through the original arc midpoint", () => {
    const e0 = open({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], bulges: [1] }); // semicircle, radius 5, centre (5,0)
    const e = polylineAddVertex(e0, 0)!;
    expect(e.points[1].x).toBeCloseTo(5, 9);
    expect(Math.abs(e.points[1].y)).toBeCloseTo(5, 9);
    expect(e.bulges![0]).toBeCloseTo(Math.tan(Math.PI / 4 / 2), 9); // each half is a quarter turn: tan(90deg/4)
    const half = bulgeToArc(e.points[0], e.points[1], e.bulges![0])!;
    expect(half.radius).toBeCloseTo(5, 9);
    expect(half.center.x).toBeCloseTo(5, 9);
  });

  it("closing segment of a closed polyline can be split too", () => {
    const e = polylineAddVertex(open({ closed: true }), 3)!;
    expect(e.points).toHaveLength(5);
    expect(e.points[4]).toEqual({ x: 0, y: 5 });
  });

  it("is null for the last vertex of an open polyline, a bad index, or a zero-length segment", () => {
    expect(polylineAddVertex(open(), 3)).toBeNull();
    expect(polylineAddVertex(open(), -1)).toBeNull();
    expect(polylineAddVertex(open(), 1.5)).toBeNull();
    expect(polylineAddVertex(open({ points: [{ x: 1, y: 1 }, { x: 1, y: 1 }] }), 0)).toBeNull();
  });
});

describe("polylineRemoveVertex", () => {
  it("joins the neighbours with a straight segment and drops the right bulge", () => {
    const e = polylineRemoveVertex(open({ bulges: [0.3, 0.4, 0.5] }), 1)!;
    expect(e.points).toHaveLength(3);
    expect(e.points[1]).toEqual({ x: 10, y: 10 });
    expect(e.bulges).toEqual([0, 0.5]);
  });

  it("removing an end vertex just drops its segment", () => {
    expect(polylineRemoveVertex(open({ bulges: [0.3, 0.4, 0.5] }), 0)!.bulges).toEqual([0.4, 0.5]);
    expect(polylineRemoveVertex(open({ bulges: [0.3, 0.4, 0.5] }), 3)!.bulges).toEqual([0.3, 0.4]);
  });

  it("closed polylines wrap, and keep at least three vertices", () => {
    const sq = open({ closed: true, bulges: [0.1, 0.2, 0.3, 0.4] });
    const e = polylineRemoveVertex(sq, 0)!;
    expect(e.points).toHaveLength(3);
    expect(e.bulges).toEqual([0.2, 0.3, 0]);
    expect(polylineRemoveVertex(open({ closed: true, points: sq.points.slice(0, 3) }), 0)).toBeNull();
  });

  it("an open polyline keeps at least two vertices; the bulges array disappears when nothing is curved", () => {
    expect(polylineRemoveVertex(open({ points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] }), 0)).toBeNull();
    expect(polylineRemoveVertex(open({ bulges: [0, 0.5, 0] }), 1)!.bulges).toBeUndefined();
  });
});

describe("polylineSetSegmentBulge", () => {
  it("turns a segment into a quarter-circle arc and back", () => {
    const arc = polylineSetSegmentBulge(open(), 0, DEFAULT_ARC_BULGE)!;
    expect(arc.bulges).toEqual([DEFAULT_ARC_BULGE, 0, 0]);
    expect(polylineSetSegmentBulge(arc, 0, 0)!.bulges).toBeUndefined();
  });
  it("rejects a missing or zero-length segment and a non-finite bulge", () => {
    expect(polylineSetSegmentBulge(open(), 3, 0.5)).toBeNull();
    expect(polylineSetSegmentBulge(open(), 0, NaN)).toBeNull();
    expect(polylineSetSegmentBulge(open({ points: [{ x: 0, y: 0 }, { x: 0, y: 0 }] }), 0, 0.5)).toBeNull();
  });
});

describe("gripMenuActions", () => {
  it("offers add / remove / arc in the middle, nothing to add or convert at an open end", () => {
    expect(gripMenuActions(open(), 1)).toEqual(["add", "remove", "arc"]);
    expect(gripMenuActions(open(), 3)).toEqual(["remove"]);
  });
  it("offers convert-to-line on a curved segment and no remove when too few vertices", () => {
    expect(gripMenuActions(open({ bulges: [0.5, 0, 0] }), 0)).toEqual(["add", "remove", "line"]);
    expect(gripMenuActions(open({ points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }), 0)).toEqual(["add", "arc"]);
  });
  it("is empty for a bad index and applyGripMenuAction mirrors the offered set", () => {
    expect(gripMenuActions(open(), 9)).toEqual([]);
    expect(applyGripMenuAction(open(), 3, "add")).toBeNull();
    expect(applyGripMenuAction(open(), 1, "arc")!.bulges![1]).toBeCloseTo(DEFAULT_ARC_BULGE, 12);
  });
});

describe("end grips of lines and arcs", () => {
  const line: LineEntity = { id: "l", type: "line", layer: "A", a: { x: 1, y: 1 }, b: { x: 4, y: 5 } };
  const arc = (ccw: boolean): ArcEntity => ({ id: "a", type: "arc", layer: "A", center: { x: 2, y: 3 }, radius: 10, startAngle: 0.3, endAngle: ccw ? 1.5 : -1, ccw });
  const start = (e: ArcEntity) => arcPointAt(e.center, e.radius, e.startAngle);
  const end = (e: ArcEntity) => arcPointAt(e.center, e.radius, e.endAngle);

  it("offers stretch and lengthen on a line, radius too on an arc, nothing on construction lines", () => {
    expect(endGripActions(line)).toEqual(["stretch", "lengthen"]);
    expect(endGripActions({ ...line, infinite: true })).toEqual([]);
    expect(endGripActions(arc(true))).toEqual(["stretch", "lengthen", "radius"]);
    expect(endGripActions(open())).toEqual([]);
  });

  it.each([0, 1])("a line keeps its direction and its other end when end %i is lengthened", (i) => {
    const l = endGripWithValue(line, i, "lengthen", { kind: "total", value: 20 }) as LineEntity;
    expect(l.layer).toBe("A");
    expect(i === 0 ? l.b : l.a).toEqual(i === 0 ? line.b : line.a);
    expect(dist(l.a, l.b)).toBeCloseTo(20, 9);
    expect((l.b.x - l.a.x) / 20).toBeCloseTo(0.6, 9);
    // The pointer only counts along the line.
    const p = endGripTo(line, 1, "lengthen", { x: 7 - 8, y: 9 + 6 }) as LineEntity;
    expect(p.b.x).toBeCloseTo(7, 9);
    expect(p.b.y).toBeCloseTo(9, 9);
  });

  it("reads a change and a percentage from the present length, and refuses to turn a line inside out", () => {
    expect(endGripValue(endGripWithValue(line, 1, "lengthen", { kind: "delta", value: -2 })!, "lengthen")).toBeCloseTo(3, 9);
    expect(endGripValue(endGripWithValue(line, 1, "lengthen", { kind: "percent", value: 150 })!, "lengthen")).toBeCloseTo(7.5, 9);
    expect(endGripWithValue(line, 1, "lengthen", { kind: "delta", value: -5 })).toBeNull();
    expect(endGripTo(line, 1, "lengthen", { x: -10, y: -10 })).toBeNull();
    expect(endGripWithValue(line, 1, "radius", { kind: "total", value: 5 })).toBeNull();
  });

  it.each([[true, 0], [true, 1], [false, 0], [false, 1]] as const)("arc ccw=%s end %i: lengthen stays on the circle with the other end fixed", (ccw, i) => {
    const e = arc(ccw);
    const l = endGripWithValue(e, i, "lengthen", { kind: "total", value: 30 }) as ArcEntity;
    expect([l.center, l.radius, l.ccw]).toEqual([e.center, e.radius, ccw]);
    expect(endGripValue(l, "lengthen")).toBeCloseTo(30, 9);
    expect(dist(i === 0 ? end(l) : start(l), i === 0 ? end(e) : start(e))).toBeLessThan(1e-9);
    expect(endGripWithValue(e, i, "lengthen", { kind: "total", value: 63 })).toBeNull(); // a full turn is 62.8
  });

  it.each([[true, 0], [true, 1], [false, 0], [false, 1]] as const)("arc ccw=%s end %i: stretch goes to the point, keeping the other end and the included angle", (ccw, i) => {
    const e = arc(ccw);
    const to = { x: 40, y: -7 };
    const s = endGripTo(e, i, "stretch", to) as ArcEntity;
    expect(s.ccw).toBe(ccw);
    expect(dist(i === 0 ? start(s) : end(s), to)).toBeLessThan(1e-9);
    expect(dist(i === 0 ? end(s) : start(s), i === 0 ? end(e) : start(e))).toBeLessThan(1e-9);
    expect(arcSweep(s.startAngle, s.endAngle, ccw)).toBeCloseTo(arcSweep(e.startAngle, e.endAngle, ccw), 9);
    // Onto the other end there is no arc left.
    expect(endGripTo(e, i, "stretch", i === 0 ? end(e) : start(e))).toBeNull();
  });

  it("radius keeps the centre and the angles", () => {
    const e = arc(true);
    expect(endGripWithValue(e, 0, "radius", { kind: "total", value: 4 })).toEqual({ ...e, radius: 4 });
    expect((endGripTo(e, 1, "radius", { x: 2, y: 9 }) as ArcEntity).radius).toBeCloseTo(6, 9);
    expect(endGripTo(e, 1, "radius", e.center)).toBeNull();
  });
});
