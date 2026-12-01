import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { Entity, InsertEntity } from "../entities";
import { splitAttributeTexts } from "./attributeTexts";
import { attributeTexts, getBlock } from "./evaluate";

/** A title block drawn with <TAG> placeholders must become fill-in fields; ordinary notes must stay notes. */
const text = (id: string, content: string, extra: object = {}): Entity => ({ id, type: "text", at: { x: 1, y: 2 }, text: content, height: 3, rotation: 0, ...extra }) as Entity;

describe("attributes from texts", () => {
  it("takes <TAG> and <TAG=default>, upper-cased, and leaves everything else", () => {
    const r = splitAttributeTexts([text("a", "<part>"), text("b", " <REV = B2 > "), text("c", "<part>"), text("d", "see <part>"), text("e", "<two words>"), text("f", "<>")]);
    expect(r.attributeDefs.map((a) => [a.tag, a.default])).toEqual([["PART", undefined], ["REV", "B2"]]);
    expect(r.entities.map((e) => e.id)).toEqual(["c", "d", "e", "f"]);
    expect(r.attributeDefs[0]).toMatchObject({ at: { x: 1, y: 2 }, height: 3 });
  });

  it("places a centred text's attribute at its lower left and keeps its style", () => {
    const [a] = splitAttributeTexts([text("a", "<N>", { halign: "center", style: "ISO" })]).attributeDefs;
    expect(a.at.x).toBeLessThan(1);
    expect(a.textStyle).toBe("ISO");
  });

  it("define-block converts them, the instance shows the defaults, and one undo restores the texts", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: text("t", "<NO=42>") });
    bus.execute({ type: "add-entity", entity: { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } } });
    bus.execute({ type: "define-block", name: "TB", basePoint: { x: 0, y: 0 }, ids: ["t", "l"], insertId: "i", attributeTexts: true });
    const def = getBlock(doc, "TB")!;
    expect(def.entities.map((e) => e.id)).toEqual(["l"]);
    expect(def.attributeDefs).toHaveLength(1);
    let n = 0;
    expect(attributeTexts(doc, doc.get("i") as InsertEntity, () => `x${n++}`).map((e) => (e.type === "text" ? e.text : ""))).toEqual(["42"]);
    bus.undo();
    expect(doc.all().map((e) => e.id).sort()).toEqual(["l", "t"]);
    expect(getBlock(doc, "TB")).toBeUndefined();
  });

  it("without the flag the texts stay in the block", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: text("t", "<NO>") });
    bus.execute({ type: "define-block", name: "B", basePoint: { x: 0, y: 0 }, ids: ["t"], insertId: "i" });
    expect(getBlock(doc, "B")!.attributeDefs).toEqual([]);
  });
});
