/**
 * The playback is what a user watches before trusting a cutting time with a
 * sheet of steel under it. If its clock ended anywhere but on the quoted
 * time, or the head jumped between moves, it would be showing some other
 * program than the one that gets cut.
 */
import { describe, expect, it } from "vitest";
import type { Entity, Point } from "@sketchor/core";
import { machineTimeSec, type MachineMotion } from "./machineTime";
import { toolpathPlayback } from "./playback";
import { cutTimeSec, toolpathPreview } from "./preview";
import { buildCutPlan } from "./toolpath";

const rect = (id: string, x: number, y: number, w: number, h: number): Entity => ({ id, type: "polyline", closed: true, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] } as Entity);
const circle = (id: string, x: number, y: number, r: number): Entity => ({ id, type: "circle", center: { x, y }, radius: r } as Entity);
const parts = [
  { id: "0", number: 1, outerEntities: [rect("a", 10, 10, 200, 100)], holeEntities: [circle("h", 50, 50, 14), circle("k", 120, 50, 4)] },
  { id: "1", number: 2, outerEntities: [circle("b", 300, 80, 40)], holeEntities: [] },
];
const plans = {
  "straight lead-ins": buildCutPlan(parts, { leadInLength: 3 }),
  "arc lead-ins": buildCutPlan(parts, { leadInLength: 3, leadIn: "arc" }),
  tabs: buildCutPlan(parts, { leadInLength: 3, tabs: { count: 3, width: 2 } }),
};
const plain: MachineMotion = { feedMmPerMin: 3000, rapidMmPerMin: 20000, pierceSec: 0.5, cutAccel: 0, rapidAccel: 0, headLiftSec: 0 };
const real: MachineMotion = { ...plain, cutAccel: 500, rapidAccel: 2000, headLiftSec: 0.7, smallHoleMm: 10, smallHoleFeedPct: 50 };
const sum = (xs: { sec: number }[]) => xs.reduce((s, x) => s + x.sec, 0);

describe.each(Object.entries(plans))("playback with %s", (_, plan) => {
  it("ends on the plain estimate, to the microsecond, when the machine has no acceleration", () => {
    const quoted = cutTimeSec(toolpathPreview(plan.features).stats, { feedRateMmPerMin: 3000, pierceTimeSec: 0.5, rapidMmPerMin: 20000 });
    const p = toolpathPlayback(plan.features, plain);
    expect(p.totalSec).toBeCloseTo(quoted, 6);
    expect(sum(p.steps)).toBeCloseTo(quoted, 6);
  });

  it("ends on the machine file's time, sheet loading included", () => {
    const p = toolpathPlayback(plan.features, real, { loadSec: 90 });
    expect(p.totalSec).toBeCloseTo(machineTimeSec(plan.features, real).totalSec + 90, 9);
    expect(sum(p.steps)).toBeCloseTo(p.totalSec, 6);
    expect(p.steps[0]).toMatchObject({ kind: "load", sec: 90 });
  });

  it("the head never jumps: every step starts where the last one ended, from home back to home", () => {
    const { steps } = toolpathPlayback(plan.features, real);
    let at: Point = { x: 0, y: 0 };
    for (const s of steps) {
      expect(Math.hypot(s.points[0]!.x - at.x, s.points[0]!.y - at.y), `${s.kind} of contour ${s.feature}`).toBeLessThan(1e-6);
      at = s.points[s.points.length - 1]!;
    }
    expect(Math.hypot(at.x, at.y)).toBeLessThan(1e-9);
  });

  it("takes the contours in program order", () => {
    const order = toolpathPlayback(plan.features, real).steps.map((s) => s.feature);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(plan.features.length);
  });
});

it("an empty sheet plays nothing and takes no time", () => {
  expect(toolpathPlayback([], real)).toEqual({ steps: [], totalSec: 0, contours: 0 });
});
