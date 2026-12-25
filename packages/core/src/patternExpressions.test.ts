/**
 * T-46: an array driven by variables changes the drawing when a variable changes. A wrong count, or a copy that comes
 * back from redo as a different entity, is a part cut short or an edit silently lost.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import type { CircleEntity, Entity } from "./entities";
import { isPlainNumber, patternFieldValue, withPatternExpressions, type PatternExpressions } from "./patternExpressions";
import { createPatternCommands, patternRecords, updatePatternCommands, type ArraySpec } from "./patternRecord";

const source: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 };
const grid: ArraySpec = { kind: "rectangular", columns: 3, rows: 1, columnSpacing: 20, rowSpacing: 30 };

const build = (expressions: PatternExpressions, constrained = false) => {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const set = (name: string, expression: string) => bus.execute({ type: "put-param", name, expression });
  set("width", "60");
  set("pitch", "20");
  bus.execute({ type: "add-entity", entity: source });
  bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c"], grid, constrained, expressions) });
  const xs = () => doc.all().filter((e): e is CircleEntity => e.type === "circle").map((e) => Math.round(e.center.x * 1e6) / 1e6).sort((a, b) => a - b);
  return { doc, bus, set, xs };
};

describe("patternFieldValue", () => {
  const env = new Map([["w", 100]]);
  it("reads counts, lengths and angles in their own terms", () => {
    expect(patternFieldValue("columns", "w / 30 + 1", env)).toEqual({ ok: true, value: 4 }); // as many as fit
    expect(patternFieldValue("columns", "0.3 / 0.1", env)).toEqual({ ok: true, value: 3 }); // not 2.9999
    expect(patternFieldValue("columnSpacing", "-1in", env)).toMatchObject({ ok: true, value: expect.closeTo(-25.4, 9) });
    expect(patternFieldValue("totalAngle", "180", env)).toMatchObject({ ok: true, value: expect.closeTo(Math.PI, 9) });
  });

  it.each([["columns", "0"], ["count", "w * 1000"], ["count", ""], ["spacing", "0"], ["rowSpacing", "nope * 2"], ["rowSpacing", "1 / 0"]] as const)("refuses %s = %j", (field, text) => {
    expect(patternFieldValue(field, text, env).ok).toBe(false);
  });

  it("knows a number from an expression", () => {
    expect(["12", " -3.5 ", "1e2"].every(isPlainNumber)).toBe(true);
    expect(["", "w", "2in", "1+1"].some(isPlainNumber)).toBe(false);
  });

  it("keeps the last numbers when a grid would run away", () => {
    const env = new Map([["n", 5000]]);
    expect(withPatternExpressions(grid, { columns: "n", rows: "n" }, env)).toBe(grid);
  });
});

describe("a pattern driven by variables", () => {
  it("changes count and spacing with them, in the variable's own undo step", () => {
    const { bus, set, xs } = build({ columns: "width / pitch", columnSpacing: "pitch" });
    expect(xs()).toEqual([0, 20, 40]);
    set("pitch", "12");
    expect(xs()).toEqual([0, 12, 24, 36, 48]);
    bus.undo();
    expect(xs()).toEqual([0, 20, 40]);
    set("width", "20");
    expect(xs()).toEqual([0]);
  });

  it("gives copies the same ids on redo, so later steps still find them", () => {
    const { doc, bus, set, xs } = build({ columns: "width / pitch" }, true);
    set("width", "100");
    const ids = doc.all().map((e) => e.id).sort();
    const ties = doc.constraints().map((c) => c.id).sort();
    const last = patternRecords(doc)[0].copies.at(-1)!.id;
    bus.execute({ type: "delete-entities", ids: [last] });
    bus.undo();
    bus.undo();
    expect(xs()).toEqual([0, 20, 40]);
    bus.redo();
    expect(doc.all().map((e) => e.id).sort()).toEqual(ids);
    expect(doc.constraints().map((c) => c.id).sort()).toEqual(ties);
    expect(bus.lastSolve?.conflicts).toEqual([]);
    bus.redo();
    expect(doc.get(last)).toBeUndefined();
  });

  it("keeps its last numbers when a variable goes away or stops making sense", () => {
    const { bus, set, xs } = build({ columns: "width / pitch" });
    set("width", "0");
    expect(xs()).toEqual([0, 20, 40]);
    set("width", "80");
    expect(xs()).toHaveLength(4);
    bus.execute({ type: "delete-param", name: "width" });
    expect(xs()).toHaveLength(4);
  });

  it("drops a formula replaced by a number, and keeps the others", () => {
    const { doc, bus, set, xs } = build({ columns: "width / pitch", columnSpacing: "pitch" });
    bus.execute({ type: "batch", commands: updatePatternCommands(doc, "P1", { ...grid, columns: 2 } as ArraySpec, { columnSpacing: "pitch" }) });
    set("pitch", "15");
    expect(xs()).toEqual([0, 15]);
    bus.execute({ type: "batch", commands: updatePatternCommands(doc, "P1", grid, {}) });
    expect(patternRecords(doc)[0]).not.toHaveProperty("expressions");
  });

  it("survives saving as JSON and as DXF", () => {
    const { doc } = build({ columns: "width / pitch" });
    const loaded = SketchDocument.fromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
    expect(patternRecords(loaded)[0].expressions).toEqual({ columns: "width / pitch" });
    const back = parseDxf(entitiesToDxf2018(doc.all(), { patterns: patternRecords(doc) }));
    expect(back.patterns?.[0]).toMatchObject({ expressions: { columns: "width / pitch" } });
  });
});
