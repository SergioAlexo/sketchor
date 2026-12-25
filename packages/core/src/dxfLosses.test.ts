import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { parseDxf } from "./dxf";

/**
 * Opening a colleague's file and saving it again can delete things that never were on screen: heights, another
 * program's data, a referenced file. Without a word the loss is found weeks later by somebody else.
 */
const file = (parts: { tables?: string; blocks?: string; entities?: string; objects?: string }) =>
  Object.entries({ TABLES: parts.tables, BLOCKS: parts.blocks, ENTITIES: parts.entities ?? "", OBJECTS: parts.objects })
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `0\nSECTION\n2\n${k}\n${v}0\nENDSEC\n`)
    .join("") + "0\nEOF\n";
const line = (extra = "", z = 0) => `0\nLINE\n5\nA1\n8\n0\n10\n0\n20\n0\n30\n${z}\n11\n5\n21\n0\n31\n0\n${extra}`;
const warningsOf = (p: Parameters<typeof file>[0]) => parseDxf(file(p)).warnings;

describe("what a DXF loses on opening", () => {
  it("an ordinary flat drawing says nothing, nor does AutoCAD's own data", () => {
    expect(warningsOf({ entities: line("1001\nACAD\n1000\nx\n1001\nAcDbAttr\n1070\n1\n1001\nSKETCHOR\n1000\nL1\n") })).toEqual([]);
  });

  it("names the programs whose attached data goes", () => {
    expect(warningsOf({ entities: line("1001\nMYAPP\n1000\nx\n") + line("1001\nPE_URL\n1000\nhttp\n1001\nMYAPP\n1070\n1\n") })).toEqual(["data other programs attached to shapes is not kept: MYAPP, PE_URL"]);
  });

  it("heights: a raised line, an elevated polyline, a thickness", () => {
    const said = ["the drawing has heights (Z) - it is shown flat, and saving it writes every height as zero"];
    expect(warningsOf({ entities: line("", 3) })).toEqual(said);
    expect(warningsOf({ entities: "0\nLWPOLYLINE\n8\n0\n90\n2\n38\n12.5\n10\n0\n20\n0\n10\n5\n20\n0\n" })).toEqual(said);
    expect(warningsOf({ entities: line("39\n2\n") })).toEqual(said);
    expect(warningsOf({ entities: line("", 1e-12) })).toEqual([]);
  });

  it("see-through layers and external references", () => {
    const layer = (name: string, v: number) => `0\nLAYER\n2\n${name}\n70\n0\n62\n7\n1001\nAcCmTransparency\n1071\n${v}\n`;
    expect(warningsOf({ tables: layer("Glass", 0x0200007f) + layer("Solid", 0x020000ff), entities: line() })).toEqual(["see-through layers are shown opaque: Glass"]);
    expect(warningsOf({ blocks: "0\nBLOCK\n2\nSite\n70\n4\n10\n0\n20\n0\n1\n..\\site.dwg\n0\nENDBLK\n", entities: line() })).toEqual(["an external reference is not loaded: 'Site' (..\\site.dwg)"]);
  });

  it("another program's object tree: plain data is kept, one that reaches a custom object is named", () => {
    const objects = (type: string) => `0\nDICTIONARY\n5\nC\n330\n0\n100\nAcDbDictionary\n3\nMYAPP\n350\nD\n0\n${type}\n5\nD\n330\nC\n100\nX\n280\n0\n1\nvalue\n`;
    const kept = parseDxf(file({ entities: line(), objects: objects("DICTIONARYVAR") }));
    expect(kept.warnings).toEqual([]);
    expect(kept.foreign[0].objects!.records.map((r) => r.type)).toEqual(["DICTIONARYVAR"]);
    const lost = parseDxf(file({ entities: line(), objects: objects("MYAPP_OBJECT") }));
    expect(lost.warnings).toEqual(["data another program keeps in the file was left out: MYAPP"]);
    expect(lost.foreign).toEqual([]);
  });

  it("malformed records are no reason to throw", () => {
    for (const bad of ["0\nBLOCK\n70\nx\n", "0\nBLOCK\n70\n4\n", "0\nENDBLK\n"]) expect(() => warningsOf({ blocks: bad, entities: "0\nLINE\n30\nabc\n1001\n\n", tables: "0\nLAYER\n1001\nAcCmTransparency\n" })).not.toThrow();
  });
});
