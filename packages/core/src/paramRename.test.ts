/**
 * T-46: a variable renamed while one expression still reads the old name leaves that size frozen at its last value,
 * with nothing on screen to say so. Every place that stores an expression is covered here, and undo has to put the
 * whole drawing back in one step.
 */
import { describe, expect, it } from "vitest";
import { captureConfiguration } from "./configurations";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { DimensionEntity, InsertEntity, SplineEntity } from "./entities";
import { equationCurve } from "./equationCurve";
import { paramEnv } from "./expr";
import { renameInExpression, renameInFields, renameParamError } from "./paramRename";
import { createPatternCommands, patternRecords } from "./patternRecord";

describe("renameInExpression", () => {
  it.each([
    ["w/2 + w", "width/2 + width"],
    ["  max( w , 2in ) ", "  max( width , 2in ) "],
    ["ww + w_1 + _w", "ww + w_1 + _w"],
    ["2e3 + 5mm", "2e3 + 5mm"],
    ["", ""],
  ])("%j becomes %j", (src, out) => expect(renameInExpression(src, "w", "width")).toBe(out));

  it("never touches the exponent of a number or a unit after one", () => {
    expect(renameInExpression("1e5 + e5", "e5", "x")).toBe("1e5 + x");
    expect(renameInExpression("2.5e-3*e", "e5", "x")).toBe("2.5e-3*e");
  });

  it("rewrites title block fields of that name only", () => {
    expect(renameInFields("W={{param:w}} {{ PARAM:w }} {{param:ww}} {{w}} w", "w", "width")).toBe("W={{param:width}} {{ PARAM:width }} {{param:ww}} {{w}} w");
  });
});

function drawing() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const run = bus.execute.bind(bus);
  run({ type: "put-param", name: "w", expression: "40", comment: "w of the plate" });
  run({ type: "put-param", name: "half", expression: "w / 2" });
  run({ type: "add-entity", entity: { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 } } });
  run({ type: "add-entity", entity: { id: "c", type: "circle", center: { x: 100, y: 0 }, radius: 20 } });
  run({ type: "add-entity", entity: { id: "d", type: "dimension", kind: "aligned", defPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 10 }], refs: [{ entityId: "l", point: "a" }, { entityId: "l", point: "b" }, null], driving: true, value: 40, expression: "w" } });
  run({ type: "add-constraint", constraint: { id: "k", type: "radius", entityId: "c", value: 20, expression: "w/2" } });
  const equation = { x: "w * t", y: "t", from: "0", to: "w / 40", samples: 8 };
  const curve = equationCurve(equation, paramEnv(doc.records("params")));
  if (!("spline" in curve)) throw new Error(curve.error);
  run({ type: "add-entity", entity: { id: "s", type: "spline", closed: false, ...curve.spline, equation } });
  run({ type: "put-table-record", table: "blocks", record: { name: "TITLE", basePoint: { x: 0, y: 0 }, entities: [], attributeDefs: [{ tag: "W", at: { x: 0, y: 0 }, height: 3, rotation: 0, default: "{{param:w}}" }], explodable: true, scaleUniformly: false } });
  run({ type: "add-entity", entity: { id: "i", type: "insert", block: "TITLE", insert: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: { W: "W {{param:w}} mm" } } });
  run({ type: "batch", commands: createPatternCommands(doc, ["c"], { kind: "rectangular", columns: 2, rows: 1, columnSpacing: 80, rowSpacing: 0 }, false, { columnSpacing: "w * 2" }) });
  run({ type: "batch", commands: captureConfiguration(doc, "small") });
  return { doc, bus };
}
const state = (doc: SketchDocument) => JSON.stringify(doc.toJSON());

describe("renaming a variable", () => {
  it("rewrites every expression in one undo step and leaves the geometry alone", () => {
    const { doc, bus } = drawing();
    const before = state(doc);
    bus.execute({ type: "rename-table-record", table: "params", from: "w", to: "width" });
    expect(doc.records("params")).toEqual([{ name: "width", expression: "40", comment: "w of the plate" }, { name: "half", expression: "width / 2" }]);
    expect((doc.get("d") as DimensionEntity).expression).toBe("width");
    expect(doc.getConstraint("k")).toMatchObject({ expression: "width/2", value: 20 });
    expect((doc.get("s") as SplineEntity).equation).toMatchObject({ x: "width * t", y: "t", to: "width / 40" });
    expect((doc.get("i") as InsertEntity).attributes.W).toBe("W {{param:width}} mm");
    expect(JSON.stringify(doc.getRecord("blocks", "TITLE"))).toContain("{{param:width}}");
    expect(patternRecords(doc)[0].expressions).toEqual({ columnSpacing: "width * 2" });
    expect(doc.getRecord("configurations", "small")!.values).toEqual({ width: "40", half: "width / 2" });
    // Everything an expression drives stands where it stood.
    expect(state(doc).replaceAll("width", "w")).toBe(before);
    bus.undo();
    expect(state(doc)).toBe(before);
    bus.redo();
    expect((doc.get("d") as DimensionEntity).expression).toBe("width");
  });

  it("still drives everything under the new name", () => {
    const { doc, bus } = drawing();
    bus.execute({ type: "rename-table-record", table: "params", from: "w", to: "width" });
    bus.execute({ type: "put-param", name: "width", expression: "60" });
    expect((doc.get("d") as DimensionEntity).value).toBe(60);
    expect(doc.getConstraint("k")).toMatchObject({ value: 30 });
    expect(patternRecords(doc)[0].spec).toMatchObject({ columnSpacing: 120 });
    expect((doc.get("s") as SplineEntity).fitPoints!.at(-1)!.x).toBeCloseTo(90, 9); // 60 * (60 / 40)
  });

  it("refuses a name that is taken, reserved, malformed, or captured by a curve's own t", () => {
    const { doc, bus } = drawing();
    const before = state(doc);
    for (const to of ["half", "mm", "2w", "a b", "", "t"]) {
      expect(renameParamError(doc, "w", to), to).not.toBeNull();
      bus.execute({ type: "rename-table-record", table: "params", from: "w", to });
      expect(state(doc), to).toBe(before);
    }
    expect(renameParamError(doc, "half", "t")).toBeNull(); // no curve reads it
  });

  it("leaves a curve's own t alone when a variable called t is renamed", () => {
    const { doc, bus } = drawing();
    bus.execute({ type: "put-param", name: "t", expression: "1" });
    bus.execute({ type: "rename-table-record", table: "params", from: "t", to: "turn" });
    expect((doc.get("s") as SplineEntity).equation).toMatchObject({ x: "w * t", y: "t" });
  });
});
