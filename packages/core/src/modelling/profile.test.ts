import { describe, expect, it } from "vitest";
import type { Entity } from "../entities";
import "../kinds/builtin";
import { nurbsPointAt } from "../nurbs";
import { profileRegions, solidByDefault, type ProfileCurve, type ProfileRegion } from "./profile";

/**
 * An extrude is only as good as the loops handed to the engine: a gap of a few thousandths and there is no solid, a
 * curve under the wrong name and a later feature lands on the wrong face.
 */

const line = (id: string, x1: number, y1: number, x2: number, y2: number): Entity => ({ id, type: "line", a: { x: x1, y: y1 }, b: { x: x2, y: y2 } });
const circle = (id: string, x: number, y: number, radius: number): Entity => ({ id, type: "circle", center: { x, y }, radius });
const box = (id: string, x: number, y: number, w: number, h: number): Entity => ({
  id,
  type: "polyline",
  closed: true,
  points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
});

const regionsOf = (entities: Entity[]): ProfileRegion[] => profileRegions(entities) ?? [];
const names = (r: ProfileRegion): string[] => r.loops.flat().map((c) => c.name).sort();

function ends(c: ProfileCurve): [number[], number[]] {
  return c.kind === "circle" ? [[0, 0], [0, 0]] : [c.p.slice(0, 2), c.p.slice(-2)];
}

/** The engine joins curves only when their ends are the same point. */
function expectClosed(r: ProfileRegion): void {
  for (const loop of r.loops) {
    loop.forEach((c, i) => {
      const [, end] = ends(c);
      const [start] = ends(loop[(i + 1) % loop.length]);
      expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThan(1e-9);
    });
  }
}

describe("profileRegions", () => {
  it("names a polyline's sides after its segments", () => {
    const [r] = regionsOf([box("P", 0, 0, 40, 20)]);
    expect(names(r)).toEqual(["P.0", "P.1", "P.2", "P.3"]);
    expect(r.area).toBeCloseTo(800, 6);
    expectClosed(r);
  });

  it("keeps a hole open and fills what stands inside the hole", () => {
    const found = regionsOf([box("P", 0, 0, 100, 100), circle("C", 50, 50, 30), box("Q", 45, 45, 10, 10)]);
    const solid = found.filter(solidByDefault);
    expect(found.map((r) => r.depth).sort()).toEqual([0, 1, 2]);
    expect(solid).toHaveLength(2);
    const plate = solid.find((r) => r.depth === 0)!;
    expect(plate.loops).toHaveLength(2);
    expect(plate.loops[1]).toEqual([{ kind: "circle", p: [50, 50, 30], name: "C" }]);
    found.forEach(expectClosed);
  });

  it("fills both halves of a divided rectangle", () => {
    const found = regionsOf([box("P", 0, 0, 40, 20), line("L", 15, -5, 15, 25)]);
    expect(found.map((r) => Math.round(r.area)).sort((a, b) => a - b)).toEqual([300, 500]);
    expect(found.every(solidByDefault)).toBe(true);
    found.forEach(expectClosed);
  });

  it("meets a circle on the circle, not on its flattened outline", () => {
    const found = regionsOf([circle("C", 0, 0, 10), line("L", -20, 3, 20, 3)]);
    expect(found).toHaveLength(2);
    for (const r of found) {
      expect(names(r)).toEqual(["C", "L"]);
      expectClosed(r);
      const cut = r.loops[0].find((c) => c.kind === "line")!;
      expect(Math.hypot(cut.p[0], cut.p[1])).toBeCloseTo(10, 9);
      const arc = r.loops[0].find((c) => c.kind === "arc")!;
      expect(Math.hypot(arc.p[2], arc.p[3])).toBeCloseTo(10, 9);
    }
    const big = found.find((r) => r.area > 157)!;
    const arc = big.loops[0].find((c) => c.kind === "arc")!;
    expect(arc.p[3]).toBeCloseTo(-10, 9);
  });

  it("turns an ellipse, whole or cut, into an exact curve", () => {
    const e: Entity = { id: "E", type: "ellipse", center: { x: 5, y: 2 }, majorAxis: { x: 20, y: 0 }, ratio: 0.5, start: 0, end: Math.PI * 2 };
    const on = (c: ProfileCurve): void => {
      const controlPoints = Array.from({ length: c.p.length / 2 }, (_, i) => ({ x: c.p[2 * i], y: c.p[2 * i + 1] }));
      const knots = c.knots!.flatMap((k, i) => Array<number>(c.mults![i]).fill(k));
      expect(knots).toHaveLength(controlPoints.length + c.degree! + 1);
      for (let i = 0; i <= 20; i++) {
        const u = knots[0] + ((knots[knots.length - 1] - knots[0]) * i) / 20;
        const p = nurbsPointAt({ degree: c.degree!, controlPoints, knots, weights: c.weights }, u);
        expect(((p.x - 5) / 20) ** 2 + ((p.y - 2) / 10) ** 2).toBeCloseTo(1, 6);
      }
    };
    const [whole] = regionsOf([e]);
    on(whole.loops[0][0]);
    expectClosed(whole);
    // Across the seam at the right-hand end, and above it.
    for (const cut of [line("L", 15, -30, 15, 30), line("L", -30, 4, 40, 4)]) {
      const found = regionsOf([e, cut]);
      expect(found).toHaveLength(2);
      for (const r of found) {
        expect(names(r)).toEqual(["E", "L"]);
        expectClosed(r);
        r.loops[0].filter((c) => c.kind === "spline").forEach(on);
      }
    }
  });

  it("finds its inside point in the region, clear of the holes", () => {
    const [plate] = regionsOf([box("P", 0, 0, 100, 100), circle("C", 50, 50, 45)]).filter(solidByDefault);
    expect(Math.hypot(plate.inside.x - 50, plate.inside.y - 50)).toBeGreaterThan(45);
  });

  it("ignores construction lines, text and open shapes", () => {
    expect(regionsOf([])).toEqual([]);
    expect(regionsOf([line("a", 0, 0, 10, 0), line("b", 10, 0, 10, 10)])).toEqual([]);
    const helper = { ...line("h", 20, -5, 20, 25), construction: true } as Entity;
    expect(regionsOf([box("P", 0, 0, 40, 20), helper])).toHaveLength(1);
  });

  it("gives the same names however the shapes are ordered", () => {
    const shapes = [box("P", 0, 0, 40, 20), line("L", 15, -5, 15, 25), circle("C", 30, 10, 4)];
    const key = (list: Entity[]): string[] => regionsOf(list).map((r) => names(r).join(" ")).sort();
    expect(key([...shapes].reverse())).toEqual(key(shapes));
  });

  it("survives shapes with broken numbers", () => {
    expect(() => profileRegions([line("x", NaN, 0, 1, 1), circle("C", 0, 0, 0), circle("D", 0, 0, 5)])).not.toThrow();
    expect(regionsOf([line("x", NaN, 0, 1, 1), circle("D", 0, 0, 5)])).toHaveLength(1);
  });
});
