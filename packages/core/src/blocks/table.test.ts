/**
 * D-12: a parts list printed on a drawing is a contract - the quantities and part numbers must match the blocks
 * placed, every instance of a table must follow an edit, and a DXF round trip must not turn the table back into
 * dead lines and text. The table is a block, so these tests check the generated body (grid closes, texts sit in
 * their cells), the one-step place / edit commands and the cell data riding the SKETCHOR record.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { InsertEntity, LineEntity, TextEntity } from "../entities";
import "../kinds/builtin";
import { kindBounds } from "../kinds/registry";
import { insertContents } from "../kinds/insert";
import { makeInsert } from "./ops";
import {
  normalizeTable, partsListSpec, placeTableCommands, tableBody, tableColumnWidths, tableOf, updateTableCommand,
  withCell, withColumnAdded, withColumnRemoved, withRowAdded, withRowRemoved, type TableSpec,
} from "./table";
import type { BlockDefinition } from "./types";

const SPEC: TableSpec = { title: "Parts", headers: ["Item", "Name", "Qty"], rows: [["1", "Bolt M6", "4"], ["2", "Washer", "12"]], textHeight: 2.5 };

describe("table body", () => {
  it("draws a closed grid: outline, a line between rows, column lines under the title", () => {
    const body = tableBody(SPEC);
    const lines = body.filter((e): e is LineEntity => e.type === "line");
    const widths = tableColumnWidths(SPEC);
    const W = widths.reduce((a, b) => a + b, 0);
    const H = 4 * 5; // title + header + 2 rows, row height 2 x 2.5
    // 4 outline + 3 row separators + 2 column lines.
    expect(lines).toHaveLength(9);
    const xs = lines.flatMap((l) => [l.a.x, l.b.x]);
    const ys = lines.flatMap((l) => [l.a.y, l.b.y]);
    expect([Math.min(...xs), Math.max(...xs), Math.max(...ys), Math.min(...ys)]).toEqual([0, W, 0, -H]);
    // Column lines start under the title row.
    for (const l of lines.filter((l) => l.a.x === l.b.x && l.a.x > 0 && l.a.x < W)) expect(Math.max(l.a.y, l.b.y)).toBe(-5);
  });

  it("every text sits inside its cell; a numeric column is right-aligned, headers centred", () => {
    const body = tableBody(SPEC);
    const texts = body.filter((e): e is TextEntity => e.type === "text");
    expect(texts.map((t) => t.text)).toEqual(["Parts", "Item", "Name", "Qty", "1", "Bolt M6", "4", "2", "Washer", "12"]);
    const widths = tableColumnWidths(SPEC);
    const qty = texts.find((t) => t.text === "12")!;
    expect(qty.halign).toBe("right");
    expect(qty.at.x).toBeLessThan(widths[0]! + widths[1]! + widths[2]!);
    expect(qty.at.y).toBeCloseTo(-17.5, 9); // middle of the last row
    expect(texts.find((t) => t.text === "Name")!.halign).toBe("center");
    // Auto widths fit their longest text.
    expect(widths[1]).toBeGreaterThan(0.6 * 2.5 * "Bolt M6".length);
  });

  it("edits: cells, rows and columns keep every row as wide as the header", () => {
    let s = withCell(SPEC, 0, 1, "Bolt M8");
    s = withCell(s, -1, 2, "Count");
    s = withRowAdded(s, 1);
    s = withColumnAdded(s, "Material");
    expect(s.headers).toEqual(["Item", "Name", "Count", "Material"]);
    expect(s.rows.map((r) => r.length)).toEqual([4, 4, 4]);
    expect(s.rows[0]![1]).toBe("Bolt M8");
    s = withRowRemoved(withColumnRemoved(s, 0), 1);
    expect(s.headers).toEqual(["Name", "Count", "Material"]);
    expect(s.rows).toHaveLength(2);
  });

  it("stored data is normalised; anything that is not a table reads as none", () => {
    expect(normalizeTable({ headers: ["a", "b"], rows: [["1"], ["1", "2", "3"]], textHeight: -1 })).toEqual({ headers: ["a", "b", ""], rows: [["1", "", ""], ["1", "2", "3"]], textHeight: 2.5 });
    expect(tableOf(undefined)).toBeUndefined();
    expect(tableOf({ table: { headers: "x" } } as unknown as BlockDefinition)).toBeUndefined();
  });
});

describe("placing and editing", () => {
  const setup = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    return { doc, bus };
  };

  it("places the block and its insert as one undo step, top-left corner at the pick", () => {
    const { doc, bus } = setup();
    const placed = placeTableCommands(doc, SPEC, { x: 100, y: 50 });
    for (const c of placed.commands) bus.execute(c);
    expect(placed.name).toBe("TABLE1");
    const ins = doc.get(placed.id) as InsertEntity;
    const b = kindBounds(ins)!;
    expect(b.minX).toBeCloseTo(100, 9);
    expect(b.maxY).toBeCloseTo(50, 9);
    expect(b.minY).toBeCloseTo(30, 9);
    bus.undo();
    expect(doc.all()).toHaveLength(0);
    expect(doc.hasRecord("blocks", "TABLE1")).toBe(false);
    expect(placeTableCommands(doc, SPEC, { x: 0, y: 0 }).name).toBe("TABLE1");
  });

  it("an edit is one update-block and every instance shows it", () => {
    const { doc, bus } = setup();
    const placed = placeTableCommands(doc, SPEC, { x: 0, y: 0 });
    for (const c of placed.commands) bus.execute(c);
    bus.execute({ type: "add-entity", entity: makeInsert("copy", placed.name, { x: 200, y: 0 }) });
    bus.execute(updateTableCommand(doc, placed.name, withCell(SPEC, 1, 1, "Spring washer"))!);
    for (const id of [placed.id, "copy"]) {
      const shown = insertContents(doc.get(id) as InsertEntity).filter((e): e is TextEntity => e.type === "text").map((t) => t.text);
      expect(shown).toContain("Spring washer");
    }
    expect(tableOf(doc.getRecord("blocks", placed.name) as BlockDefinition)!.rows[1]![1]).toBe("Spring washer");
    bus.undo();
    expect(tableOf(doc.getRecord("blocks", placed.name) as BlockDefinition)!.rows[1]![1]).toBe("Washer");
    expect(updateTableCommand(doc, "NOPE", SPEC)).toBeNull();
  });

  it("the cell data survives an AC1032 round trip; the body is the plain-block fallback any reader sees", () => {
    const { doc, bus } = setup();
    const placed = placeTableCommands(doc, SPEC, { x: 0, y: 0 });
    for (const c of placed.commands) bus.execute(c);
    const text = entitiesToDxf2018(doc.all(), { blocks: doc.records("blocks") as BlockDefinition[] });
    const back = parseDxf(text);
    const def = back.blocks.find((d) => d.name === placed.name)!;
    expect(tableOf(def)).toEqual(normalizeTable(SPEC));
    expect(def.entities.filter((e) => e.type === "text")).toHaveLength(10);
  });
});

describe("parts list from attributes", () => {
  it("one numbered row per distinct block and values, with the quantity", () => {
    const doc = new SketchDocument();
    const def = (name: string): BlockDefinition => ({ name, basePoint: { x: 0, y: 0 }, entities: [], attributeDefs: [{ tag: "PART", at: { x: 0, y: 0 }, height: 2, rotation: 0, default: "" }], explodable: true, scaleUniformly: false });
    doc._putRecord("blocks", def("BOLT"));
    doc._putRecord("blocks", def("NUT"));
    const bus = new CommandBus(doc);
    const add = (id: string, block: string, part: string) => bus.execute({ type: "add-entity", entity: makeInsert(id, block, { x: 0, y: 0 }, { attributes: { PART: part } }) });
    add("a", "NUT", "M6");
    add("b", "BOLT", "M6x20");
    add("c", "BOLT", "M6x20");
    add("d", "BOLT", "M6x30");
    const spec = partsListSpec(doc)!;
    expect(spec.headers).toEqual(["Item", "Qty", "Block", "PART"]);
    expect(spec.rows).toEqual([["1", "2", "BOLT", "M6x20"], ["2", "1", "BOLT", "M6x30"], ["3", "1", "NUT", "M6"]]);
    expect(partsListSpec(new SketchDocument())).toBeNull();
  });
});
