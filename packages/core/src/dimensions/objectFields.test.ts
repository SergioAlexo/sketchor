/**
 * DR-02: an area quoted from a stale label is a wrong quote.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { pasteCommands } from "../clipboard";
import type { DimensionEntity, Entity } from "../entities";
import { explodeDimensions } from "./explode";
import { expandObjectFields, measureLabels } from "./objectFields";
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
