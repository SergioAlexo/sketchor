import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { extrudeSpecs, separateNeighbours, sketchPiece } from "./extrude";
import { MAIN_FRAMES } from "./planes";
import { profileRegions } from "./profile";

/** The wrong side or half the depth gives a part that looks right until it is made. */
const regions = profileRegions([{ id: "C", type: "circle", center: { x: 0, y: 0 }, radius: 5 }])!;

describe("extrusions", () => {
  it("always run upward, so that the same end keeps its name", () => {
    const piece = sketchPiece(regions, MAIN_FRAMES.xz);
    for (const [a, b] of [[0, 8], [8, 0]]) expect(extrudeSpecs(piece, a, b, "f")).toMatchObject([{ name: "f", from: 0, to: 8, frame: MAIN_FRAMES.xz }]);
  });
  it("parts neighbours so that they can be joined, and keeps the rest together", () => {
    const box = { id: "P", type: "polyline" as const, closed: true, points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }] };
    const cut = { id: "L", type: "line" as const, a: { x: 15, y: -5 }, b: { x: 15, y: 25 } };
    const loose = [60, 80, 100].map((x) => ({ id: `C${x}`, type: "circle" as const, center: { x, y: 0 }, radius: 5 }));
    const all = profileRegions([box, cut, ...loose])!;
    expect(all).toHaveLength(5);
    expect(separateNeighbours(all).map((g) => g.length)).toEqual([4, 1]);
  });
});
