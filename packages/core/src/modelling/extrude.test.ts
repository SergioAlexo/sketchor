import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { extrudeSpec, separateNeighbours } from "./extrude";
import { profileRegions } from "./profile";

/** The wrong side or half the depth gives a part that looks right until it is made. */
const regions = profileRegions([{ id: "C", type: "circle", center: { x: 0, y: 0 }, radius: 5 }])!;
const span = (input: Parameters<typeof extrudeSpec>[1]): number[] | string => {
  const r = extrudeSpec(regions, input);
  return "error" in r ? r.error : [r.specs[0].from, r.specs[0].to];
};

describe("extrudeSpec", () => {
  it("goes up, down, or both ways by the whole depth", () => {
    expect(span({ depth: 10 })).toEqual([0, 10]);
    expect(span({ depth: 10, flip: true })).toEqual([-10, 0]);
    expect(span({ depth: -10 })).toEqual([-10, 0]);
    expect(span({ depth: -10, flip: true })).toEqual([0, 10]);
    expect(span({ depth: 10, symmetric: true })).toEqual([-5, 5]);
  });
  it("parts neighbours so that they can be joined, and keeps the rest together", () => {
    const box = { id: "P", type: "polyline" as const, closed: true, points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 0, y: 20 }] };
    const cut = { id: "L", type: "line" as const, a: { x: 15, y: -5 }, b: { x: 15, y: 25 } };
    const loose = [60, 80, 100].map((x) => ({ id: `C${x}`, type: "circle" as const, center: { x, y: 0 }, radius: 5 }));
    const all = profileRegions([box, cut, ...loose])!;
    expect(all).toHaveLength(5);
    expect(separateNeighbours(all).map((g) => g.length)).toEqual([4, 1]);
  });
  it("refuses a depth that makes no solid, and an empty choice", () => {
    for (const depth of [0, NaN, Infinity, 1e-9, 1e12]) expect(span({ depth })).toMatch(/depth/);
    expect(extrudeSpec([], { depth: 5 })).toHaveProperty("error");
  });
});
