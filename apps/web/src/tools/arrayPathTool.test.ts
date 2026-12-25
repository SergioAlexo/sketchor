/**
 * The Pattern panel borrows the array tool's click to choose a path (T-35). If
 * that click made an array on the spot, or a cancelled request lingered, the
 * next ordinary `arraypath` click would do the wrong thing to the drawing.
 */
import { describe, expect, it, vi } from "vitest";
import { SketchDocument, type Command, type Entity } from "@sketchor/core";
import { ArrayPathTool } from "./arrayPathTool";
import type { Pick, ToolContext } from "./tool";

const setup = (selection: string[]) => {
  const items: Entity[] = [
    { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 },
    { id: "p", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } },
  ];
  const commit = vi.fn<(commands: Command[]) => void>();
  const setTool = vi.fn();
  const doc = SketchDocument.fromJSON({ version: 1, entities: items } as never);
  const ctx = { doc, commit, setTool, selection: () => selection, setSelection: () => {}, redraw: () => {}, hitTest: () => ["p"] } as unknown as ToolContext;
  return { ctx, commit, setTool };
};
const click = { world: { x: 50, y: 0 }, point: { x: 50, y: 0 } } as Pick;

describe("ArrayPathTool.choosePath", () => {
  it("reports the clicked path once, commits nothing and returns to select", () => {
    const { ctx, commit, setTool } = setup(["c", "p"]);
    const tool = new ArrayPathTool();
    const done = vi.fn();
    tool.choosePath(done);
    tool.pick(ctx, click);
    expect(done).toHaveBeenCalledWith("p");
    expect(commit).not.toHaveBeenCalled();
    expect(setTool).toHaveBeenCalledWith("select");
  });
  it("cancel drops the request: the next click arrays as usual", () => {
    const { ctx, commit } = setup(["c"]);
    const tool = new ArrayPathTool();
    const done = vi.fn();
    tool.choosePath(done);
    tool.cancel();
    tool.pick(ctx, click);
    expect(done).not.toHaveBeenCalled();
    expect(commit).toHaveBeenCalledOnce();
  });
});
