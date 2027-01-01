import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { Entity } from "./entities";
import { readSketchorFile, SKETCHOR_MESSAGES, writeSketchorFile } from "./sketchorFile";

/**
 * This is the one format that promises to lose nothing, and the one people will mail to each other: what was saved must come
 * back whole, and a broken or hostile file must give a message, not a dead canvas.
 */

function sample(): SketchDocument {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "add-entity", entity: { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 }, layer: "CUT", color: "#ff0000", linetype: "HIDDEN" } });
  bus.execute({ type: "add-entity", entity: { id: "c", type: "circle", center: { x: 5, y: 5 }, radius: 2, construction: true } });
  bus.execute({ type: "group-entities", groupId: "g", ids: ["l", "c"], name: "Pair" });
  bus.execute({ type: "add-constraint", constraint: { id: "h", type: "horizontal", entity: "l" } as never });
  bus.execute({ type: "put-param", name: "width", expression: "40 mm" });
  bus.execute({ type: "define-block", name: "B", basePoint: { x: 0, y: 0 }, ids: ["c"], insertId: "i" });
  return doc;
}

const read = (text: string): { doc: SketchDocument; warnings: string[] } => {
  const r = readSketchorFile(text);
  if ("error" in r) throw new Error(r.error);
  return r;
};
const file = (entities: unknown[], more: object = {}): string => JSON.stringify({ format: "sketchor", version: 3, entities, ...more });

describe(".sketchor files", () => {
  it("bring back everything, and the working unit", () => {
    const doc = sample();
    const { doc: back, warnings } = read(writeSketchorFile(doc, { app: "1.2.3", insUnits: 1 }));
    expect(warnings).toEqual([]);
    const { settings, ...rest } = back.toJSON();
    const { settings: before, ...was } = doc.toJSON();
    expect(rest).toEqual(was);
    expect(settings).toEqual({ ...before, insUnits: 1 });
  });

  it("are the same text when nothing changed", () => {
    const text = writeSketchorFile(sample());
    expect(writeSketchorFile(read(text).doc)).toBe(text);
  });

  it("open without the header, and with a byte order mark", () => {
    const plain = JSON.stringify(sample().toJSON());
    expect(read(`\uFEFF${plain}`).doc.all()).toHaveLength(sample().all().length);
  });

  it("say so when they come from a newer version, and keep tables they do not know", () => {
    const { doc, warnings } = read(file([], { version: 99, tables: { features: [{ name: "Extrude 1" }] } }));
    expect(warnings).toEqual([SKETCHOR_MESSAGES.newer]);
    expect(doc.toJSON().tables.features).toEqual([{ name: "Extrude 1" }]);
  });

  it("leave out damaged and unknown shapes, in blocks too, and keep the rest", () => {
    const good: Entity = { id: "ok", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } };
    const bad = [null, 7, {}, { id: "x", type: "warp" }, { id: "y", type: "line" }, { id: "z", type: "circle", center: { x: 0, y: 0 }, radius: null, points: 3 }];
    const { doc, warnings } = read(file([...bad, good], { groups: [null], constraints: [5], tables: { blocks: [{ name: "B", basePoint: { x: 0, y: 0 }, entities: [null, good] }] } }));
    expect(doc.get("ok")).toBeTruthy();
    expect(doc.get("y")).toBeUndefined();
    expect((doc.getRecord("blocks", "B") as unknown as { entities: Entity[] }).entities).toHaveLength(1);
    expect(warnings).toEqual([SKETCHOR_MESSAGES.dropped]);
  });

  it("do not make the app fetch a picture from an address", () => {
    const image = (id: string, dataUrl: string) => ({ id, type: "image", insert: { x: 0, y: 0 }, width: 1, height: 1, rotation: 0, dataUrl });
    const { doc, warnings } = read(file([image("far", "https://example.test/a.png"), image("near", "data:image/png;base64,AA==")]));
    expect(doc.all().map((e) => e.id)).toEqual(["near"]);
    expect(warnings).toEqual([SKETCHOR_MESSAGES.linked]);
  });

  it("give an error for anything that is not one", () => {
    const text = writeSketchorFile(sample());
    for (const bad of ["", "null", "[]", "42", "{}", "0\nSECTION", text.slice(0, text.length / 2), '{"format":"other","entities":[]}', '{"entities":{}}']) {
      expect(readSketchorFile(bad)).toEqual({ error: SKETCHOR_MESSAGES.unreadable });
    }
  });
});
