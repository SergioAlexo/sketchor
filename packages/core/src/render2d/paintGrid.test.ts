import { describe, expect, it } from "vitest";
import { PaintGrid } from "./paintGrid";

/**
 * The paint order of batched and GPU-drawn strokes hangs on this answer: it may name something that is merely near,
 * but if it ever misses something the box does touch, a line ends up under what it should cover.
 */
describe("PaintGrid", () => {
  it("never reports less than what a box really touches, whatever the sizes", () => {
    let s = 5;
    const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    const g = new PaintGrid(200, 120);
    const boxes: [number, number, number, number, number][] = [];
    for (let k = 1; k <= 400; k++) {
      const x = r() * 220 - 10, y = r() * 140 - 10, big = r() < 0.2 ? 150 : 6;
      const b = [x, y, x + r() * big, y + r() * big] as const;
      const truth = boxes.filter((o) => o[0] <= b[2] && o[2] >= b[0] && o[1] <= b[3] && o[3] >= b[1]).reduce((m, o) => Math.max(m, o[4]), 0);
      expect(g.last(...b)).toBeGreaterThanOrEqual(truth);
      const v = 1 + Math.floor(r() * 50); // not in rising order: a lower mark must not hide a higher one
      g.mark(...b, v);
      boxes.push([...b, v]);
    }
  });

  it("keeps small things apart", () => {
    const g = new PaintGrid(100, 100);
    g.mark(10, 10, 11, 11, 7);
    expect(g.last(10.5, 10.5, 12, 12)).toBe(7);
    expect(g.last(13, 10, 14, 11)).toBe(0);
    expect(g.lastAnywhere()).toBe(7);
    g.markAll(3);
    expect(g.last(80, 80, 81, 81)).toBe(3);
    expect(g.last(10, 10, 10, 10)).toBe(7);
  });

  it("takes coordinates off the grid and unusable ones", () => {
    const g = new PaintGrid(10, 10);
    g.mark(-1e12, -5, 1e12, NaN, 1);
    expect(g.last(-50, -50, -40, -40)).toBe(1);
    expect(g.last(3, 0, 3, 0)).toBe(1);
  });
});
