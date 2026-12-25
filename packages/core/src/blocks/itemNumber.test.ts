/**
 * D-05: a balloon that follows the parts list. If the number it shows is not
 * the one in the list's row for that part, the assembler picks the wrong part.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { DimensionEntity, Entity, InsertEntity } from "../entities";
import { layoutOf } from "../dimensions/resolve";
import { buildLeader } from "../dimensions/leaderOps";
import { entitiesToDxf2018 } from "../dxfw";
import { parseDxf } from "../dxf";
import "../kinds/builtin";
import { itemField, itemNumberOf, linkBalloon } from "./itemNumber";
import { partsListSpec, placeTableCommands, tableOf, updateTableCommand, withCell, type TableSpec } from "./table";
import type { BlockDefinition } from "./types";

const block = (name: string, attributes = false): BlockDefinition => ({
  name,
  basePoint: { x: 0, y: 0 },
  entities: [{ id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 }],
  attributeDefs: attributes ? [{ tag: "SIZE", prompt: "", default: "M6", at: { x: 0, y: 0 }, height: 2, rotation: 0 }] : [],
}) as unknown as BlockDefinition;
const insert = (id: string, name: string, x: number, attributes: Record<string, string> = {}): InsertEntity => ({ id, type: "insert", block: name, insert: { x, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes }) as InsertEntity;
const balloon = (id: string, x: number, text: string): DimensionEntity => buildLeader([{ x, y: 0 }, { x: x + 20, y: 20 }], { text, balloon: "circle" }, { id })!;

function setup(place = true) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const add = (entity: Entity) => bus.execute({ type: "add-entity", entity });
  for (const record of [block("BOLT", true), block("PLATE")]) bus.execute({ type: "put-table-record", table: "blocks", record });
  add(insert("plate", "PLATE", 0));
  add(insert("m6", "BOLT", 100));
  add(insert("m8", "BOLT", 200, { SIZE: "M8" }));
  if (place) for (const c of placeTableCommands(doc, partsListSpec(doc)!, { x: 0, y: 500 }).commands) bus.execute(c);
  const table = () => tableOf(doc.getRecord("blocks", "TABLE1") as BlockDefinition)!;
  const edit = (fn: (t: TableSpec) => TableSpec) => bus.execute(updateTableCommand(doc, "TABLE1", fn(table()))!);
  const shown = (e: DimensionEntity) => layoutOf(e, doc).text?.text;
  return { doc, bus, add, table, edit, shown };
}

describe("item numbers from the parts list", () => {
  it("tells apart instances of one block by their attributes", () => {
    const { doc, table } = setup();
    const row = (text: string) => table().rows.find((r) => r.includes(text))![0];
    expect(itemNumberOf(doc, "plate")).toBe(row("PLATE"));
    expect(itemNumberOf(doc, "m6")).toBe(row("M6"));
    expect(itemNumberOf(doc, "m8")).toBe(row("M8"));
    expect(new Set(["plate", "m6", "m8"].map((i) => itemNumberOf(doc, i))).size).toBe(3);
  });

  it("the balloon follows an edit of the list, and undo", () => {
    const { doc, bus, table, edit, shown } = setup();
    const b = balloon("b", 200, itemField("m8"));
    const before = shown(b);
    const row = table().rows.findIndex((r) => r.includes("M8"));
    edit((t) => withCell(t, row, 0, "10A"));
    expect(shown(b)).toBe("10A");
    bus.undo();
    expect(shown(b)).toBe(before);
    expect(doc.get("m8")).toBeDefined();
  });

  it("an extra column or a corrected cell does not unlink the only row of a block", () => {
    const { doc, edit, table } = setup();
    edit((t) => ({ ...t, headers: [...t.headers, "Note"], rows: t.rows.map((r) => [...r, "steel"]) }));
    expect(itemNumberOf(doc, "m6")).toBe(table().rows.find((r) => r.includes("M6"))![0]);
  });

  it("shows ? for a part the placed list lacks, a deleted part and a table", () => {
    const { doc, bus, add, edit, shown } = setup();
    edit((t) => ({ ...t, rows: t.rows.filter((r) => !r.includes("PLATE")) }));
    expect(shown(balloon("b", 0, itemField("plate")))).toBe("?");
    bus.execute({ type: "delete-entities", ids: ["m6"] });
    expect(shown(balloon("b", 0, itemField("m6")))).toBe("?");
    const table = doc.all().find((e) => e.type === "insert" && e.block === "TABLE1")!;
    expect(itemNumberOf(doc, table.id)).toBeNull();
    add(insert("m6", "BOLT", 100));
    expect(shown(balloon("b", 0, itemField("m6")))).not.toBe("?");
  });

  it("without a placed list, numbers as a new list would", () => {
    const { doc } = setup(false);
    const fresh = partsListSpec(doc)!;
    expect(itemNumberOf(doc, "m8")).toBe(fresh.rows.find((r) => r.includes("M8"))![0]);
  });

  it("a parts list does not list the tables of the drawing", () => {
    const { doc, table } = setup();
    expect(partsListSpec(doc)!.rows).toEqual(table().rows);
  });

  it("links a balloon to the block under its arrow, and only to a listed one", () => {
    const { doc } = setup();
    expect(linkBalloon(doc, balloon("b", 203, "1"))?.textOverride).toBe(itemField("m8"));
    expect(linkBalloon(doc, balloon("b", 300, "1"))).toBeNull();
    expect(linkBalloon(doc, { ...balloon("b", 200, "1"), balloon: undefined })).toBeNull();
  });

  it("DXF: other programs read the number, Sketchor keeps the link", () => {
    const { doc, add } = setup();
    add(balloon("b", 200, itemField("m8")));
    const n = itemNumberOf(doc, "m8")!;
    const out = entitiesToDxf2018(doc.all(), { blocks: doc.records("blocks") as BlockDefinition[] });
    expect(out).toMatch(new RegExp(`\n304\r?\n${n}\r?\n`));
    const back = parseDxf(out).entities.find((e) => e.type === "dimension") as DimensionEntity;
    expect(back.textOverride).toBe(itemField("m8"));
  });
});
