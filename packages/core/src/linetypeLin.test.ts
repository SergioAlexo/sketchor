/**
 * Z-04 custom linetypes. An office's own linetypes (gas line, fence, "BATTING")
 * come as a .lin file or inside a colleague's DXF. If they parse wrong, render
 * solid, or come back 25.4 times longer from an inch drawing, every service
 * line on the sheet reads as something else.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf } from "./dxfExport";
import { entitiesToDxf2018 } from "./dxfw";
import type { LineEntity } from "./entities";
import "./kinds/builtin";
import { builtinLinetype, parseLin, setActiveLinetypes, writeLin } from "./linetypes";

const LIN = [
  ";; office linetypes",
  "*FENCE,Fence ----x----x----",
  "A,10,-2.5,0,-2.5",
  "*GAS_LINE,Gas line ----GAS----",
  'A,12.7,-5.08,["GAS",STANDARD,S=2.54,U=0.0,X=-2.54,Y=-1.27],-6.35',
  "*BROKEN",
  "*BAD,unreadable",
  "A,1,x",
  "*ALIGN,wrong alignment",
  "B,1,-1",
].join("\n");

describe("parseLin / writeLin", () => {
  it("reads simple linetypes, drops text elements with a note, and reports what it cannot read", () => {
    const { linetypes, issues } = parseLin(LIN);
    expect(linetypes).toEqual([
      { name: "FENCE", description: "Fence ----x----x----", pattern: [10, -2.5, 0, -2.5] },
      { name: "GAS_LINE", description: "Gas line ----GAS----", pattern: [12.7, -5.08, -6.35] },
    ]);
    expect(issues.some((m) => /GAS_LINE.*text\/shape/.test(m))).toBe(true);
    expect(issues.some((m) => /BROKEN has no pattern/.test(m))).toBe(true);
    expect(issues.some((m) => /BAD.*unreadable/.test(m))).toBe(true);
    expect(issues.some((m) => /ALIGN.*alignment/.test(m))).toBe(true);
  });

  it("scales an inch file to mm and writes back what it read", () => {
    const inch = parseLin("*DASHY,\nA,.5,-.25", 25.4).linetypes[0];
    expect(inch.pattern[0]).toBeCloseTo(12.7, 9);
    const { linetypes } = parseLin(LIN);
    expect(parseLin(writeLin(linetypes)).linetypes).toEqual(linetypes);
    expect(parseLin("").linetypes).toEqual([]);
  });
});

describe("custom linetypes in a drawing", () => {
  const setup = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "linetypes", record: { name: "FENCE", description: "Fence", pattern: [10, -2.5, 0, -2.5] } });
    const line: LineEntity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, linetype: "FENCE" };
    bus.execute({ type: "add-entity", entity: line });
    return { doc, bus, line };
  };

  it("resolve through the active document wherever a pattern is asked for (case-insensitive), else solid", () => {
    setup();
    expect(builtinLinetype("FENCE").pattern).toEqual([10, -2.5, 0, -2.5]);
    expect(builtinLinetype("fence").pattern).toEqual([10, -2.5, 0, -2.5]);
    expect(builtinLinetype("nope").pattern).toEqual([]);
    expect(builtinLinetype("dashed").pattern).toEqual(builtinLinetype("DASHED").pattern);
    setActiveLinetypes(null);
    expect(builtinLinetype("FENCE").pattern).toEqual([]);
  });

  for (const [label, write] of [
    ["AC1032", (es: LineEntity[], insUnits: number, scale: number) => entitiesToDxf2018(es, { insUnits, scale })],
    ["R12", (es: LineEntity[], insUnits: number, scale: number) => entitiesToDxf(es, insUnits, scale)],
  ] as const) {
    for (const [insUnits, scale] of [[4, 1], [1, 1 / 25.4]] as const) {
      it(`${label}, INSUNITS ${insUnits}: the LTYPE record carries the pattern and reads back at the same mm length`, () => {
        const { line } = setup();
        const text = write([line], insUnits, scale);
        expect(text).toMatch(/LTYPE\n(?:[\s\S]*?\n)?2\nFENCE\n/);
        const back = parseDxf(text);
        const rec = back.linetypes.find((l) => l.name === "FENCE")!;
        // DXF writes 6 decimals in file units: within 1e-6 in (0.0000254 mm) for the inch file.
        rec.pattern.forEach((v, i) => expect(v).toBeCloseTo([10, -2.5, 0, -2.5][i], 4));
        expect(back.entities[0].linetype).toBe("FENCE");
      });
    }
  }

  it("built-in names never become table records on import", () => {
    const { bus } = setup();
    bus.execute({ type: "update-entity", entity: { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, linetype: "DASHED" } });
    const back = parseDxf(entitiesToDxf2018([{ id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, linetype: "DASHED" }]));
    expect(back.linetypes).toEqual([]);
  });
});
