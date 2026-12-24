/**
 * Chamfer between curves (T-17): lines, arcs, circles, ellipses, splines. A chamfer's two
 * distances are measured along each curve from where they meet; get the
 * side wrong and the corner the user wanted is the piece that is deleted,
 * and a circle must never be trimmed. Properties: the cut points sit the
 * requested arc/line distance from the meeting point, on their curves; the
 * chamfer line joins them; too-large distances and non-meeting curves
 * refuse instead of producing a wrong shape.
 */
import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import type { ArcEntity, CircleEntity, EllipseEntity, Entity, LineEntity, SplineEntity } from "./entities";
import { chamferCurves } from "./filletCurves";
import { arcPointAt, dist } from "./geometry";
import { circleNurbs, clampedUniformKnots } from "./nurbs";
import { closestParam, curveLength, exactPathOf, paramAtDistance, pointAt, subCurve } from "./intersect";

// Quarter arc r=10 about the origin, and a horizontal line y=5 that crosses it at (sqrt(75), 5).
const arc: ArcEntity = { id: "a", type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, ccw: true };
const hline: LineEntity = { id: "l", type: "line", a: { x: 0, y: 5 }, b: { x: 20, y: 5 } };
const X = { x: Math.sqrt(75), y: 5 };

describe("chamferCurves", () => {
  it("line + arc: cuts both at the distances from the corner and joins the cut points", () => {
    // Click the arc below the corner (toward angle 0) and the line left of it.
    const r = chamferCurves(arc, hline, 2, 3, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })!;
    expect(r).not.toBeNull();
    const a = r.first as ArcEntity;
    // Kept arc runs from angle 0 up to the cut, 2 mm of arc short of the corner.
    const cornerAngle = Math.atan2(5, Math.sqrt(75));
    expect(a.startAngle).toBeCloseTo(0, 9);
    expect(a.endAngle).toBeCloseTo(cornerAngle - 2 / 10, 9);
    const l = r.second as LineEntity;
    const ends = [l.a, l.b].sort((p, q) => p.x - q.x);
    expect(ends[0].x).toBeCloseTo(0, 9);
    expect(ends[1].x).toBeCloseTo(X.x - 3, 9);
    const p1 = arcPointAt(arc.center, 10, a.endAngle);
    const c = r.line!;
    const cEnds = [c.a, c.b];
    expect(cEnds.some((p) => dist(p, p1) < 1e-9)).toBe(true);
    expect(cEnds.some((p) => dist(p, { x: X.x - 3, y: 5 }) < 1e-9)).toBe(true);
  });

  it("the click side decides which piece survives", () => {
    const r = chamferCurves(arc, hline, 2, 3, { x: 9.9, y: 1.4 }, { x: 18, y: 5 })!;
    const l = r.second as LineEntity;
    const ends = [l.a, l.b].sort((p, q) => p.x - q.x);
    expect(ends[0].x).toBeCloseTo(X.x + 3, 9);
    expect(ends[1].x).toBeCloseTo(20, 9);
  });

  it("arc + arc", () => {
    const a2: ArcEntity = { id: "b", type: "arc", center: { x: 10, y: 0 }, radius: 10, startAngle: Math.PI / 3, endAngle: Math.PI, ccw: true };
    const a1: ArcEntity = { ...arc, endAngle: Math.PI / 2 };
    // Circles cross at (5, 8.66); a1 keeps the side toward angle 0, a2 the side toward its end (angle pi).
    const r = chamferCurves(a1, a2, 1, 1, { x: 9, y: 4 }, { x: 1, y: 4 });
    expect(r).not.toBeNull();
    expect(dist(r!.line!.a, r!.line!.b)).toBeGreaterThan(0);
    for (const p of [r!.line!.a, r!.line!.b]) {
      const onOne = Math.abs(dist(p, a1.center) - 10) < 1e-9;
      const onTwo = Math.abs(dist(p, a2.center) - 10) < 1e-9;
      expect(onOne || onTwo).toBe(true);
    }
  });

  it("a circle is not trimmed: only the chamfer line is added", () => {
    const circle: CircleEntity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
    const r = chamferCurves(circle, hline, 1.5, 2, { x: 9, y: 4.5 }, { x: 3, y: 5 })!;
    expect(r.first).toEqual(circle);
    expect(r.line).not.toBeNull();
    // One end of the chamfer is on the circle 1.5 mm of arc from the corner, the other 2 mm along the line.
    const near = [r.line!.a, r.line!.b].find((p) => Math.abs(dist(p, { x: 0, y: 0 }) - 10) < 1e-9);
    expect(near).toBeDefined();
  });

  it("refuses a distance longer than the piece being kept", () => {
    expect(chamferCurves(arc, hline, 50, 1, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })).toBeNull();
    expect(chamferCurves(arc, hline, 1, 50, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })).toBeNull();
  });

  it("refuses curves that never meet, the same entity, bad distances and unsupported curves", () => {
    const far: LineEntity = { id: "f", type: "line", a: { x: 0, y: 50 }, b: { x: 20, y: 50 } };
    expect(chamferCurves(arc, far, 1, 1, { x: 9.9, y: 1.4 }, { x: 3, y: 50 })).toBeNull();
    expect(chamferCurves(arc, arc, 1, 1, { x: 9.9, y: 1.4 }, { x: 9.9, y: 1.4 })).toBeNull();
    expect(chamferCurves(arc, hline, -1, 1, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })).toBeNull();
    expect(chamferCurves(arc, hline, NaN, 1, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })).toBeNull();
    expect(chamferCurves({ id: "t", type: "text", at: { x: 0, y: 0 }, text: "x", height: 1, rotation: 0 }, hline, 1, 1, { x: 0, y: 0 }, { x: 3, y: 5 })).toBeNull();
  });

  it("two zero distances is a corner join (no chamfer line)", () => {
    const r = chamferCurves(arc, hline, 0, 0, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })!;
    expect(r.line).toBeNull();
    const l = r.second as LineEntity;
    expect([l.a.x, l.b.x].some((x) => Math.abs(x - X.x) < 1e-9)).toBe(true);
  });

  it("one zero distance chamfers along the other curve only", () => {
    const r = chamferCurves(arc, hline, 0, 4, { x: 9.9, y: 1.4 }, { x: 3, y: 5 })!;
    expect(dist(r.line!.a, X) < 1e-9 || dist(r.line!.b, X) < 1e-9).toBe(true);
  });
});

