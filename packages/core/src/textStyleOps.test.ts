import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { CommandBus, type Command } from "./commands";
import { SketchDocument } from "./document";
import type { Entity } from "./entities";
import { currentTextStyleFields, deleteTextStyleCommand, editTextStyleCommand, newTextStyleCommand, renameTextStyleCommand, textStyleList, textStyleUsage } from "./textStyleOps";

/**
 * D-01: a rename that misses a paragraph text or a dimension style silently drops it back to the default
 * lettering; deleting a style in use does the same to every note that named it.
 */
function setup() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const run = (c: Command | null) => {
    if (c) bus.execute(c);
    return !!c;
  };
  return { doc, bus, run };
}
const text = (id: string, style?: string): Entity => ({ id, type: "text", at: { x: 0, y: 0 }, text: "A", height: 3, rotation: 0, ...(style ? { style } : {}) });

describe("text style edits", () => {
  it("lists Standard first even without a record, and copies a base or preset", () => {
    const { doc, run } = setup();
    expect(textStyleList(doc).map((s) => s.name)).toEqual(["Standard"]);
    expect(run(newTextStyleCommand(doc, " Notes ", "ISO"))).toBe(true);
    expect(textStyleList(doc)[1]).toMatchObject({ name: "Notes", font: "shx:isocp", oblique: 15 });
  });

  it("refuses empty, duplicate and DXF-illegal names", () => {
    const { doc, run } = setup();
    run(newTextStyleCommand(doc, "A"));
    for (const bad of ["", "  ", "a", "standard", "x<y", "a/b"]) expect(newTextStyleCommand(doc, bad)).toBeNull();
  });

  it("edits one property, and nothing when the value is already there", () => {
    const { doc, run } = setup();
    expect(run(editTextStyleCommand(doc, "Standard", { widthFactor: 0.8 }))).toBe(true);
    expect(textStyleList(doc)[0].widthFactor).toBe(0.8);
    expect(editTextStyleCommand(doc, "Standard", { widthFactor: 0.8 })).toBeNull();
    expect(editTextStyleCommand(doc, "Standard", { widthFactor: -1 })).not.toBeNull(); // falls back to 1
    expect(editTextStyleCommand(doc, "Nope", { height: 1 })).toBeNull();
  });

  it("a rename carries texts, paragraph texts, dimension styles, blocks and the current setting; undo restores all", () => {
    const { doc, bus, run } = setup();
    run(newTextStyleCommand(doc, "Old"));
    bus.execute({ type: "set-settings", patch: { currentTextStyle: "Old" } });
    bus.execute({ type: "add-entity", entity: text("t", "Old") });
    bus.execute({ type: "add-entity", entity: { id: "m", type: "mtext", at: { x: 0, y: 0 }, width: 0, attachment: 1, text: "B", height: 3, rotation: 0, style: "Old" } });
    bus.execute({ type: "put-table-record", table: "dimStyles", record: { name: "D", textStyle: "Old" } });
    bus.execute({ type: "put-table-record", table: "blocks", record: { name: "B", basePoint: { x: 0, y: 0 }, entities: [text("b1", "Old")], attributeDefs: [{ tag: "T", textStyle: "Old" }] } });
    expect(textStyleUsage(doc, "Old")).toBe(5);
    const before = JSON.stringify(doc.toJSON());
    expect(run(renameTextStyleCommand(doc, "Old", "New"))).toBe(true);
    expect(textStyleUsage(doc, "New")).toBe(5);
    expect(textStyleUsage(doc, "Old")).toBe(0);
    expect(doc.settings.currentTextStyle).toBe("New");
    bus.undo();
    expect(textStyleUsage(doc, "Old")).toBe(5);
    expect(doc.settings.currentTextStyle).toBe("Old");
    expect(JSON.parse(JSON.stringify(doc.toJSON()))).toEqual(JSON.parse(before));
  });

  it("deletes only an unused style, never Standard", () => {
    const { doc, bus, run } = setup();
    run(newTextStyleCommand(doc, "X"));
    bus.execute({ type: "set-settings", patch: { currentTextStyle: "X" } });
    bus.execute({ type: "add-entity", entity: text("t", "X") });
    expect(deleteTextStyleCommand(doc, "X")).toBeNull();
    bus.execute({ type: "delete-entities", ids: ["t"] });
    expect(deleteTextStyleCommand(doc, "Standard")).toBeNull();
    expect(run(deleteTextStyleCommand(doc, "X"))).toBe(true);
    expect(doc.settings.currentTextStyle).toBe("Standard");
  });

  it("new text takes the current style and its fixed height", () => {
    const { doc, bus, run } = setup();
    expect(currentTextStyleFields(doc, 2.5)).toEqual({ height: 2.5 });
    run(newTextStyleCommand(doc, "Big"));
    run(editTextStyleCommand(doc, "Big", { height: 7 }));
    bus.execute({ type: "set-settings", patch: { currentTextStyle: "Big" } });
    expect(currentTextStyleFields(doc, 2.5)).toEqual({ height: 7, style: "Big" });
    bus.execute({ type: "set-settings", patch: { currentTextStyle: "Gone" } });
    expect(currentTextStyleFields(doc, 2.5)).toEqual({ height: 2.5 });
  });
});
