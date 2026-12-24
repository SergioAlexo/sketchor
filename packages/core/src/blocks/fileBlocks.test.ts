/**
 * Why this matters (B-06): a folder of part drawings is most shops' real block library. A file that is dropped
 * without a word, a part that nests itself, or one broken file that stops the whole folder from listing makes that
 * folder useless.
 */
import { describe, expect, it } from "vitest";
import { SketchDocument } from "../document";
import { CommandBus } from "../commands";
import { entitiesToDxf2018 } from "../dxfw";
import type { Entity } from "../entities";
import "../kinds/builtin";
import { blocksFromFile, isBlockFile } from "./fileBlocks";
import { blockFromEntities, planLibraryImport } from "./library";
import { makeInsert } from "./ops";
import { evaluateInsert } from "./evaluate";

const line: Entity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
const defs = [blockFromEntities("INNER", [line]), blockFromEntities("OUTER", [makeInsert("n", "INNER", { x: 5, y: 0 })])];

function sketchor(entities: Entity[]): string {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const record of defs) bus.execute({ type: "put-table-record", table: "blocks", record });
  for (const entity of entities) bus.execute({ type: "add-entity", entity });
  return JSON.stringify(doc.toJSON());
}

describe("blocks from a file", () => {
  it("offers the drawing itself and each block it defines, with what they nest", () => {
    const placed = [line, makeInsert("i", "OUTER", { x: 0, y: 0 })];
    for (const [file, text] of [["My part.sketchor", sketchor(placed)], ["My part.dxf", entitiesToDxf2018(placed, { blocks: defs })]] as const) {
      const r = blocksFromFile(file, text);
      expect(r.error).toBeUndefined();
      expect(r.whole!.def.name).toBe("My_part");
      expect(r.blocks.map((b) => [b.def.name, b.deps.map((d) => d.name)])).toEqual([["INNER", []], ["OUTER", ["INNER"]]]);
      // inserted into an empty drawing, the whole file draws both lines
      const doc = new SketchDocument();
      const bus = new CommandBus(doc);
      for (const c of planLibraryImport(doc, r.whole!)) bus.execute(c);
      expect(evaluateInsert(doc, makeInsert("x", "My_part", { x: 0, y: 0 })).filter((e) => e.type === "line")).toHaveLength(2);
    }
  });

  it("a file named like the block it places does not nest itself", () => {
    const r = blocksFromFile("OUTER.sketchor", sketchor([makeInsert("i", "OUTER", { x: 0, y: 0 })]));
    expect(r.whole!.def.entities.map((e) => e.type)).toEqual(["line"]);
    expect(r.whole!.deps).toEqual([]);
  });

  it("leaves sheets out and gives no whole-drawing entry for a file that only defines blocks", () => {
    expect(blocksFromFile("a.sketchor", sketchor([{ ...line, space: "Layout1" } as Entity])).whole).toBeUndefined();
    expect(blocksFromFile("a.sketchor", sketchor([])).blocks).toHaveLength(2);
  });

  it("an object that cannot be drawn is refused here, not when the canvas draws it", () => {
    const bad = JSON.parse(sketchor([line]));
    const text = JSON.stringify(bad).replace(/"a":\{"x":0,"y":0\},/g, "");
    expect(text).not.toBe(JSON.stringify(bad));
    expect(blocksFromFile("bad.sketchor", text)).toMatchObject({ blocks: [], error: expect.any(String) });
    expect(blocksFromFile("bad.sketchor", text).whole).toBeUndefined();
  });

  it("broken files give nothing and never throw", () => {
    for (const text of ["", "{", "null", "[]", '{"entities":5}', "0\nSECTION\n2\nBLOCKS\n0\nBLOCK"]) {
      for (const f of ["a.sketchor", "a.dxf"]) {
        const r = blocksFromFile(f, text);
        expect(r.blocks).toEqual([]);
        expect(r.whole).toBeUndefined();
      }
    }
    expect([isBlockFile("a.DXF"), isBlockFile("b.sketchor"), isBlockFile("c.svg")]).toEqual([true, true, false]);
  });
});
