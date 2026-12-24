/**
 * T-08 quick edit: retyping the length/radius of what was just drawn must
 * keep the anchor end and direction, ignore unusable input instead of
 * collapsing the entity, and (in sketch mode) leave one driving dimension
 * that the solver is already satisfied by — all as a single undo step.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { ArcEntity, CircleEntity, DimensionEntity, LineEntity, PolylineEntity } from "./entities";
import "./kinds/builtin";
import { applyQuickEdit, quickEditCommands, quickEditPoint, quickEditTarget } from "./quickEdit";

const line = (over: Partial<LineEntity> = {}): LineEntity => ({ id: "l1", type: "line", a: { x: 10, y: 10 }, b: { x: 10, y: 40 }, ...over });
const circle: CircleEntity = { id: "c1", type: "circle", center: { x: 5, y: 5 }, radius: 3 };
const arc: ArcEntity = { id: "a1", type: "arc", center: { x: 0, y: 0 }, radius: 4, startAngle: 0, endAngle: Math.PI / 2, ccw: true };

describe("quickEditTarget", () => {
  it("names length for a line and radius for a circle or arc", () => {
    expect(quickEditTarget(line())).toEqual({ kind: "length", value: 30 });
    expect(quickEditTarget(circle)).toEqual({ kind: "radius", value: 3 });
    expect(quickEditTarget(arc)).toEqual({ kind: "radius", value: 4 });
  });
  it("has nothing to edit on a zero-length line, an infinite line, a point", () => {
    expect(quickEditTarget(line({ b: { x: 10, y: 10 } }))).toBeNull();
    expect(quickEditTarget(line({ infinite: true }))).toBeNull();
    expect(quickEditTarget({ id: "p", type: "point", p: { x: 0, y: 0 } })).toBeNull();
  });
});

describe("applyQuickEdit", () => {
  it("moves the far end of a line along its direction, keeping the first end", () => {
    const e = applyQuickEdit(line(), 50) as LineEntity;
    expect(e.a).toEqual({ x: 10, y: 10 });
    expect(e.b.x).toBeCloseTo(10, 9);
    expect(e.b.y).toBeCloseTo(60, 9);
  });
  it("keeps a diagonal line's angle", () => {
    const e = applyQuickEdit(line({ a: { x: 0, y: 0 }, b: { x: 3, y: 4 } }), 10) as LineEntity;
    expect(e.b.x).toBeCloseTo(6, 9);
    expect(e.b.y).toBeCloseTo(8, 9);
  });
  it("changes only the radius of a circle and the radius (not the sweep) of an arc", () => {
    expect(applyQuickEdit(circle, 7)).toEqual({ ...circle, radius: 7 });
    expect(applyQuickEdit(arc, 9)).toEqual({ ...arc, radius: 9 });
  });
  it("refuses zero, negative, NaN and infinite values", () => {
    for (const v of [0, -5, NaN, Infinity, 1e-12]) {
      expect(applyQuickEdit(line(), v)).toBeNull();
      expect(applyQuickEdit(circle, v)).toBeNull();
    }
  });
});

describe("quickEditCommands", () => {
  it("is empty for an unusable value", () => {
    expect(quickEditCommands(line(), 0)).toEqual([]);
  });

  it("drafting: one update-entity, undone in one step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: line() });
    const cmds = quickEditCommands(line(), 50);
    expect(cmds).toHaveLength(1);
    bus.execute({ type: "batch", commands: cmds });
    expect((doc.get("l1") as LineEntity).b.y).toBeCloseTo(60, 9);
    bus.undo();
    expect((doc.get("l1") as LineEntity).b.y).toBeCloseTo(40, 9);
  });

  it("sketch mode: the driving dimension holds the typed value and the solver leaves the geometry alone", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: line() });
    bus.execute({ type: "batch", commands: quickEditCommands(line(), 50, { driving: true }) });
    const dims = [...doc.all()].filter((e): e is DimensionEntity => e.type === "dimension");
    expect(dims).toHaveLength(1);
    expect(dims[0].driving).toBe(true);
    expect(dims[0].value).toBe(50);
    expect(doc.solverConstraints()).toHaveLength(1);
    const l = doc.get("l1") as LineEntity;
    expect(l.a).toEqual({ x: 10, y: 10 });
    expect(l.b.y).toBeCloseTo(60, 6);
    bus.undo();
    expect([...doc.all()].some((e) => e.type === "dimension")).toBe(false);
    expect((doc.get("l1") as LineEntity).b.y).toBeCloseTo(40, 9);
  });

  it("sketch mode on a circle and a sloped line", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: circle });
    bus.execute({ type: "add-entity", entity: line({ id: "l2", a: { x: 0, y: 0 }, b: { x: 3, y: 4 } }) });
    bus.execute({ type: "batch", commands: quickEditCommands(circle, 8, { driving: true }) });
    bus.execute({ type: "batch", commands: quickEditCommands(doc.get("l2")!, 10, { driving: true }) });
    expect((doc.get("c1") as CircleEntity).radius).toBeCloseTo(8, 6);
    const l2 = doc.get("l2") as LineEntity;
    expect(Math.hypot(l2.b.x - l2.a.x, l2.b.y - l2.a.y)).toBeCloseTo(10, 5);
    expect(doc.solverConstraints()).toHaveLength(2);
  });
});

describe("rectangles and polylines", () => {
  const rect: PolylineEntity = { id: "r", type: "polyline", closed: true, points: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 30 }, { x: 10, y: 30 }] };
  const open: PolylineEntity = { id: "pl", type: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 13, y: 4 }] };
  const turned = (e: PolylineEntity, a: number): PolylineEntity => ({ ...e, points: e.points.map((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) })) });

  it("offers width and height for a rectangle, whichever side was drawn first", () => {
    expect(quickEditTarget(rect)).toEqual({ kind: "size", value: 30, height: 20 });
    expect(quickEditTarget({ ...rect, points: [...rect.points.slice(1), rect.points[0]] })).toEqual({ kind: "size", value: 30, height: 20 });
    expect(quickEditPoint(rect)).toEqual({ x: 40, y: 20 });
  });
  it("offers the last segment of an open polyline, but not an arc leg, a trapezoid or a closed polygon", () => {
    expect(quickEditTarget(open)).toEqual({ kind: "length", value: 5 });
    expect(quickEditTarget({ ...open, bulges: [0, 0.5] })).toBeNull();
    expect(quickEditTarget({ ...open, closed: true })).toBeNull();
    expect(quickEditTarget({ ...rect, points: [...rect.points.slice(0, 3), { x: 15, y: 30 }] })).toBeNull();
  });
  it("keeps the first corner, a named corner or the centre", () => {
    const at = (keep?: { x: number; y: number }) => (applyQuickEdit(rect, { width: 100, height: 50 }, keep) as PolylineEntity).points;
    expect(at()[0]).toEqual({ x: 10, y: 10 });
    expect(at()[2]).toEqual({ x: 110, y: 60 });
    expect(at({ x: 40, y: 30 })[2]).toEqual({ x: 40, y: 30 });
    expect(at({ x: 40, y: 30 })[0]).toEqual({ x: -60, y: -20 });
    expect(at({ x: 25, y: 20 })[0]).toEqual({ x: -25, y: -5 });
  });
  it("leaves the side that was not typed, and the angle of a turned rectangle", () => {
    const e = applyQuickEdit(turned(rect, 0.4), { height: 7 }) as PolylineEntity;
    const t = quickEditTarget(e)!;
    expect(t.value).toBeCloseTo(30, 9);
    expect(t.height).toBeCloseTo(7, 9);
    expect(Math.atan2(e.points[1].y - e.points[0].y, e.points[1].x - e.points[0].x)).toBeCloseTo(0.4, 9);
  });
  it("moves only the last vertex of a polyline", () => {
    const e = applyQuickEdit(open, 10) as PolylineEntity;
    expect(e.points.slice(0, 2)).toEqual(open.points.slice(0, 2));
    expect(e.points[2].x).toBeCloseTo(16, 9);
    expect(e.points[2].y).toBeCloseTo(8, 9);
  });
  it("refuses unusable sides", () => {
    for (const v of [0, -1, NaN, { width: 0 }, { width: 5, height: -1 }, {}]) expect(applyQuickEdit(rect, v)).toBeNull();
    expect(applyQuickEdit(open, { width: 5 })).toBeNull();
  });
  it("sketch mode: driving dimensions hold both sides, outside the rectangle, and one undo removes them", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: rect });
    bus.execute({ type: "batch", commands: quickEditCommands(rect, { width: 100, height: 50 }, { driving: true }) });
    const dims = doc.all().filter((e): e is DimensionEntity => e.type === "dimension");
    expect(dims.map((d) => d.value)).toEqual([100, 50]);
    expect(doc.solverConstraints()).toHaveLength(2);
    expect(dims[0].defPoints[2].y).toBeLessThan(10);
    expect(dims[1].defPoints[2].x).toBeGreaterThan(110);
    const t = quickEditTarget(doc.get("r")!)!;
    expect(t.value).toBeCloseTo(100, 6);
    expect(t.height).toBeCloseTo(50, 6);
    bus.undo();
    expect(doc.all()).toHaveLength(1);
    expect((doc.get("r") as PolylineEntity).points).toEqual(rect.points);
  });
  it("sketch mode: a polyline's last segment gets one driving dimension", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: open });
    bus.execute({ type: "batch", commands: quickEditCommands(open, 10, { driving: true }) });
    expect(doc.solverConstraints()).toHaveLength(1);
    expect((doc.get("pl") as PolylineEntity).points[2].x).toBeCloseTo(16, 6);
  });
});
