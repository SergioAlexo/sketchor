/**
 * Every tool, importer and exporter stands on these. The cases are the ones a
 * sign or an inclusive bound gets wrong: half turns, full circles, zero lengths.
 */
import { describe, expect, it } from "vitest";
import { angleInSweep, arcExtentPoints, arcPointAt, arcSweep, bulgeToArc, closestPointOnSegment, dist, distToArc, distToSegment, reduceToHalfTurn, shortestTurn } from "./geometry";

const PI = Math.PI;
const p = (x: number, y: number) => ({ x, y });

describe("segments", () => {
  it("measures to the ends past them, and to the only point of a zero-length one", () => {
    expect(distToSegment(p(-3, 4), p(0, 0), p(10, 0))).toBe(5);
    expect(distToSegment(p(13, 4), p(0, 0), p(10, 0))).toBe(5);
    expect(distToSegment(p(5, 4), p(0, 0), p(10, 0))).toBe(4);
    expect(closestPointOnSegment(p(3, 4), p(1, 1), p(1, 1))).toEqual(p(1, 1));
  });
});

describe("angle reduction", () => {
  it("keeps the positive end of each half-open range", () => {
    expect(shortestTurn(PI)).toBe(PI);
    expect(shortestTurn(-PI)).toBe(PI);
    expect(reduceToHalfTurn(PI / 2)).toBe(PI / 2);
    expect(reduceToHalfTurn(-PI / 2)).toBe(PI / 2);
  });

  it("changes an angle only by whole turns (or half turns)", () => {
    for (let a = -20; a <= 20; a += 0.37) {
      const full = shortestTurn(a);
      const half = reduceToHalfTurn(a);
      expect(Math.abs(full)).toBeLessThanOrEqual(PI);
      expect(Math.abs(half)).toBeLessThanOrEqual(PI / 2);
      expect(Math.sin(full)).toBeCloseTo(Math.sin(a), 9);
      expect(Math.cos(full)).toBeCloseTo(Math.cos(a), 9);
      expect(Math.abs(Math.sin(a - half))).toBeCloseTo(0, 9);
    }
  });
});

describe("arcs", () => {
  it("sweeps the way it turns, and equal angles are a full circle as in DXF", () => {
    expect(arcSweep(0, PI / 2, true)).toBeCloseTo(PI / 2, 12);
    expect(arcSweep(0, PI / 2, false)).toBeCloseTo((3 * PI) / 2, 12);
    expect(arcSweep(1, 1, true)).toBe(2 * PI);
    expect(arcSweep((3 * PI) / 2, PI / 2, true)).toBeCloseTo(PI, 12);
  });

  it("includes both ends of the sweep and works across zero", () => {
    for (const a of [(3 * PI) / 2, 0, PI / 2]) expect(angleInSweep(a, (3 * PI) / 2, PI / 2, true)).toBe(true);
    expect(angleInSweep(PI, (3 * PI) / 2, PI / 2, true)).toBe(false);
    expect(angleInSweep(PI, (3 * PI) / 2, PI / 2, false)).toBe(true);
  });

  it("measures to the curve inside the sweep and to the nearer end outside it", () => {
    const d = (x: number, y: number) => distToArc(p(x, y), p(0, 0), 5, 0, PI, true);
    expect(d(0, 7)).toBeCloseTo(2, 12);
    expect(d(5, -3)).toBeCloseTo(3, 12);
  });

  it("bounds an arc by its ends and only the quadrants it passes", () => {
    const xs = arcExtentPoints(p(0, 0), 10, PI / 4, (3 * PI) / 4, true);
    expect(xs).toHaveLength(3);
    expect(Math.max(...xs.map((q) => q.y))).toBeCloseTo(10, 12);
    expect(arcExtentPoints(p(0, 0), 10, PI / 4, (3 * PI) / 4, false)).toHaveLength(5);
  });
});

describe("bulgeToArc", () => {
  it("is null for a straight or zero-length segment", () => {
    expect(bulgeToArc(p(0, 0), p(10, 0), 0)).toBeNull();
    expect(bulgeToArc(p(0, 0), p(10, 0), 1e-10)).toBeNull();
    expect(bulgeToArc(p(3, 3), p(3, 3), 1)).toBeNull();
  });

  it("starts and ends on the two points and bulges to the side the sign says", () => {
    for (const bulge of [-2, -1, -0.3, 0.3, 1, 2]) {
      const [a, b] = [p(1, 2), p(11, 7)];
      const arc = bulgeToArc(a, b, bulge)!;
      expect(dist(arcPointAt(arc.center, arc.radius, arc.startAngle), a)).toBeLessThan(1e-9);
      expect(dist(arcPointAt(arc.center, arc.radius, arc.endAngle), b)).toBeLessThan(1e-9);
      const sweep = arcSweep(arc.startAngle, arc.endAngle, arc.ccw);
      expect(sweep).toBeCloseTo(4 * Math.atan(Math.abs(bulge)), 9);
      // Positive = counterclockwise = the arc passes on the right of a -> b.
      const mid = arcPointAt(arc.center, arc.radius, arc.startAngle + (arc.ccw ? sweep : -sweep) / 2);
      const side = (b.x - a.x) * (mid.y - a.y) - (b.y - a.y) * (mid.x - a.x);
      expect(Math.sign(side)).toBe(-Math.sign(bulge));
    }
  });
});
