/**
 * T-45 / L-04: DXF drawing custom properties. What breaks for a user: a
 * colleague's AutoCAD title block reads "PROJECT" and "REV" from DWGPROPS; if
 * Sketchor drops them on open the sheet fields go blank, and if it never
 * writes its own parameters there, other CAD shows none of the drawing's
 * driving values.
 */
import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { parseDxf } from "./dxf";
import { customPropertiesHeader, documentCustomProperties, readCustomProperties } from "./dxfCustomProps";
import { entitiesToDxf2018 } from "./dxfw";
import type { Entity } from "./entities";

const pairsOf = (text: string) => {
  const lines = text.split(/\r?\n/);
  const out: { code: number; value: string }[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push({ code: Number(lines[i].trim()), value: lines[i + 1] });
  return out;
};
const line: Entity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
const P = (name: string, expression: string) => ({ name, expression });

describe("DXF custom properties", () => {
  it("writes sheet-set attributes and evaluated parameters into the HEADER, readable by tag", () => {
    const out = entitiesToDxf2018([line], { params: [P("width", "100"), P("half", "width / 2"), P("bad", "nope + 1")], sheetSet: { PROJECT: "Bridge", REV: "C" } });
    const header = out.slice(0, out.indexOf("ENDSEC"));
    expect(header).toContain("9\n$CUSTOMPROPERTYTAG\n1\nPROJECT\n9\n$CUSTOMPROPERTY\n1\nBridge\n");
    expect(readCustomProperties(pairsOf(out))).toEqual({ PROJECT: "Bridge", REV: "C", width: "100", half: "50" });
  });

  it("a Sketchor file keeps its exact data: parameters do not turn into sheet attributes on reopen", () => {
    const back = parseDxf(entitiesToDxf2018([line], { params: [P("width", "100")], sheetSet: { REV: "B" } }));
    expect(back.sheetSet).toEqual({ REV: "B" });
    expect(back.params.map((p) => p.name)).toEqual(["width"]);
  });

  it("properties another program added or changed in a Sketchor file are kept; a parameter's own is not doubled", () => {
    const text = entitiesToDxf2018([line], { params: [P("width", "100"), P("broken", "nope")], sheetSet: { REV: "B", NOTE: "two\nlines" } })
      .replace("$CUSTOMPROPERTY\n1\nB\n", "$CUSTOMPROPERTY\n1\nC\n9\n$CUSTOMPROPERTYTAG\n1\nCustomer\n9\n$CUSTOMPROPERTY\n1\nACME\n");
    const back = parseDxf(text);
    expect(back.sheetSet).toEqual({ REV: "C", NOTE: "two\nlines", Customer: "ACME" });
    expect(back.params.map((p) => p.name)).toEqual(["width", "broken"]);
    const again = parseDxf(entitiesToDxf2018(back.entities, { params: back.params, sheetSet: back.sheetSet }));
    expect(again.sheetSet).toEqual(back.sheetSet);
    // A program that drops the header variables does not take the attributes with it.
    expect(parseDxf(text.replace(/9\n\$CUSTOMPROPERTY(TAG)?\n1\n.*\n/g, "")).sheetSet).toEqual({ REV: "B", NOTE: "two\nlines" });
  });

  it("another CAD's custom properties open as sheet-set attributes and are written back", () => {
    const foreign =
      "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1032\n" +
      "9\n$CUSTOMPROPERTYTAG\n1\nPROJECT\n9\n$CUSTOMPROPERTY\n1\nTower 7\n" +
      "9\n$CUSTOMPROPERTYTAG\n1\nCHECKED\n9\n$CUSTOMPROPERTY\n1\n\n" +
      "0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n5\n21\n0\n0\nENDSEC\n0\nEOF\n";
    const r = parseDxf(foreign);
    expect(r.sheetSet).toEqual({ PROJECT: "Tower 7", CHECKED: "" });
    const again = parseDxf(entitiesToDxf2018(r.entities, { sheetSet: r.sheetSet }));
    expect(again.sheetSet).toEqual({ PROJECT: "Tower 7", CHECKED: "" });
  });

  it("skips empty and repeated tags, flattens line breaks, and survives malformed headers", () => {
    const h = customPropertiesHeader([["A", "1"], ["a", "2"], ["", "x"], ["B", "two\nlines"]]);
    expect(readCustomProperties(pairsOf("0\nSECTION\n2\nHEADER\n" + h + "0\nENDSEC\n"))).toEqual({ A: "1", B: "two lines" });
    expect(readCustomProperties([])).toEqual({});
    expect(readCustomProperties(pairsOf("0\nSECTION\n2\nHEADER\n9\n$CUSTOMPROPERTY\n1\norphan\n9\n$CUSTOMPROPERTYTAG\n"))).toEqual({});
    // Outside the HEADER the markers mean nothing.
    expect(readCustomProperties(pairsOf("0\nSECTION\n2\nENTITIES\n9\n$CUSTOMPROPERTYTAG\n1\nX\n0\nENDSEC\n"))).toEqual({});
    expect(documentCustomProperties([P("x", "-0.0000001")])).toEqual([["x", "0"]]);
  });
});
