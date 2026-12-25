/** Region detection answers "is this profile closed, and how big is it" - an area quoted to a customer. */
import { describe, expect, it } from "vitest";
import type { Entity } from "./entities";
import { findClosedRegions, pointInPolygon, regionContainingPoint } from "./regions";

const line = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const rect = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id, type: "polyline", closed: true, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});
/** Drawn out of order and in mixed directions, as people draw. */
const sides = [line("s", 0, 0, 10, 0), line("n", 0, 5, 10, 5), line("e", 10, 5, 10, 0), line("w", 0, 5, 0, 0)];

describe("findClosedRegions", () => {
  it("takes a circle and a closed polyline as they are", () => {
    const regions = findClosedRegions([{ id: "c", type: "circle", center: { x: 50, y: 0 }, radius: 3 }, rect("r", 0, 0, 10, 5)]);
    expect(regions.map((r) => r.entityIds)).toEqual([["c"], ["r"]]);
    expect(regions[0].area).toBeCloseTo(Math.PI * 9, 9);
    expect(regions[1].area).toBeCloseTo(50, 9);
  });

  it("chains loose lines into a loop whatever their order and direction", () => {
    const [region, ...rest] = findClosedRegions(sides);
    expect(rest).toEqual([]);
    expect([...region.entityIds].sort()).toEqual(["e", "n", "s", "w"]);
    expect(region.area).toBeCloseTo(50, 9);
  });

  it("finds nothing in an open chain, unless the gap is inside the tolerance", () => {
    expect(findClosedRegions(sides.slice(1))).toEqual([]);
    const gap = [...sides.slice(0, 3), line("w", 0, 5, 0, 0.01)];
    expect(findClosedRegions(gap)).toEqual([]);
    expect(findClosedRegions(gap, 0.02)).toHaveLength(1);
  });

  it("leaves out every loop through a corner shared by three lines (documented limit)", () => {
    expect(findClosedRegions([...sides, line("diagonal", 0, 0, 10, 5)])).toEqual([]);
  });

  it("follows arcs and bulges: a slot is its rectangle plus a full circle", () => {
    const half = (id: string, x: number, start: number): Entity => ({ id, type: "arc", center: { x, y: 0 }, radius: 2, startAngle: start, endAngle: start + Math.PI, ccw: true });
    const loose = findClosedRegions([line("b", 0, -2, 10, -2), line("t", 0, 2, 10, 2), half("r", 10, -Math.PI / 2), half("l", 0, Math.PI / 2)]);
    const bulged = findClosedRegions([{ id: "p", type: "polyline", closed: true, points: [{ x: 0, y: -2 }, { x: 10, y: -2 }, { x: 10, y: 2 }, { x: 0, y: 2 }], bulges: [0, 1, 0, 1] }]);
    const exact = 40 + Math.PI * 4;
    // 32 chords per half circle: 0.6 % short of the true round ends.
    for (const [region] of [loose, bulged]) expect(Math.abs(region.area - exact)).toBeLessThan(exact * 0.006);
  });
});

describe("picking a region", () => {
  it("knows inside from outside, also beside a vertex", () => {
    const diamond = [{ x: 0, y: -5 }, { x: 5, y: 0 }, { x: 0, y: 5 }, { x: -5, y: 0 }];
    expect(pointInPolygon({ x: 0, y: 0 }, diamond)).toBe(true);
    // Level with a vertex, where a naive ray test counts two crossings.
    expect(pointInPolygon({ x: -9, y: 0 }, diamond)).toBe(false);
    expect(pointInPolygon({ x: -4.9, y: 0 }, diamond)).toBe(true);
    expect(pointInPolygon({ x: 0, y: 0 }, [])).toBe(false);
  });

  it("gives the innermost of nested regions, and nothing outside", () => {
    const regions = findClosedRegions([rect("outer", 0, 0, 20, 20), rect("inner", 5, 5, 5, 5)]);
    expect(regionContainingPoint(regions, { x: 6, y: 6 })?.entityIds).toEqual(["inner"]);
    expect(regionContainingPoint(regions, { x: 1, y: 1 })?.entityIds).toEqual(["outer"]);
    expect(regionContainingPoint(regions, { x: 30, y: 1 })).toBeNull();
  });
});