describe("chamferCurves on ellipses and splines", () => {
  const curve = (e: Entity) => exactPathOf(e)!.curves[0];
  /** Length along `e` between two points on it (the short way for an open curve). */
  const along = (e: Entity, p: { x: number; y: number }, q: { x: number; y: number }): number => {
    const c = curve(e);
    const [t0, t1] = [closestParam(c, p).t, closestParam(c, q).t].sort((x, y) => x - y);
    return curveLength(subCurve(c, t0, t1));
  };
  const half: EllipseEntity = { id: "e", type: "ellipse", center: { x: 0, y: 0 }, majorAxis: { x: 20, y: 0 }, ratio: 0.3, start: 0, end: Math.PI };
  const wave: SplineEntity = {
    id: "s", type: "spline", degree: 3, closed: false, layer: "CUT", color: "#ff0000",
    controlPoints: [{ x: 0, y: 0 }, { x: 10, y: 30 }, { x: 30, y: -20 }, { x: 50, y: 10 }, { x: 70, y: 0 }],
    knots: clampedUniformKnots(5, 3),
    fitPoints: [{ x: 0, y: 0 }, { x: 70, y: 0 }],
  };
  const vline = (x: number): LineEntity => ({ id: "v", type: "line", a: { x, y: -60 }, b: { x, y: 60 } });

  it("ellipse arc + line: the cut is the asked distance along the ellipse, not an equal share of its parameter", () => {
    // Corner at x = 16, near the tight end where the parameter runs far from constant speed.
    const corner = { x: 16, y: 6 * 0.6 };
    const r = chamferCurves(half, vline(16), 3, 2, { x: 0, y: 6 }, { x: 16, y: 40 })!;
    expect(r).not.toBeNull();
    expect(r.first.type).toBe("ellipse");
    expect(dist(r.line!.b, { x: 16, y: corner.y + 2 })).toBeLessThan(1e-6);
    expect(closestParam(curve(half), r.line!.a).distance).toBeLessThan(1e-9);
    expect(along(half, corner, r.line!.a)).toBeCloseTo(3, 3); // curveLength is itself a 1e-4 chord sum
    // The kept piece starts at the cut and still reaches the far end.
    const kept = curve(r.first);
    expect(Math.min(dist(pointAt(kept, 0), r.line!.a), dist(pointAt(kept, 1), r.line!.a))).toBeLessThan(1e-9);
    expect(closestParam(kept, { x: -20, y: 0 }).distance).toBeLessThan(1e-9);
    expect(closestParam(kept, corner).distance).toBeGreaterThan(1);
  });

  it("spline + line: the click side survives, with its style and without stale fit points", () => {
    for (const [near, end] of [[{ x: 5, y: 9 }, { x: 0, y: 0 }], [{ x: 60, y: 3 }, { x: 70, y: 0 }]] as const) {
      const r = chamferCurves(wave, vline(30), 4, 5, near, { x: 30, y: -40 })!;
      expect(r).not.toBeNull();
      const kept = r.first as SplineEntity;
      expect(kept).toMatchObject({ type: "spline", id: "s", layer: "CUT", color: "#ff0000" });
      expect(kept.fitPoints).toBeUndefined();
      expect(closestParam(curve(kept), end).distance).toBeLessThan(1e-9);
      const corner = { x: 30, y: r.line!.b.y + 5 };
      expect(closestParam(curve(wave), corner).distance).toBeLessThan(1e-6);
      expect(along(wave, corner, r.line!.a)).toBeCloseTo(4, 3);
      expect(r.line!.color).toBe("#ff0000");
    }
  });

  it("spline + ellipse arc", () => {
    const r = chamferCurves(wave, { ...half, center: { x: 20, y: 0 } }, 1, 1, { x: 2, y: 5 }, { x: 20, y: 6 });
    expect(r).not.toBeNull();
    expect(closestParam(curve(wave), r!.line!.a).distance).toBeLessThan(1e-9);
  });

  it("a full ellipse and a closed spline are not trimmed, and distance carries on past their seam", () => {
    const full: EllipseEntity = { ...half, end: Math.PI * 2 };
    const h: LineEntity = { id: "h", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 } };
    // The line leaves through the seam (parameter 0) itself; the click asks for the lower side.
    const r = chamferCurves(full, h, 2, 3, { x: 17, y: -3.1 }, { x: 35, y: 0 })!;
    expect(r.first).toEqual(full);
    expect(r.line!.a.y).toBeLessThan(0);
    const round: SplineEntity = { id: "n", type: "spline", closed: true, ...circleNurbs({ x: 0, y: 0 }, 10) };
    const q = chamferCurves(round, h, 2, 3, { x: 9, y: -4 }, { x: 35, y: 0 })!;
    expect(q.first).toEqual(round);
    // On a circle of radius 10, 2 mm of arc is 0.2 rad.
    expect(dist(q.line!.a, { x: 10 * Math.cos(-0.2), y: 10 * Math.sin(-0.2) })).toBeLessThan(1e-8);
  });

  it("refuses a distance that uses up the piece to keep", () => {
    expect(chamferCurves(wave, vline(30), 500, 1, { x: 5, y: 9 }, { x: 30, y: -40 })).toBeNull();
    expect(chamferCurves(half, vline(16), 1, 500, { x: 0, y: 6 }, { x: 16, y: 40 })).toBeNull();
  });
});

describe("paramAtDistance", () => {
  it("matches the closed form on a NURBS circle and undoes itself both ways", () => {
    const c = { kind: "nurbs" as const, s: circleNurbs({ x: 0, y: 0 }, 5) };
    for (const d of [0, 0.1, 3, 15.7, 31]) {
      const t = paramAtDistance(c, 0, d, 1)!;
      const p = pointAt(c, t);
      expect(dist(p, { x: 5 * Math.cos(d / 5), y: 5 * Math.sin(d / 5) })).toBeLessThan(1e-8);
      expect(paramAtDistance(c, t, d, -1)!).toBeCloseTo(0, 8);
    }
    expect(paramAtDistance(c, 0, 32, 1)).toBeNull();
    const again = pointAt(c, paramAtDistance(c, 0, 10 * Math.PI + 1, 1, true)!);
    expect(dist(again, { x: 5 * Math.cos(0.2), y: 5 * Math.sin(0.2) })).toBeLessThan(1e-7);
    expect(paramAtDistance(c, 0, NaN, 1)).toBeNull();
  });
});
