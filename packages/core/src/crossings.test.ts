/** A reported crossing sends the user hunting for a mistake, so an ordinary corner or T must never be one. */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { scanForCrossings } from "./crossings";
import { SketchDocument } from "./document";
import type { Entity } from "./entities";

type Seg = [number, number, number, number, object?];
const scan = (...segs: Seg[]) => {
  const doc = new SketchDocument();
  const lines = segs.map(([ax, ay, bx, by, extra], i) => ({ id: `l${i}`, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity);
  new CommandBus(doc).execute({ type: "batch", commands: lines.map((entity) => ({ type: "add-entity", entity })) });
  return scanForCrossings(doc);
};

describe("scanForCrossings", () => {
  it("reports where two lines cross mid-span, with an id that survives a rescan", () => {
    const x: Seg[] = [[0, 0, 10, 10], [0, 10, 10, 0]];
    expect(scan(...x)).toEqual([{ id: "crossing:l0:l1", entityIds: ["l0", "l1"], location: { x: 5, y: 5 } }]);
    expect(scan(...x)).toEqual(scan(...x));
  });

  it("does not report a shared corner, or an end resting on another line", () => {
    expect(scan([0, 0, 10, 0], [10, 0, 10, 10])).toEqual([]);
    expect(scan([0, 0, 10, 0], [5, 0, 5, 10])).toEqual([]);
  });

  it("does not report parallel, overlapping or merely converging lines", () => {
    expect(scan([0, 0, 10, 0], [0, 1, 10, 1])).toEqual([]);
    expect(scan([0, 0, 10, 0], [5, 0, 15, 0])).toEqual([]);
    expect(scan([0, 0, 10, 0], [20, -5, 20, 5])).toEqual([]);
  });

  it("does not report a line on a sheet against the model, or an endless construction line", () => {
    expect(scan([0, 0, 10, 10], [0, 10, 10, 0, { space: "Sheet 1" }])).toEqual([]);
    expect(scan([0, 0, 10, 10], [0, 10, 10, 0, { infinite: true }])).toEqual([]);
  });
});
