import { describe, expect, it } from "vitest";
import { SketchDocument, type Command, type DimensionEntity, type Entity, type Point } from "@sketchor/core";
import { DatumTool } from "./datumTool";
import type { Pick, ToolContext } from "./tool";

/** The tool must put one symbol per two clicks, never repeat a letter by itself, and leave nothing behind on Esc. */
function setup() {
  const doc = new SketchDocument();
  doc._put({ id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 } } as Entity);
  const ctx = {
    doc,
    execute: (c: Command) => c.type === "add-entity" && doc._put(c.entity),
    activeLayer: () => "0",
    redraw: () => {},
    hitTest: (p: Point) => (Math.abs(p.y) < 1e-6 ? ["l"] : []),
  } as unknown as ToolContext;
  const tool = new DatumTool();
  const click = (x: number, y: number, altKey = false) => tool.pick(ctx, { point: { x, y }, world: { x, y }, snap: null, altKey } as unknown as Pick);
  const placed = () => doc.all().filter((e): e is DimensionEntity => e.type === "dimension");
  return { ctx, tool, click, placed };
}

describe("DatumTool", () => {
  it("places lettered symbols square to the clicked edge; a typed letter is used once", () => {
    const { ctx, tool, click, placed } = setup();
    click(10, 0);
    expect(tool.preview(ctx, { x: 14, y: 8 })).toHaveLength(1);
    click(14, 8);
    expect(tool.typed(ctx, "d")).toBe(true);
    click(20, 0);
    click(20, -8);
    click(30, 0);
    click(35, 8, true);
    expect(placed().map((d) => d.textOverride)).toEqual(["A", "D", "B"]);
    expect(placed().map((d) => d.defPoints[1].x)).toEqual([10, 20, 35]); // Alt let the last one lean
  });

  it("waits for a point off the surface, and Esc drops the symbol", () => {
    const { ctx, tool, click, placed } = setup();
    click(10, 0);
    click(15, 0);
    expect(tool.busy()).toBe(true);
    tool.cancel();
    expect(tool.busy()).toBe(false);
    expect(tool.preview(ctx, { x: 0, y: 9 })).toEqual([]);
    expect(placed()).toEqual([]);
    expect(tool.typed(ctx, "10,5")).toBe(false);
  });
});
