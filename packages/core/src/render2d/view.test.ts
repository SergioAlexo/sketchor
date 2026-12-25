/** Every click passes through this transform twice; an error here puts geometry where the cursor isn't. */
import { describe, expect, it } from "vitest";
import { fitToBounds, gridStep, screenToWorld, worldToScreen, zoomAt, type View } from "./view";

const view: View = { scale: 2.5, ox: 320, oy: 240 };

describe("view transform", () => {
  it("screenToWorld undoes worldToScreen, and up in the drawing is up on screen", () => {
    for (const p of [{ x: 0, y: 0 }, { x: 12.5, y: -7 }, { x: -1e5, y: 1e5 }]) {
      const back = screenToWorld(view, worldToScreen(view, p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
    expect(worldToScreen(view, { x: 0, y: 10 }).y).toBeLessThan(worldToScreen(view, { x: 0, y: 0 }).y);
  });

  it("zooms about the cursor, also when the zoom hits its limit", () => {
    const cursor = { x: 100, y: 50 };
    const under = screenToWorld(view, cursor);
    for (const factor of [1.1, 0.5, 1e9, 1e-9]) {
      const next = zoomAt(view, cursor, factor);
      expect(next.scale).toBeGreaterThanOrEqual(0.001);
      expect(next.scale).toBeLessThanOrEqual(1000);
      const now = worldToScreen(next, under);
      expect(now.x).toBeCloseTo(cursor.x, 6);
      expect(now.y).toBeCloseTo(cursor.y, 6);
    }
    const limit = zoomAt(view, cursor, 1e9);
    expect(zoomAt(limit, { x: 0, y: 0 }, 2)).toEqual(limit);
  });
});

describe("fitToBounds", () => {
  it("centres the drawing and leaves the margin on the tighter side", () => {
    const v = fitToBounds({ minX: 100, minY: -50, maxX: 300, maxY: 50 }, 800, 600, 0.1);
    expect(worldToScreen(v, { x: 200, y: 0 })).toEqual({ x: 400, y: 300 });
    expect(worldToScreen(v, { x: 100, y: 0 }).x).toBeCloseTo(40, 9);
    expect(worldToScreen(v, { x: 200, y: 50 }).y).toBeGreaterThan(30);
  });

  it("gives a usable view of a single point", () => {
    const v = fitToBounds({ minX: 7, minY: 7, maxX: 7, maxY: 7 }, 800, 600);
    expect(v.scale).toBe(1000);
    expect(worldToScreen(v, { x: 7, y: 7 })).toEqual({ x: 400, y: 300 });
  });
});

it("gridStep is the smallest 1, 2 or 5 times a power of ten that stays readable", () => {
  expect([24, 12, 4.8, 2.4, 0.24, 0.024].map((s) => gridStep(s))).toEqual([1, 2, 5, 10, 100, 1000]);
  for (let scale = 0.001; scale < 1000; scale *= 1.7) {
    const step = gridStep(scale);
    const lead = step / 10 ** Math.floor(Math.log10(step) + 1e-9);
    expect([1, 2, 5].some((m) => Math.abs(m - lead) < 1e-6), `${step}`).toBe(true);
    expect(step * scale).toBeGreaterThanOrEqual(24 * (1 - 1e-9));
    expect(step * scale).toBeLessThan(24 * 2.5 * (1 + 1e-9));
  }
});
