/**
 * SK-12: activating a size must move the geometry to that size in one undo
 * step, and the table has to survive saving.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { activateConfiguration, captureConfiguration, configurations, matchesConfiguration } from "./configurations";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import type { DimensionEntity, LineEntity } from "./entities";

const run = (bus: CommandBus, commands: Parameters<CommandBus["execute"]>[0][]) => bus.execute({ type: "batch", commands });

describe("configurations", () => {
  it("re-drives a dimensioned line in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const line: LineEntity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 } };
    bus.execute({ type: "add-entity", entity: line });
    bus.execute({ type: "add-constraint", constraint: { id: "f", type: "horizontal", entityId: "l" } });
    bus.execute({ type: "put-param", name: "w", expression: "40" });
    const dim = {
      id: "d",
      type: "dimension",
      kind: "aligned",
      defPoints: [line.a, line.b, { x: 20, y: 10 }],
      refs: [{ entityId: "l", point: "a" }, { entityId: "l", point: "b" }],
      driving: true,
      value: 40,
      expression: "w",
    } as unknown as DimensionEntity;
    bus.execute({ type: "add-entity", entity: dim });
    const length = () => {
      const l = doc.get("l") as LineEntity;
      return Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
    };
    run(bus, captureConfiguration(doc, "small"));
    bus.execute({ type: "put-param", name: "w", expression: "80" });
    run(bus, captureConfiguration(doc, "large"));
    expect(matchesConfiguration(doc, "large")).toBe(true);
    expect(matchesConfiguration(doc, "small")).toBe(false);

    const r = activateConfiguration(doc, "small");
    run(bus, "commands" in r ? r.commands : []);
    expect(length()).toBeCloseTo(40, 6);
    bus.undo();
    expect(length()).toBeCloseTo(80, 6);
  });

  it("refuses an unknown row or one whose expressions no longer resolve", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-param", name: "w", expression: "1" });
    bus.execute({ type: "put-table-record", table: "configurations", record: { name: "bad", values: { w: "nothing + 1" } } });
    expect(activateConfiguration(doc, "bad")).toHaveProperty("error");
    expect(activateConfiguration(doc, "none")).toHaveProperty("error");
  });

  it("survives the native and DXF round trips", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-param", name: "w", expression: "5" });
    run(bus, captureConfiguration(doc, "one"));
    const native = SketchDocument.fromJSON(doc.toJSON());
    expect(configurations(native)).toEqual(configurations(doc));
    const dxf = entitiesToDxf2018([], { params: doc.records("params"), configurations: configurations(doc) });
    expect(parseDxf(dxf).configurations).toEqual(configurations(doc));
  });
});
