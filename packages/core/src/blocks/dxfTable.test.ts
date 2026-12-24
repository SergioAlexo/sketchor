/**
 * D-12: another CAD program's table (a bill of materials) must open as a table whose cells can be read and edited, with
 * the same rows, merged cells and text sizes. A cell put in the wrong column, or a table that opens as nothing, orders
 * the wrong parts. Records follow the DXF reference's group layout; the files are built here, not taken from AutoCAD.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { InsertEntity, LineEntity, TextEntity } from "../entities";
import { importCommands } from "../importDocument";
import { insertContents } from "../kinds/insert";
import { withBlocks } from "./context";
import { tableBody, tableOf, withRowAdded, withRowRemoved, type TableSpec } from "./table";

type V = string | number;
const pairs = (...p: V[]) => p.join("\n") + "\n";

interface Cell {
  text?: string;
  /** Span, columns x rows. */
  span?: [number, number];
  /** Extra groups before the content (140 text height, 170 alignment...). */
  over?: V[];
  type?: number;
}

/** One cell as AutoCAD 2007+ writes it (typed value with its own 140 / 1 / 302) or as 2004 did. */
function cell(c: Cell, modern: boolean): string {
  const [w, h] = c.span ?? [1, 1];
  const head = pairs(171, c.type ?? 1, 172, 0, 173, c.span ? 1 : 0, 174, 0, 175, w, 176, h, 91, 0, 178, 0, 145, 0, ...(c.over ?? []));
  if (!modern) return head + pairs(1, c.text ?? "");
  return head + pairs(92, 0, 301, "CELL_VALUE", 93, 6, 90, 4, 140, 99, 1, c.text ?? "", 94, 0, 300, "", 302, c.text ?? "", 304, "ACVALUE_END");
}

interface Opts {
  modern?: boolean;
  insUnits?: number;
  head?: V[];
  heights?: number[];
  widths?: number[];
  body?: string;
  style?: string;
  extra?: string;
}

