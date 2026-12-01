import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { entitiesToDxf } from "../dxfExport";
import { entitiesToDxf2018 } from "../dxfw";
import { parseDxf } from "../dxf";
import type { InsertEntity, TextEntity } from "../entities";
import { attributeTexts } from "./evaluate";
import type { BlockDefinition } from "./types";

/** A newline written straight into a DXF record splits it, and the rest of the file is read one line out of step. */
const def: BlockDefinition = { name: "TB", basePoint: { x: 0, y: 0 }, entities: [], attributeDefs: [{ tag: "ADDR", at: { x: 1, y: 10 }, height: 2, rotation: 0, default: "one\ntwo", flags: { multiline: true } }], explodable: true, scaleUniformly: false };
const insert: InsertEntity = { id: "i", type: "insert", block: "TB", insert: { x: 100, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: { ADDR: "12 Main St\n\nBuilding B" } };

describe("multiline attributes", () => {
  it("draws one text per line below the position, keeping blank lines as space", () => {
    const doc = new SketchDocument();
    new CommandBus(doc).execute({ type: "put-table-record", table: "blocks", record: def });
    let n = 0;
    const texts = attributeTexts(doc, insert, () => `t${n++}`) as TextEntity[];
    expect(texts.map((t) => [t.text, t.at.x, t.at.y])).toEqual([["12 Main St", 101, 10], ["Building B", 101, 4]]);
  });

  for (const [label, write] of [
    ["AC1032", () => entitiesToDxf2018([insert], { blocks: [def] })],
    ["R12", () => entitiesToDxf([insert], 4, 1, [def])],
  ] as const) {
    it(`round-trips value and default through ${label}`, () => {
      const back = parseDxf(write());
      expect(back.warnings).toEqual([]);
      expect((back.entities[0] as InsertEntity).attributes.ADDR).toBe("12 Main St\n\nBuilding B");
      expect(back.blocks[0].attributeDefs[0]).toMatchObject({ default: "one\ntwo", flags: { multiline: true } });
    });
  }
});

describe("attribute text style", () => {
  const styled: BlockDefinition = { ...def, attributeDefs: [{ tag: "N", at: { x: 0, y: 0 }, height: 2, rotation: 0, default: "x", textStyle: "ISO" }] };

  it("letters the shown value and survives both DXF writers", () => {
    const doc = new SketchDocument();
    new CommandBus(doc).execute({ type: "put-table-record", table: "blocks", record: styled });
    let n = 0;
    expect((attributeTexts(doc, { ...insert, attributes: {} }, () => `s${n++}`)[0] as TextEntity).style).toBe("ISO");
    for (const text of [entitiesToDxf2018([], { blocks: [styled] }), entitiesToDxf([], 4, 1, [styled])]) {
      expect(parseDxf(text).blocks[0].attributeDefs[0].textStyle).toBe("ISO");
    }
  });
});
