/**
 * The area of a filled region is what gets quoted from: islands must come out
 * of it, and curved edges must not be measured as chords.
 */
import { describe, expect, it } from "vitest";
import { entityArea } from "./curveMeasure";
import type { HatchEdge, HatchEntity, HatchLoop } from "./entities";
import "./kinds/builtin";

const line = (ax: number, ay: number, bx: number, by: number): HatchEdge => ({ type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const square = (x: number, y: number, s: number): HatchLoop => ({
  // The second edge runs backwards, as boundary loops may.
  edges: [line(x, y, x + s, y), line(x + s, y + s, x + s, y), line(x + s, y + s, x, y + s), line(x, y + s, x, y)],
});
const circle = (r: number): HatchLoop => ({ edges: [{ type: "arc", center: { x: 20, y: 20 }, radius: r, startAngle: 0, endAngle: Math.PI * 2, ccw: true }] });
const hatch = (style: HatchEntity["style"], ...loops: HatchLoop[]): HatchEntity => ({ id: "h", type: "hatch", loops, style, paint: { kind: "solid", color: "#888888" } });

describe("hatch area", () => {
  it("takes islands out as the island style says, arcs measured exactly", () => {
    const loops = [square(0, 0, 40), circle(10), square(18, 18, 4)];
    expect(entityArea(hatch("normal", ...loops))).toBeCloseTo(1600 - 100 * Math.PI + 16, 6);
    expect(entityArea(hatch("outer", ...loops))).toBeCloseTo(1600 - 100 * Math.PI, 6);
    expect(entityArea(hatch("ignore", ...loops))).toBeCloseTo(1600, 6);
  });

  it("adds a half disc drawn as a line and an arc, whichever way the line runs", () => {
    const arc: HatchEdge = { type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI, ccw: true };
    for (const chord of [line(-10, 0, 10, 0), line(10, 0, -10, 0)]) {
      expect(entityArea(hatch("normal", { edges: [chord, arc] }))).toBeCloseTo(50 * Math.PI, 6);
    }
  });

  it("has no area without a usable loop", () => {
    expect(entityArea(hatch("normal"))).toBeNull();
    expect(entityArea(hatch("normal", { edges: [line(0, 0, 1, 1)] }))).toBeNull();
  });
});
