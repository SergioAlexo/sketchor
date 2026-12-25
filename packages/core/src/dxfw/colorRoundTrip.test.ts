/**
 * X-04: whose colour a thing has. A shop that plots by colour or orders paint by RAL number loses work if "by layer",
 * "by block" or the colour-book name turns into a plain RGB value on the way through Sketchor.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { evaluateInsert } from "../blocks/evaluate";
import { explodeInsert } from "../blocks/ops";
import type { BlockDefinition } from "../blocks/types";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf } from "../dxfExport";
import { UNSET_HATCH_COLOR, type Entity, type HatchEntity, type InsertEntity } from "../entities";
import { importCommands } from "../importDocument";
import { resolveColor } from "../layerTable";
import { entitiesToSvgDocument } from "../svg";
import { entitiesToDxf2018 } from "./index";

const P = (x: number, y: number) => ({ x, y });
const line = (id: string, over: object = {}): Entity => ({ id, type: "line", a: P(0, 0), b: P(10, 0), ...over }) as Entity;
const solid = (id: string, color: string, over: object = {}): Entity => ({ id, type: "hatch", loops: [{ edges: [{ type: "line", a: P(0, 0), b: P(4, 0) }, { type: "line", a: P(4, 0), b: P(4, 4) }, { type: "line", a: P(4, 4), b: P(0, 0) }] }], paint: { kind: "solid", color }, style: "normal", ...over }) as Entity;
const block: BlockDefinition = { name: "B", basePoint: P(0, 0), entities: [line("own", { color: "#ff0000" }), line("by", { color: "BYBLOCK", linetype: "BYBLOCK" }), line("lay"), solid("fill", UNSET_HATCH_COLOR, { color: "BYBLOCK" })], attributeDefs: [], explodable: true, scaleUniformly: false };
const ins = (over: Partial<InsertEntity> = {}): InsertEntity => ({ id: "i", type: "insert", block: "B", insert: P(0, 0), scale: P(1, 1), rotation: 0, attributes: {}, ...over });
const record = (text: string, type: string, n = 0) => text.split(`\n0\n${type}\n`)[n + 1].split("\n0\n")[0];
const hostOf = (def: BlockDefinition) => {
  const doc = new SketchDocument();
  new CommandBus(doc).execute({ type: "put-table-record", table: "blocks", record: def as never });
  return doc;
};

describe("BYBLOCK inside a definition", () => {
  for (const [label, write] of [["AC1032", () => entitiesToDxf2018([ins({ color: "#0000ff", linetype: "DASHED" })], { blocks: [block] })], ["R12", () => entitiesToDxf([ins({ color: "#0000ff", linetype: "DASHED" })], 4, 1, [block])]] as const) {
    it(`is written as colour 0 / linetype BYBLOCK and read back as such (${label})`, () => {
      const text = write();
      expect(text).toContain("\n62\n0\n6\nBYBLOCK\n");
      expect(text.match(/\n0\nLTYPE\n(?:(?!\n0\n)[^])*?\n2\nBYBLOCK\n/gi)?.length ?? 0).toBeLessThanOrEqual(1);
      const def = parseDxf(text).blocks.find((b) => b.name === "B")!;
      const lines = def.entities.filter((e) => e.type === "line");
      expect(lines.map((e) => e.color)).toEqual(["#ff0000", "BYBLOCK", undefined]);
      expect(lines.map((e) => e.linetype)).toEqual([undefined, "BYBLOCK", undefined]);
    });
  }

  it("takes the insert's colour when placed and when exploded, fills included, and never escapes the block", () => {
    const def = parseDxf(entitiesToDxf2018([], { blocks: [block] })).blocks[0];
    const doc = hostOf(def);
    for (const color of ["#0000ff", undefined]) {
      for (const list of [evaluateInsert(doc, ins({ color })), explodeInsert(doc, ins({ color }))!]) {
        expect(JSON.stringify(list)).not.toContain("BYBLOCK");
        expect(list.filter((e) => e.type === "line").map((e) => e.color)).toEqual(["#ff0000", color, undefined]);
        const fill = list.find((e): e is HatchEntity => e.type === "hatch")!;
        expect(fill.paint).toEqual({ kind: "solid", color: color ?? UNSET_HATCH_COLOR });
      }
    }
  });

  it("outside a block it is no colour at all: resolved to none, and never written into an SVG", () => {
    const doc = new SketchDocument();
    expect(resolveColor(doc, line("x", { color: "BYBLOCK" }))).toBeUndefined();
    expect(entitiesToSvgDocument([line("x", { color: "BYBLOCK" })])).not.toContain("BYBLOCK");
  });
});

describe("solid hatches by layer", () => {
  const layerRecords = [{ name: "Fill", visible: true, color: "#00ff00" }];
  it("show the layer's colour and are written back without one of their own", () => {
    const text = entitiesToDxf2018([solid("h", UNSET_HATCH_COLOR, { layer: "Fill" })], { layerRecords });
    expect(record(text, "HATCH")).not.toMatch(/\n(62|420)\n/);
    const h = parseDxf(text).entities[0] as HatchEntity;
    expect(h.paint).toEqual({ kind: "solid", color: "#00ff00" });
    expect(h.color).toBeUndefined();
    expect(record(entitiesToDxf2018([h], { layerRecords }), "HATCH")).not.toMatch(/\n(62|420)\n/);
  });
  it("one with a colour of its own keeps it", () => {
    const h = parseDxf(entitiesToDxf2018([solid("h", "#123456", { layer: "Fill" })], { layerRecords })).entities[0] as HatchEntity;
    expect(h.paint).toEqual({ kind: "solid", color: "#123456" });
  });
});

describe("colour-book names (group 430)", () => {
  const colorNames = { "#a52019": "RAL CLASSIC$RAL 3001", "#ff0000": "BOOK$Pure red" };
  const layerRecords = [{ name: "Paint", visible: true, color: "#a52019" }];
  const text = entitiesToDxf2018([line("a", { color: "#A52019" }), line("b", { color: "#ff0000" }), line("c", { color: "#00ff00" }), line("d", { layer: "Paint" })], { colorNames, layerRecords });

  it("sit after the true colour of entities and layers, and nowhere else", () => {
    expect(text.match(/\n420\n\d+\n430\n/g)).toHaveLength(3);
    expect(record(text, "LINE", 2)).not.toContain("\n430\n");
  });

  it("survive open and save through the document settings", () => {
    const r = parseDxf(text);
    expect(r.colorNames).toEqual(colorNames);
    const doc = new SketchDocument();
    new CommandBus(doc).execute({ type: "batch", commands: importCommands(doc, r.entities, true, r.blocks, r.textStyles, { layers: r.layers, colorNames: r.colorNames }).commands });
    expect(doc.settings.colorNames).toEqual(colorNames);
    expect(parseDxf(entitiesToDxf2018(doc.all(), { colorNames: doc.settings.colorNames, layerRecords })).colorNames).toEqual(colorNames);
  });

  it("an odd name or prototype word cannot break the file", () => {
    const odd = entitiesToDxf2018([line("a", { color: "#ff0000" })], { colorNames: { "#ff0000": "A\n0\nEOF" } });
    expect(parseDxf(odd).entities).toHaveLength(1);
    expect(parseDxf(entitiesToDxf2018([line("a", { color: "constructor" })], { colorNames: {} })).colorNames).toBeUndefined();
  });
});
