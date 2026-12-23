/**
 * H-06 tile canvas. Drawing a pattern tile by mouse only works if clicks land
 * on exact grid points and on the ends of lines already drawn: a brick joint
 * that misses its neighbour by a hair becomes a pattern that does not repeat
 * (tileToFamilies reports it) or draws a visible step at every tile seam.
 */
import { describe, expect, it } from "vitest";
import { formatTileLines, nearestTileSegment, parseTileLines, snapTilePoint, tileToFamilies } from "./tile";

describe("tile canvas helpers", () => {
  it("text form round-trips and skips malformed lines", () => {
    const segs = parseTileLines("0,0, 6,0\n0 0 0 10\nbad\n1,2,3\n1,2,3,NaN");
    expect(segs).toEqual([{ a: { x: 0, y: 0 }, b: { x: 6, y: 0 } }, { a: { x: 0, y: 0 }, b: { x: 0, y: 10 } }]);
    expect(parseTileLines(formatTileLines(segs))).toEqual(segs);
    expect(formatTileLines([{ a: { x: 1 / 3, y: 0 }, b: { x: 2, y: 0 } }])).toBe("0.333333,0, 2,0");
  });

  it("snaps to the 12-way grid inside the tile, clamping outside clicks", () => {
    expect(snapTilePoint({ x: 2.4, y: 4.9 }, 12, 6)).toEqual({ x: 2, y: 5 });
    expect(snapTilePoint({ x: -3, y: 99 }, 12, 6)).toEqual({ x: 0, y: 6 });
    // Thirds of a 10 tile are on the grid.
    expect(snapTilePoint({ x: 3.4, y: 0 }, 10, 10).x).toBeCloseTo(10 / 3, 12);
  });

  it("prefers an existing segment end over the grid, so lines meet exactly", () => {
    const segs = [{ a: { x: 0, y: 0 }, b: { x: 3.3, y: 2.2 } }];
    expect(snapTilePoint({ x: 3.25, y: 2.3 }, 12, 12, segs)).toEqual({ x: 3.3, y: 2.2 });
    expect(snapTilePoint({ x: 6, y: 6 }, 12, 12, segs)).toEqual({ x: 6, y: 6 });
  });

  it("a brick drawn by snapped clicks makes families with no issues", () => {
    const w = 12, h = 6;
    const click = (x: number, y: number, segs: { a: { x: number; y: number }; b: { x: number; y: number } }[]) => snapTilePoint({ x, y }, w, h, segs);
    const segs: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
    for (const [p, q] of [[[0.1, 0.1], [11.9, 0.2]], [[0.2, 3.1], [11.8, 2.9]], [[0.1, -0.2], [0.2, 3.2]], [[6.1, 2.9], [5.9, 6.3]]] as const) {
      const a = click(p[0], p[1], segs);
      const b = click(q[0], q[1], segs);
      segs.push({ a, b });
    }
    const r = tileToFamilies(w, h, segs);
    expect(r.issues).toEqual([]);
    expect(r.families.length).toBe(4);
  });

  it("finds the segment under a right-click for removal", () => {
    const segs = parseTileLines("0,0, 10,0\n0,0, 0,10");
    expect(nearestTileSegment({ x: 5, y: 0.3 }, segs, 0.5)).toBe(0);
    expect(nearestTileSegment({ x: 0.2, y: 7 }, segs, 0.5)).toBe(1);
    expect(nearestTileSegment({ x: 5, y: 5 }, segs, 0.5)).toBe(-1);
  });
});
