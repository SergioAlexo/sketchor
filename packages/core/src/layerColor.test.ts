/**
 * X-04 layer colour and the DXF LAYER table. Most CAD drawings colour by
 * layer (walls red, dimensions green); opened without the layer table every
 * entity came in the same automatic colour, hidden layers came back visible
 * and locked ones editable. On save the table must carry the same state back.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf } from "./dxfExport";
import { entitiesToDxf2018 } from "./dxfw";
import type { LineEntity } from "./entities";
import "./kinds/builtin";
import { layerRecordWith, resolveColor, withByLayerStyle } from "./layerTable";
import type { LayerRecord } from "./tables";

const line = (id: string, layer: string, color?: string): LineEntity => ({ id, type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, layer, ...(color ? { color } : {}) });

describe("layer colour", () => {
  it("BYLAYER entities take the layer's colour; their own colour wins; no layer colour = automatic", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "layers", record: layerRecordWith(doc, "Walls", { color: "#ff0000" }) });
    const [a, b, c] = [line("a", "Walls"), line("b", "Walls", "#00ff00"), line("c", "Other")];
    expect(resolveColor(doc, a)).toBe("#ff0000");
    expect(resolveColor(doc, b)).toBe("#00ff00");
    expect(resolveColor(doc, c)).toBeUndefined();
    const out = withByLayerStyle(doc, [a, b, c]);
    expect(out.map((e) => e.color)).toEqual(["#ff0000", "#00ff00", undefined]);
    expect(out[2]).toBe(c); // untouched entities are passed through as they are
  });
});

describe("DXF LAYER table", () => {
  const records: LayerRecord[] = [
    { name: "Walls", visible: true, color: "#c83232" },
    { name: "Hidden", visible: false, color: "#0000ff" },
    { name: "Locked", visible: true, locked: true, linetype: "DASHED", lineweight: 0.35 },
  ];
  const entities = [line("a", "Walls"), line("b", "Hidden"), line("c", "Locked"), line("d", "Plain")];

  it("round-trips colour (exact), on/off, locked, default linetype and lineweight; default layers stay out", () => {
    const text = entitiesToDxf2018(entities, { layerRecords: records });
    const back = parseDxf(text);
    const byName = Object.fromEntries(back.layers.map((l) => [l.name, l]));
    expect(byName.Walls).toEqual({ name: "Walls", visible: true, color: "#c83232" });
    expect(byName.Hidden).toEqual({ name: "Hidden", visible: false, color: "#0000ff" });
    expect(byName.Locked).toEqual({ name: "Locked", visible: true, locked: true, linetype: "DASHED", lineweight: 0.35 });
    expect(byName.Plain).toBeUndefined();
    // The linetype a layer names is in the LTYPE table, or the file would not open in AutoCAD.
    expect(text).toMatch(/0\nLTYPE\n[\s\S]*?\n2\nDASHED\n/);
    // Entities stay BYLAYER (no explicit colour written for them).
    expect(back.entities.every((e) => e.color === undefined)).toBe(true);
  });

  it("reads another CAD's layer table: ACI colours, ACI 7 as automatic, negative ACI and frozen as hidden", () => {
    const table = (name: string, aci: number, flags = 0) => `0\nLAYER\n2\n${name}\n70\n${flags}\n62\n${aci}\n6\nCONTINUOUS\n`;
    const dxf =
      "0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLAYER\n" + table("Red", 1) + table("White", 7) + table("Off", -3) + table("Frozen", 5, 1) + "0\nENDTAB\n0\nENDSEC\n" +
      "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\nRed\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDSEC\n0\nEOF\n";
    const byName = Object.fromEntries(parseDxf(dxf).layers.map((l) => [l.name, l]));
    expect(byName.Red).toEqual({ name: "Red", visible: true, color: "#ff0000" });
    expect(byName.White).toBeUndefined();
    expect(byName.Off).toMatchObject({ visible: false, color: "#00ff00" });
    expect(byName.Frozen).toMatchObject({ visible: false, color: "#0000ff" });
  });
});

describe("DXF R12 LAYER table (X-04)", () => {
  it("keeps colour (nearest ACI), on/off, locked and default linetype", () => {
    const records: LayerRecord[] = [
      { name: "Walls", visible: true, color: "#ff0000" },
      { name: "Hidden", visible: false, color: "#0000ff" },
      { name: "Locked", visible: true, locked: true, linetype: "DASHED" },
    ];
    const text = entitiesToDxf([line("a", "Walls"), line("b", "Hidden"), line("c", "Locked")], 4, 1, [], records);
    const byName = Object.fromEntries(parseDxf(text).layers.map((l) => [l.name, l]));
    expect(byName.Walls).toEqual({ name: "Walls", visible: true, color: "#ff0000" });
    expect(byName.Hidden).toEqual({ name: "Hidden", visible: false, color: "#0000ff" });
    expect(byName.Locked).toEqual({ name: "Locked", visible: true, locked: true, linetype: "DASHED" });
    expect(text).toMatch(/0\nLTYPE\n2\nDASHED\n/);
  });
});
