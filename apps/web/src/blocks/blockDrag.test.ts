/**
 * B-06: a drop that overwrites the drawing's own block of the same name would silently change every instance of it,
 * and a drop that takes two undo steps leaves an orphan definition behind.
 */
import { CommandBus, SketchDocument, getBlock, type BlockDefinition, type InsertEntity, type LibraryEntry } from "@sketchor/core";
import { afterEach, describe, expect, it } from "vitest";
import { BLOCK_DRAG_TYPE, dropBlockCommand, endBlockDrag, isBlockDrag, startBlockDrag } from "./blockDrag";

const def = (name: string, x: number): BlockDefinition => ({ name, basePoint: { x: 0, y: 0 }, entities: [{ id: "l", type: "line", a: { x: 0, y: 0 }, b: { x, y: 0 } }], attributeDefs: [], explodable: true, scaleUniformly: false });
const entry: LibraryEntry = { def: def("BOLT", 10), deps: [] };
const transfer = { setData: () => undefined, effectAllowed: "none" as DataTransfer["effectAllowed"] };

describe("block drag and drop", () => {
  afterEach(endBlockDrag);

  it("imports a library block and places it in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    startBlockDrag(transfer, { name: "BOLT", entry });
    const drop = dropBlockCommand(doc, { x: 3, y: 4 }, { layer: "Cut" })!;
    bus.execute(drop.command);
    expect(doc.get(drop.insertId) as InsertEntity).toMatchObject({ block: "BOLT", insert: { x: 3, y: 4 }, layer: "Cut" });
    bus.undo();
    expect(doc.all()).toEqual([]);
    expect(getBlock(doc, "BOLT")).toBeUndefined();
  });

  it("keeps the drawing's own block of that name", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "blocks", record: def("BOLT", 99) });
    startBlockDrag(transfer, { name: "BOLT", entry });
    bus.execute(dropBlockCommand(doc, { x: 0, y: 0 }, {})!.command);
    expect(getBlock(doc, "BOLT")!.entities[0]).toMatchObject({ b: { x: 99, y: 0 } });
  });

  it("does nothing without a drag, or for a block deleted mid-drag", () => {
    const doc = new SketchDocument();
    expect(dropBlockCommand(doc, { x: 0, y: 0 }, {})).toBeNull();
    startBlockDrag(transfer, { name: "GONE" });
    expect(dropBlockCommand(doc, { x: 0, y: 0 }, {})).toBeNull();
  });

  it("recognises only its own drags", () => {
    expect(isBlockDrag({ types: [BLOCK_DRAG_TYPE] })).toBe(true);
    expect(isBlockDrag({ types: ["Files"] })).toBe(false);
    expect(isBlockDrag(null)).toBe(false);
  });
});
