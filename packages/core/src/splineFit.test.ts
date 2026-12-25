/**
 * C-06 fit tolerance: the promise is a bound - the curve passes within the tolerance of every clicked point and
 * exactly through the ends - so a wrong stop condition would quietly cut a part off its measured points.
 */
import { describe, expect, it } from "vitest";
import { distToNurbs, nurbsEval } from "./nurbs";
import { fitSpline } from "./spline";

const noisy = Array.from({ length: 40 }, (_, i) => ({ x: i * 4, y: 30 * Math.sin(i / 6) + 0.4 * Math.sin(i * 12.9898) }));

describe("fitSpline", () => {
  it.each([0.1, 0.5, 2, 1000])("stays within %d of every point and exact at the ends", (tolerance) => {
    const s = fitSpline(noisy, { tolerance })!;
    for (const p of noisy) expect(distToNurbs(s, p)).toBeLessThanOrEqual(tolerance + 1e-6);
    expect(s.fitPoints[0]).toEqual(noisy[0]);
    expect(s.fitPoints.at(-1)).toEqual(noisy.at(-1));
    for (const p of s.fitPoints) expect(distToNurbs(s, p)).toBeLessThan(1e-6);
  });

  it("needs fewer points the more it may miss, and all of them at zero", () => {
    const count = (tolerance: number) => fitSpline(noisy, { tolerance })!.fitPoints.length;
    expect(count(0)).toBe(40);
    expect(count(2)).toBeLessThan(15);
    expect(count(1000)).toBe(2);
  });

  it("honours end directions together with a tolerance, whatever the length they are given with", () => {
    const a = fitSpline(noisy, { tolerance: 1, start: { x: 0, y: -1 }, end: { x: 3, y: 3 } })!;
    const b = fitSpline(noisy, { tolerance: 1, start: { x: 0, y: -500 }, end: { x: 0.1, y: 0.1 } })!;
    const d = nurbsEval(a, 0).tangent;
    expect(Math.atan2(d.y, d.x)).toBeCloseTo(-Math.PI / 2, 6);
    expect(b.controlPoints.length).toBe(a.controlPoints.length);
    a.controlPoints.forEach((p, i) => expect(Math.hypot(p.x - b.controlPoints[i].x, p.y - b.controlPoints[i].y)).toBeLessThan(1e-6));
  });

  it("handles a closed run, and refuses fewer than two distinct points", () => {
    const ring = Array.from({ length: 25 }, (_, i) => ({ x: 50 * Math.cos((i * Math.PI) / 12), y: 50 * Math.sin((i * Math.PI) / 12) }));
    ring[24] = ring[0];
    const s = fitSpline(ring, { tolerance: 0.5 })!;
    for (const p of ring) expect(distToNurbs(s, p)).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(s.fitPoints.length).toBeLessThan(25);
    expect(fitSpline([{ x: 1, y: 1 }, { x: 1, y: 1 }], { tolerance: 1 })).toBeNull();
    expect(fitSpline([])).toBeNull();
  });
});
