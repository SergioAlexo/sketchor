import { describe, expect, it } from "vitest";
import { rasterizeDots } from "./dotRaster";

/**
 * The dots of a dense hatch are painted pixel by pixel here instead of by the browser. If a dot lands in the wrong
 * pixel or with the wrong weight, the hatch shimmers, shifts or changes tone against the path it replaces.
 */

const total = (m: { data: Uint8ClampedArray } | null) => (m ? m.data.reduce((a, v, i) => (i % 4 === 3 ? a + v : a), 0) / 255 : 0);

describe("rasterizeDots", () => {
  it("covers exactly the square's area, wherever it falls between pixels", () => {
    for (const [x, y] of [[10, 10], [10.5, 10.5], [10.13, 7.77], [3.999, 4.001]]) {
      expect(total(rasterizeDots([x, -y], 1, 0, 0, 1.5, 40, 40))).toBeCloseTo(2.25, 1);
    }
  });

  it("puts a pixel-aligned dot in its own pixels, Y up", () => {
    const m = rasterizeDots([2, 3], 2, 1, 20, 2, 40, 40)!; // centre at px (5, 14)
    expect([m.x, m.y, m.width, m.height]).toEqual([4, 13, 2, 2]);
    expect([3, 7, 11, 15].map((i) => m.data[i])).toEqual([255, 255, 255, 255]);
  });

  it("clips at the canvas edge and skips what is off it", () => {
    expect(total(rasterizeDots([0, 0], 1, 0, 0, 2, 40, 40))).toBeCloseTo(1, 5); // a quarter of 2 x 2
    expect(rasterizeDots([-100, 0, 0, 100], 1, 0, 0, 2, 40, 40)).toBeNull();
    expect(rasterizeDots([], 1, 0, 0, 2, 40, 40)).toBeNull();
    expect(rasterizeDots([NaN, 0], 1, 0, 0, 2, 40, 40)).toBeNull();
  });

  it("does not get lighter where dots pile up", () => {
    const m = rasterizeDots([5, -5, 5, -5, 5, -5], 1, 0, 0, 1.5, 40, 40)!;
    const one = rasterizeDots([5, -5], 1, 0, 0, 1.5, 40, 40)!;
    m.data.forEach((v, i) => expect(v).toBeGreaterThanOrEqual(one.data[i]));
  });
});
