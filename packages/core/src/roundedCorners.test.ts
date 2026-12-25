/**
 * SK-15: in Sketch mode a rounded rectangle must still be one after its sides are dragged or dimensioned. If the
 * solver lets a corner arc lose its tangency or radius, the outline looks right on screen and is cut with a kink.
 */
import { describe, expect, it } from "vitest";
import type { Constraint } from "./constraints";
import { buildConstraints } from "./constraintBuilder";
import type { PolylineEntity } from "./entities";
import { polylineCornerRadius, roundedRectConstraints } from "./roundedCorners";
import { rotatedPoints, roundedRect, straightSlot } from "./shapes";
import { solveSketch } from "./solver";

const poly = (shape: { points: PolylineEntity["points"]; bulges?: number[] } | null): PolylineEntity => ({ id: "r", type: "polyline", closed: true, ...shape! });
const corners = (w: number, h: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
const width = (e: PolylineEntity) => Math.max(...e.points.map((p) => p.x)) - Math.min(...e.points.map((p) => p.x));
const height = (e: PolylineEntity) => Math.max(...e.points.map((p) => p.y)) - Math.min(...e.points.map((p) => p.y));
const solved = (e: PolylineEntity, constraints: Constraint[]) => {
  const result = solveSketch([e], constraints);
  return { result, e: (result.updates.find((u) => u.id === e.id) as PolylineEntity | undefined) ?? e };
};
/** Distance between two vertices along an axis, as a driving dimension gives it. */
const size = (a: number, b: number, axis: "x" | "y", value: number): Constraint => ({
  id: `d${a}${b}`, type: "distance", axis, value, a: { entityId: "r", point: "vertex", index: a }, b: { entityId: "r", point: "vertex", index: b },
});

describe("polylineCornerRadius", () => {
  it("reads the shared radius of smooth corners and nothing else", () => {
    expect(polylineCornerRadius(poly(roundedRect(corners(60, 40), 5)))).toBeCloseTo(5, 9);
    expect(polylineCornerRadius(poly(roundedRect([...corners(60, 40)].reverse(), 5)))).toBeCloseTo(5, 9);
    expect(polylineCornerRadius(poly(roundedRect(corners(60, 40), 99)))).toBeCloseTo(20, 9); // a slot shape
    expect(polylineCornerRadius(poly(straightSlot({ x: 0, y: 0 }, { x: 30, y: 7 }, 8)))).toBeCloseTo(4, 9);
    expect(polylineCornerRadius(poly({ points: corners(60, 40) }))).toBeNull();
    // A bump in a side is an arc, but not a rounded corner.
    expect(polylineCornerRadius(poly({ points: corners(60, 40), bulges: [0.3, 0, 0, 0] }))).toBeNull();
  });
});

describe("a rounded rectangle in the solver", () => {
  it("is satisfied as drawn and leaves exactly its place, width and height free", () => {
    const e = poly(roundedRect(corners(60, 40), 5));
    const cs = roundedRectConstraints(e);
    expect(cs.map((c) => c.type)).toEqual(["radius", "horizontal"]);
    const { result } = solved(e, cs);
    expect(result.updates).toEqual([]);
    expect(result.dof).toBe(4);
    expect(result.conflicts).toEqual([]);
    expect(result.redundant).toEqual([]);
  });

  it.each([1, -1])("keeps its corners when the width, height and radius are changed (drawn %i way round)", (way) => {
    const e = poly(roundedRect(way > 0 ? corners(60, 40) : [...corners(60, 40)].reverse(), 5));
    const cs = roundedRectConstraints(e).map((c) => (c.type === "radius" ? { ...c, value: 8 } : c));
    // Opposite straight sides: legs 0 and 4 are level, 2 and 6 upright when counterclockwise.
    const { result, e: out } = solved(e, [...cs, size(1, 4, "y", 40), size(0, 1, "x", 100 - 16)]);
    expect(result.conflicts).toEqual([]);
    expect(result.dof).toBe(2);
    expect(polylineCornerRadius(out)).toBeCloseTo(8, 5);
    expect(width(out)).toBeCloseTo(100, 4);
    expect(height(out)).toBeCloseTo(40, 4);
    expect(out.bulges).toEqual(e.bulges);
  });

  it("follows a dragged corner without kinking", () => {
    const e = poly(roundedRect(corners(60, 40), 5));
    const to = { x: 90, y: 55 };
    const result = solveSketch([e], roundedRectConstraints(e), { drag: { ref: { entityId: "r", point: "vertex", index: 3 }, to } });
    const out = result.updates[0] as PolylineEntity;
    expect(Math.hypot(out.points[3].x - to.x, out.points[3].y - to.y)).toBeLessThan(0.01);
    expect(polylineCornerRadius(out, 1e-4)).toBeCloseTo(5, 4);
  });

  it("holds the slot shape at the radius cap too", () => {
    const e = poly(roundedRect(corners(60, 40), 20));
    const { result, e: out } = solved(e, [...roundedRectConstraints(e), size(0, 1, "x", 50)]);
    expect(result.conflicts).toEqual([]);
    expect(result.dof).toBe(2);
    expect(polylineCornerRadius(out)).toBeCloseTo(20, 5);
    expect(height(out)).toBeCloseTo(40, 4);
  });

  it("follows a turned rectangle without squaring it up, and the Radius button offers it", () => {
    const r = roundedRect(corners(60, 40), 5)!;
    const e = poly({ ...r, points: rotatedPoints(r.points, { x: 0, y: 0 }, 0.4) });
    expect(roundedRectConstraints(e).map((c) => c.type)).toEqual(["radius"]);
    const built = buildConstraints("radius", [e], { newId: () => "k" });
    expect(built).toMatchObject({ constraints: [{ type: "radius", entityId: "r", value: expect.closeTo(5, 9) }] });
    expect("error" in buildConstraints("radius", [poly({ points: corners(60, 40) })], { newId: () => "k" })).toBe(true);
    expect(solved(e, roundedRectConstraints(e)).result.dof).toBe(5);
  });
});
