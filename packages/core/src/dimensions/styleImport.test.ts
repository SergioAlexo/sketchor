/**
 * D-03 import of dimension styles from another drawing. An office keeps its
 * ISO / company styles in a template DXF; importing must bring the new ones
 * with every variable intact and never silently replace a style the drawing
 * already defines (its dimensions would all change).
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import "../kinds/builtin";
import { DIM_STYLE_PRESETS, dimStyleOf, dimStyleRecord } from "./style";
import { importStylesFromFile, stylesFromFile } from "./styleFile";
import { importStylesCommand } from "./styleOps";

describe("importStylesCommand", () => {
  it("brings in the template's styles from a DXF with their variables, skipping names already here", () => {
    const company = { ...dimStyleRecord({ ...dimStyleOf(undefined), textHeight: 3.5, arrowSize: 2.5, decimals: 1 }), name: "COMPANY" };
    const iso = dimStyleRecord(DIM_STYLE_PRESETS.find((p) => p.name.startsWith("ISO"))!);
    const template = parseDxf(entitiesToDxf2018([], { dimStyles: [company, iso] })).dimStyles;
    expect(template.map((s) => s.name)).toEqual(expect.arrayContaining(["COMPANY", iso.name]));

    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "dimStyles", record: { ...iso, textHeight: 9 } });
    const r = importStylesCommand(doc.records("dimStyles"), template);
    expect(r.added).toEqual(["COMPANY"]);
    expect(r.skipped).toContain(iso.name);
    bus.execute(r.command!);
    expect(dimStyleOf(doc.getRecord("dimStyles", "COMPANY")).textHeight).toBeCloseTo(3.5, 6);
    expect(dimStyleOf(doc.getRecord("dimStyles", "COMPANY")).decimals).toBe(1);
    // The drawing's own style of the same name is untouched.
    expect(dimStyleOf(doc.getRecord("dimStyles", iso.name)).textHeight).toBe(9);
    // One undo removes the whole import.
    bus.undo();
    expect(doc.hasRecord("dimStyles", "COMPANY")).toBe(false);
  });

  it("nothing new = no command; Standard and blank names are never imported", () => {
    expect(importStylesCommand([], [{ name: "Standard" }, { name: " " }]).command).toBeNull();
    expect(importStylesCommand([{ name: "A" }], [{ name: "a" }]).command).toBeNull();
    expect(importStylesCommand([], [{ name: "B" }, { name: "b" }]).added).toEqual(["B"]);
  });
});

describe("importStylesFromFile", () => {
  const source = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const put = (table: string, record: { name: string }) => bus.execute({ type: "put-table-record", table, record });
    const block = (name: string, entities: object[]) => ({ name, basePoint: { x: 0, y: 0 }, attributeDefs: [], explodable: true, scaleUniformly: false, entities });
    put("textStyles", { name: "Notes", font: "ttf:Georgia" } as { name: string });
    put("textStyles", { name: "Unused", font: "ttf:Georgia" } as { name: string });
    put("blocks", block("PART", [{ id: "a", type: "line", a: { x: 0, y: 0 }, b: { x: -1, y: 0.5 } }]));
    put("blocks", block("HEAD", [{ id: "i", type: "insert", block: "PART", insert: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: {} }]));
    put("dimStyles", { ...dimStyleRecord(dimStyleOf(undefined)), name: "COMPANY", textStyle: "Notes", children: { radial: { arrowBlock: "HEAD" } } } as { name: string });
    return doc;
  };
  const bytes = (s: string) => new TextEncoder().encode(s);

  it.each(["office.sketchor", "office.dxf"])("brings a style with its text style and arrow block from %s, in one undo step", (name) => {
    const from = source();
    const text = name.endsWith("dxf")
      ? entitiesToDxf2018([], { dimStyles: from.records("dimStyles"), textStyles: from.records("textStyles") as never, blocks: from.records("blocks") as never })
      : JSON.stringify(from.toJSON());
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const r = importStylesFromFile(doc, stylesFromFile(name, bytes(text)));
    expect(r.added).toEqual(["COMPANY"]);
    bus.execute(r.command!);
    expect(doc.records("textStyles").map((s) => s.name)).toEqual(["Notes"]);
    expect(doc.records("blocks").map((s) => s.name).sort()).toEqual(["HEAD", "PART"]);
    expect(dimStyleOf(doc.getRecord("dimStyles", "COMPANY"), undefined, "radial").arrowBlock).toBe("HEAD");
    bus.undo();
    expect([doc.records("dimStyles"), doc.records("blocks"), doc.records("textStyles")].flat()).toEqual([]);
  });

  it("keeps the drawing's own text style, and refuses a file that is no drawing", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "textStyles", record: { name: "Notes", font: "ttf:Arial" } });
    bus.execute(importStylesFromFile(doc, stylesFromFile("a.sketchor", bytes(JSON.stringify(source().toJSON())))).command!);
    expect(doc.getRecord("textStyles", "Notes")!.font).toBe("ttf:Arial");
    expect(() => stylesFromFile("a.sketchor", bytes("{"))).toThrow();
    expect(importStylesFromFile(doc, stylesFromFile("a.dxf", bytes("")))).toEqual({ command: null, added: [], skipped: [] });
  });
});
