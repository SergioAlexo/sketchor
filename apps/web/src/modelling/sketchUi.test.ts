// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { FIRST_SKETCH_ID, openSketchOf, sketchIdOf } from "@sketchor/core";
import { bus, doc, switchToSession, getActiveSession, newTab } from "../state/store";
import { useExtrudeUi } from "./extrudeUi";
import { endPanel, finishSketch, followSketches, openSketch, sketchIsOpen, stageShowsPart, startExtrude } from "./sketchUi";

/**
 * Which sketch is open decides where every new shape goes, so a slip here puts a hole on the wrong face without a word. The store's
 * `doc` is a stand-in for the tab in front, not the object the command bus holds: both must agree on the open sketch, in every tab.
 */

const line = (id: string) => ({ id, type: "line" as const, a: { x: 0, y: 0 }, b: { x: 5, y: 0 } });
const sketch = { name: "Sketch 2", id: "s2", order: 0, plane: { on: "xz" as const } };

beforeEach(() => {
  newTab();
  useExtrudeUi.getState().setOpen(false);
});

describe("the open sketch", () => {
  it("takes the new shapes, also in a batch", () => {
    bus.execute({ type: "add-sketch", sketch });
    openSketch("s2");
    bus.execute({ type: "add-entity", entity: line("a") });
    bus.execute({ type: "batch", commands: [{ type: "add-entity", entity: line("b") }] });
    expect(["a", "b"].map((id) => sketchIdOf(doc.get(id)!))).toEqual(["s2", "s2"]);
  });

  it("is each tab's own", () => {
    bus.execute({ type: "add-sketch", sketch });
    openSketch("s2");
    const first = getActiveSession().id;
    newTab();
    expect(openSketchOf(doc)).toBe(FIRST_SKETCH_ID);
    bus.execute({ type: "add-entity", entity: line("c") });
    expect(sketchIdOf(doc.get("c")!)).toBe(FIRST_SKETCH_ID);
    switchToSession(first);
    expect(openSketchOf(doc)).toBe("s2");
  });

  it("goes back to the first one when undo takes it away", () => {
    bus.execute({ type: "add-sketch", sketch });
    openSketch("s2");
    bus.undo();
    followSketches();
    expect(openSketchOf(doc)).toBe(FIRST_SKETCH_ID);
  });

  it("comes back when a panel is cancelled; a plain drawing shows no part", () => {
    bus.execute({ type: "add-entity", entity: line("a") });
    expect([stageShowsPart(), sketchIsOpen()]).toEqual([false, true]);
    startExtrude();
    expect([stageShowsPart(), sketchIsOpen()]).toEqual([true, false]);
    endPanel(false);
    followSketches();
    expect([stageShowsPart(), sketchIsOpen()]).toEqual([false, true]);
    bus.execute({ type: "add-sketch", sketch });
    openSketch("s2");
    startExtrude();
    endPanel(false);
    expect([sketchIsOpen(), openSketchOf(doc)]).toEqual([true, "s2"]);
    finishSketch();
    expect(sketchIsOpen()).toBe(false);
  });
});
