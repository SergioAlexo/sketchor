/**
 * DR-02: an area quoted from a stale label is a wrong quote.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { pasteCommands } from "../clipboard";
import type { DimensionEntity, Entity } from "../entities";
import { explodeDimensions } from "./explode";
import { entitiesToDxf } from "../dxfExport";
import { entitiesToDxf2018 } from "../dxfw";
import { parseDxf } from "../dxf";
import { entitiesToSvgDocument } from "../svg";
import { expandObjectFields, fieldUnitFor, measureLabels } from "./objectFields";
import { layoutOf } from "./resolve";

const circle: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
const line: Entity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 30, y: 40 } };

describe("object fields", () => {
  it("reads area, length and radius, and shows ? for what is not there", () => {
    const find = (id: string) => [circle, line].find((e) => e.id === id);
    expect(expandObjectFields("{{obj:c.area}} / {{obj:l.length}} / {{obj:c.radius}} / {{obj:l.area}} / {{obj:gone.area}}", find)).toBe("314.16 / 50 / 10 / ? / ?");
  });

  it("follows the copy when label and shape are pasted together", () => {
    const [label] = measureLabels([circle]);
    const { commands, ids } = pasteCommands({ entities: [circle, label], groups: [] }, { x: 5, y: 5 });
    const pasted = commands.flatMap((c) => (c.type === "add-entity" ? [c.entity] : []));
    expect((pasted[1] as DimensionEntity).textOverride).toBe(`A = {{obj:${ids[0]}.area}} mm²`);
  });

  it("keeps an area label current as the shape changes, on screen and in exports", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: circle });
    const [label] = measureLabels([circle]);
    bus.execute({ type: "add-entity", entity: label });
    const shown = () => layoutOf(label, doc).lines.length;
    const before = JSON.stringify(layoutOf(label, doc).text) + shown();
    bus.execute({ type: "update-entity", entity: { ...circle, radius: 100 } as Entity });
    expect(JSON.stringify(layoutOf(label, doc).text) + shown()).not.toBe(before);
    expect(JSON.stringify(explodeDimensions([label], doc))).not.toContain("{{obj:");
  });
});

describe("object fields in TEXT and MTEXT", () => {
  const build = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: circle });
    bus.execute({ type: "add-entity", entity: { id: "t", type: "text", at: { x: 0, y: 50 }, height: 5, rotation: 0, text: "A {{obj:c.area}}" } as Entity });
    bus.execute({ type: "add-entity", entity: { id: "m", type: "mtext", at: { x: 0, y: 80 }, height: 5, width: 0, attachment: 1, rotation: 0, text: "R = {{obj:c.radius}}" } as Entity });
    return { doc, bus };
  };

  it("converts to the unit named after the colon", () => {
    const find = () => circle;
    expect(expandObjectFields("{{obj:c.radius:cm}} {{obj:c.area:cm}} {{obj:c.radius:in}}", find)).toBe("1 3.14 0.39");
  });

  it("writes the current value to DXF and SVG, and keeps the field through a DXF round trip", () => {
    const { doc, bus } = build();
    bus.execute({ type: "update-entity", entity: { ...circle, radius: 20 } as Entity });
    for (const dxf of [entitiesToDxf(explodeDimensions(doc.all(), doc)), entitiesToDxf2018(doc.all())]) {
      expect(dxf).toContain("A 1256.64");
      expect(dxf).toContain("20");
      expect(dxf).not.toContain("1\n{{obj:");
    }
    expect(entitiesToSvgDocument(doc.all())).toContain("A 1256.64");
    const back = parseDxf(entitiesToDxf2018(doc.all())).entities;
    expect(back.find((e) => e.type === "text")).toMatchObject({ text: "A {{obj:c.area}}" });
    expect(back.find((e) => e.type === "mtext")).toMatchObject({ text: "R = {{obj:c.radius}}" });
    expect(back.find((e) => e.type === "circle")?.id).toBe("c");
  });

  it("labels in the drawing's unit", () => {
    const [label] = measureLabels([circle], undefined, fieldUnitFor(4));
    expect((label as DimensionEntity).textOverride).toBe("A = {{obj:c.area}} mm²");
    expect((measureLabels([circle], undefined, fieldUnitFor(1))[0] as DimensionEntity).textOverride).toBe("A = {{obj:c.area:in}} in²");
  });

  it("keeps a leader label live through a DXF round trip", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: circle });
    bus.execute({ type: "add-entity", entity: measureLabels([circle])[0] });
    const back = parseDxf(entitiesToDxf2018(doc.all())).entities.find((e) => e.type === "dimension");
    expect((back as DimensionEntity).textOverride).toBe("A = {{obj:c.area}} mm²");
  });
});