function table(cells: Cell[][], o: Opts = {}): string {
  const heights = o.heights ?? cells.map(() => 8);
  const widths = o.widths ?? cells[0].map(() => 30);
  return (
    pairs(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, o.insUnits ?? 4, 0, "ENDSEC") +
    pairs(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 8, 0, 2, "*T1", 70, 1, 10, 0, 20, 0) +
    (o.body ?? pairs(0, "LINE", 8, 0, 10, 0, 20, 0, 11, 60, 21, 0)) +
    pairs(0, "ENDBLK", 8, 0, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES") +
    pairs(0, "ACAD_TABLE", 5, "2F", 100, "AcDbEntity", 8, "Notes", 100, "AcDbBlockReference", 2, "*T1", 10, 100, 20, 200, 30, 0) +
    pairs(100, "AcDbTable", 280, 0, 342, "AA", 343, "BB", 11, 1, 21, 0, 31, 0, 90, 22, 91, cells.length, 92, cells[0].length, 93, 0, 94, 0, 95, 0, 96, 0) +
    heights.map((h) => pairs(141, h)).join("") +
    widths.map((w) => pairs(142, w)).join("") +
    (o.head ? pairs(...o.head) : "") +
    cells.flat().map((c) => cell(c, o.modern ?? true)).join("") +
    (o.extra ?? "") +
    pairs(0, "ENDSEC", 0, "SECTION", 2, "OBJECTS") +
    (o.style ?? "") +
    pairs(0, "ENDSEC", 0, "EOF")
  );
}

const T = (text: string, extra: Omit<Cell, "text"> = {}): Cell => ({ text, ...extra });
const BOM: Cell[][] = [
  [T("PARTS LIST", { span: [3, 1], over: [140, 5] }), T(""), T("")],
  [T("ITEM"), T("NAME"), T("QTY")],
  [T("1", { over: [170, 5] }), T("{\\fArial|b1;Bolt} M6", { over: [170, 4] }), T("4", { over: [170, 6] })],
  [T("2"), T("Washer\\Pzinc"), T("12")],
];
const STYLE = pairs(0, "TABLESTYLE", 5, "AA", 100, "AcDbTableStyle", 280, 0, 3, "Standard", 70, 0, 71, 0, 40, 1.5, 41, 1.5, 7, "Standard", 140, 2.5, 170, 2, 7, "Standard", 140, 6, 170, 5, 7, "Standard", 140, 3.5, 170, 5);

const read = (text: string) => {
  const r = parseDxf(text);
  const ins = r.entities.find((e): e is InsertEntity => e.type === "insert");
  const def = r.blocks.find((b) => b.name === ins?.block);
  return { r, ins, def, spec: tableOf(def)! };
};
const texts = (spec: TableSpec) => tableBody(spec).filter((e): e is TextEntity => e.type === "text");

describe("ACAD_TABLE", () => {
  for (const modern of [true, false]) {
    it(`comes in as a table block, cell by cell (${modern ? "2007 and later" : "2004"} layout)`, () => {
      const { r, ins, spec } = read(table(BOM, { modern, style: STYLE, heights: [12, 9, 8, 14] }));
      expect(ins).toMatchObject({ block: "TABLE1", insert: { x: 100, y: 200 }, layer: "Notes" });
      expect(ins!.rotation).toBe(0);
      expect(spec).toMatchObject({ title: "PARTS LIST", headers: ["ITEM", "NAME", "QTY"], rows: [["1", "Bolt M6", "4"], ["2", "Washer\nzinc", "12"]] });
      expect(spec.colWidths).toEqual([30, 30, 30]);
      // Cell override, then the TABLESTYLE's title / header / data heights.
      expect([spec.titleTextHeight, spec.rowTextHeights, spec.textHeight]).toEqual([5, [3.5, 2.5, 2.5], 2.5]);
      expect([spec.titleHeight, spec.rowHeights]).toEqual([12, [9, 8, 14]]);
      expect(spec.align).toEqual(["center", "left", "right"]);
      expect(r.foreign).toEqual([]);
      expect(r.warnings).toEqual([]);
      expect(r.report.skipped).toEqual([]);
    });
  }

  it("draws every text inside its own row, two-line cells as two texts", () => {
    const { r, ins, spec } = read(table(BOM, { style: STYLE, heights: [12, 9, 8, 14] }));
    const at = (s: string) => texts(spec).find((t) => t.text === s)!.at.y;
    expect([at("PARTS LIST"), at("NAME"), at("Bolt M6")]).toEqual([-6, -16.5, -25]);
    expect(at("Washer")).toBeGreaterThan(-36);
    expect(at("zinc")).toBeLessThan(-36);
    expect(at("zinc")).toBeGreaterThan(-43);
    const host = { getRecord: (_t: string, n: string) => r.blocks.find((b) => b.name === n), tablesRevision: 1 };
    withBlocks(host as never, () => expect(insertContents(ins!).length).toBeGreaterThan(10));
  });

  it("keeps merged cells: across, down and both", () => {
    const { spec } = read(table([
      [T("A"), T("B"), T("C")],
      [T("wide", { span: [2, 1] }), T(""), T("tall", { span: [1, 2] })],
      [T("x"), T("y"), T("hidden")],
      [T("big", { span: [2, 2] }), T(""), T("p")],
      [T(""), T(""), T("q")],
    ]));
    expect(spec.title).toBeUndefined();
    expect(spec.headers).toEqual(["A", "B", "C"]);
    expect(spec.merges).toEqual([{ row: 0, col: 0, rows: 1, cols: 2 }, { row: 0, col: 2, rows: 2, cols: 1 }, { row: 2, col: 0, rows: 2, cols: 2 }]);
    expect(spec.rows[0]).toEqual(["wide", "", "tall"]);
    expect(spec.rows[1]).toEqual(["x", "y", ""]);
    // No grid line runs through the merged 2 x 2 block.
    const lines = tableBody(spec).filter((e): e is LineEntity => e.type === "line");
    expect(lines.some((l) => l.a.x === 30 && l.b.x === 30 && Math.min(l.a.y, l.b.y) < -25)).toBe(false);
  });

  it("without cell heights or a TABLESTYLE, takes the text heights the table's own block draws", () => {
    const body = pairs(0, "MTEXT", 8, 0, 10, 5, 20, -4, 40, 4, 71, 5, 1, "A") + pairs(0, "MTEXT", 8, 0, 10, 5, 20, -12, 40, 3, 71, 5, 1, "1");
    const { spec } = read(table([[T("A"), T("B")], [T("1"), T("2")]], { body }));
    expect([spec.rowTextHeights, spec.textHeight]).toEqual([[4, 3], 3]);
  });

  it("wraps a long text to its column when the row has the room, and leaves it alone when not", () => {
    const long = "stainless steel socket head screw";
    const cells = [[T("A"), T("B")], [T(long, { over: [140, 2.5] }), T("2", { over: [140, 2.5] })]];
    expect(read(table(cells, { heights: [8, 20] })).spec.rows[0][0].split("\n").length).toBeGreaterThan(1);
    expect(read(table(cells, { heights: [8, 6] })).spec.rows[0][0]).toBe(long);
  });

  it("an inch table comes in at its real size, turned as in the file", () => {
    const text = table([[T("A"), T("B")], [T("1"), T("2")]], { insUnits: 1, heights: [0.5, 0.5], widths: [1, 2], style: STYLE.replace("\n140\n2.5\n", "\n140\n0.1\n") }).replace("\n11\n1\n21\n0\n31\n0\n90\n22", "\n11\n0\n21\n1\n31\n0\n90\n22");
    const { ins, spec } = read(text);
    expect(ins!.insert.x).toBeCloseTo(2540, 6);
    expect(ins!.scale).toEqual({ x: 1, y: 1 });
    expect(ins!.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(spec.colWidths![1]).toBeCloseTo(50.8, 9);
    expect(spec.rowHeight).toBeCloseTo(12.7, 9);
    expect(spec.textHeight).toBeCloseTo(2.54, 9);
  });

  it("survives a save and re-open unchanged", () => {
    const { r, spec } = read(table(BOM, { style: STYLE, heights: [12, 9, 8, 14] }));
    const again = parseDxf(entitiesToDxf2018(r.entities, { insUnits: 1, scale: 1 / 25.4, blocks: r.blocks }));
    expect(tableOf(again.blocks.find((b) => b.name === "TABLE1"))).toEqual(spec);
    expect(again.entities).toHaveLength(1);
  });

  it("two tables get two blocks, clear of the file's own TABLE1; adding to a drawing that has one keeps both apart", () => {
    const one = table([[T("A"), T("B")], [T("1"), T("2")]]);
    const entity = one.slice(one.indexOf("0\nACAD_TABLE"), one.indexOf("0\nENDSEC\n0\nSECTION\n2\nOBJECTS"));
    const two = one.replace(entity, entity + entity.replace(/\n1\n2\n/g, "\n1\nother\n").replace("302\n2\n", "302\nother\n")).replace("0\nENDSEC\n0\nSECTION\n2\nENTITIES", "0\nBLOCK\n8\n0\n2\nTABLE1\n10\n0\n20\n0\n0\nCIRCLE\n8\n0\n10\n0\n20\n0\n40\n1\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES");
    const r = parseDxf(two);
    expect(r.entities.map((e) => (e as InsertEntity).block)).toEqual(["TABLE2", "TABLE3"]);

    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const first = parseDxf(one);
    bus.execute({ type: "batch", commands: importCommands(doc, first.entities, true, first.blocks).commands });
    const second = parseDxf(one.replace("302\n1\n", "302\n77\n"));
    bus.execute({ type: "batch", commands: importCommands(doc, second.entities, false, second.blocks).commands });
    const cells = doc.all().map((e) => tableOf(doc.getRecord("blocks", (e as InsertEntity).block) as never)!.rows[0][0]);
    expect(cells.sort()).toEqual(["1", "77"]);
  });

  it("falls back to what the block draws when the cells are unusable", () => {
    const usable = [[T("A"), T("B")], [T("1"), T("2")]];
    const cases: Record<string, string> = {
      "block cell": table([[T("A"), T("B")], [T("1"), { type: 2 }]]),
      "growing upwards": table(usable, { head: [70, 1] }),
      "missing cells": table(usable).replace("\n91\n2\n92\n2\n", "\n91\n3\n92\n2\n"),
      "bad height": table(usable, { heights: [8, NaN] }),
      "no cells": table(usable).replace(/171\n1\n[\s\S]*?(?=0\nENDSEC\n0\nSECTION\n2\nOBJECTS)/, ""),
    };
    for (const [label, text] of Object.entries(cases)) {
      const r = parseDxf(text);
      expect(r.entities.map((e) => e.type), label).toEqual(["line"]);
      expect((r.entities[0] as LineEntity).a, label).toEqual({ x: 100, y: 200 });
      expect(r.warnings.join(), label).toContain("cells could not be read");
      expect(r.foreign, label).toEqual([]);
    }
  });

  it("with neither cells nor a block it is kept for the next save", () => {
    const r = parseDxf(table([[T("A"), { type: 2 }]]).replace("2\n*T1\n70\n1", "2\n*T9\n70\n1"));
    expect(r.entities).toEqual([]);
    expect(r.foreign.map((f) => f.type)).toEqual(["ACAD_TABLE"]);
    expect(r.report.skipped).toEqual([{ type: "ACAD_TABLE", count: 1 }]);
  });

  it("a thumbnail gets plain geometry either way", () => {
    const text = table(BOM);
    expect(parseDxf(text, { blocks: "explode" }).entities.map((e) => e.type)).toEqual(["line"]);
    const noBlock = parseDxf(text.replace("2\n*T1\n70\n1", "2\n*T9\n70\n1"), { blocks: "explode" });
    expect(noBlock.entities.some((e) => e.type === "text")).toBe(true);
    expect(noBlock.entities.some((e) => e.type === "insert")).toBe(false);
  });

  it("truncated at any point, it never throws, and huge counts do not hang", () => {
    const text = table(BOM, { style: STYLE });
    for (let i = 0; i < text.length; i += 97) expect(() => parseDxf(text.slice(0, i))).not.toThrow();
    expect(() => parseDxf(text.replace("\n91\n4\n92\n3\n", "\n91\n999999999\n92\n999999999\n"))).not.toThrow();
  });
});

describe("rows of different heights", () => {
  const SPEC: TableSpec = { headers: ["A", "B"], rows: [["1", "2"], ["3", "4"]], textHeight: 2.5, rowHeight: 6, rowHeights: [10, 6, 8], rowTextHeights: [4, 2.5, 3] };
  const heightsOf = (s: TableSpec) => [s.rowHeights, s.rowTextHeights];

  it("adding a row copies the one above, removing takes its heights along", () => {
    expect(heightsOf(withRowAdded(SPEC))).toEqual([[10, 6, 8, 8], [4, 2.5, 3, 3]]);
    expect(heightsOf(withRowAdded(SPEC, 0))).toEqual([[10, 6, 6, 8], [4, 2.5, 2.5, 3]]);
    expect(heightsOf(withRowRemoved(SPEC, 0))).toEqual([[10, 8], [4, 3]]);
  });
});
