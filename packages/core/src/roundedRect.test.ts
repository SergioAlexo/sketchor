/**
 * SK-15: a rounded corner that bulges the wrong way, or a frame whose inner
 * outline is not a true offset, is cut as drawn.
 */
import { describe, expect, it } from "vitest";
import { insetRect, roundedRect } from "./shapes";

const square = [
  { x: 0, y: 0 },
  { x: 40, y: 0 },
  { x: 40, y: 20 },
  { x: 0, y: 20 },
];

describe("roundedRect", () => {
  it("rounds every corner the same way, whichever way the rectangle runs", () => {
    for (const [corners, sign] of [[square, 1], [[...square].reverse(), -1]] as const) {
      const r = roundedRect(corners, 5)!;
      expect(r.points).toHaveLength(8);
      expect(r.bulges.filter((b) => Math.abs(b - sign * Math.tan(Math.PI / 8)) < 1e-12)).toHaveLength(4);
      expect(r.bulges.filter((b) => b === 0)).toHaveLength(4);
    }
  });

  it("caps the radius at a slot shape without leaving zero-length sides", () => {
    const r = roundedRect(square, 100)!;
    expect(r.points).toHaveLength(6);
    expect(r.bulges).toHaveLength(6);
  });
});

describe("insetRect", () => {
  it("is offset by the thickness on every side, and refuses one that does not fit", () => {
    expect(insetRect(square, 3)).toEqual([
      { x: 3, y: 3 },
      { x: 37, y: 3 },
      { x: 37, y: 17 },
      { x: 3, y: 17 },
    ]);
    expect(insetRect(square, 10)).toBeNull();
  });
});
