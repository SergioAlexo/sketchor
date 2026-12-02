/**
 * B-10 attribute text grips. In a title block or a tag balloon the value often
 * collides with geometry, and the drafter drags just that text aside. If the
 * dragged spot is lost on save/open, on a sketch-code edit, or does not follow
 * the instance when it moves, every reopened drawing has text over lines again.
 */
import { describe, expect, it } from "vitest";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf } from "../dxfExport";
import { entitiesToDxf2018 } from "../dxfw";
import type { InsertEntity, TextEntity } from "../entities";
import "../kinds/builtin";
import { kindApplyGrip, kindGrips } from "../kinds/registry";
import { diffToCommands, parseCode, toCode } from "../sketchtext";
import { CommandBus } from "../commands";
import { attributeGrips, resetAttributePositions, withAttributePosition } from "./attributes";
import { withBlocks } from "./context";
import { attributeTexts } from "./evaluate";
import { makeInsert } from "./ops";
import type { BlockDefinition } from "./types";

const TAG: BlockDefinition = {
  name: "TAG",
  basePoint: { x: 0, y: 0 },
  entities: [{ id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 }],
  attributeDefs: [
    { tag: "NO", at: { x: -2, y: -1 }, height: 2, rotation: 0, default: "1" },
    { tag: "HIDDEN", at: { x: 0, y: 3 }, height: 2, rotation: 0, default: "h", flags: { invisible: true } },
    { tag: "EMPTY", at: { x: 0, y: -3 }, height: 2, rotation: 0 },
  ],
  explodable: true,
  scaleUniformly: false,
};

function setup(extra: Partial<InsertEntity> = {}) {
  const doc = new SketchDocument();
  doc._putRecord("blocks", TAG);
  const ins = makeInsert("i", "TAG", { x: 100, y: 50 }, { rotation: Math.PI / 2, scale: { x: 2, y: 2 }, attributes: { NO: "42" }, ...extra });
  return { doc, ins };
}

const textOf = (doc: SketchDocument, ins: InsertEntity): TextEntity => {
  let n = 0;
  return attributeTexts(doc, ins, () => `t${n++}`)[0] as TextEntity;
};

describe("attribute grips", () => {
  it("one grip per shown attribute, at the text's placed position (rotated, scaled)", () => {
    const { ins } = setup();
    const g = attributeGrips(TAG, ins);
    expect(g.map((x) => x.tag)).toEqual(["NO"]);
    // (-2,-1) scaled by 2, turned 90 degrees: (2,-4), then + (100,50).
    expect(g[0].point.x).toBeCloseTo(102, 9);
    expect(g[0].point.y).toBeCloseTo(46, 9);
  });

  it("dragging moves only that text, follows the instance afterwards, and dragging back clears it", () => {
    const { doc, ins } = setup();
    const moved = withAttributePosition(TAG, ins, 0, { x: 110, y: 60 });
    expect(textOf(doc, moved).at.x).toBeCloseTo(110, 9);
    expect(textOf(doc, moved).at.y).toBeCloseTo(60, 9);
    // Moving the instance carries the dragged text with it.
    const shifted = { ...moved, insert: { x: 130, y: 50 } };
    expect(textOf(doc, shifted).at.x).toBeCloseTo(140, 9);
    // Back onto the definition's spot = no override at all.
    expect(withAttributePosition(TAG, moved, 0, { x: 102, y: 46 }).attributePositions).toBeUndefined();
    expect(resetAttributePositions(moved).attributePositions).toBeUndefined();
    expect(withAttributePosition(TAG, ins, 7, { x: 0, y: 0 })).toBe(ins);
  });

  it("is exposed through the kind registry as an 'attribute' grip", () => {
    const { doc, ins } = setup();
    withBlocks(doc, () => {
      const g = kindGrips(ins).find((x) => x.kind === "attribute")!;
      expect(g.index).toBe(0);
      const out = kindApplyGrip(ins, g, { x: 90, y: 40 }) as InsertEntity;
      expect(out.attributePositions?.NO).toBeTruthy();
      expect(out.insert).toEqual(ins.insert);
    });
  });

  it("an update-entity drag is one undoable step", () => {
    const { doc, ins } = setup();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: ins });
    bus.execute({ type: "update-entity", entity: withAttributePosition(TAG, ins, 0, { x: 90, y: 40 }) });
    expect((doc.get("i") as InsertEntity).attributePositions).toBeTruthy();
    bus.undo();
    expect((doc.get("i") as InsertEntity).attributePositions).toBeUndefined();
  });
});

describe("dragged attribute positions survive files and code", () => {
  for (const [label, write] of [
    ["AC1032", (e: InsertEntity[], insUnits: number, scale: number) => entitiesToDxf2018(e, { blocks: [TAG], insUnits, scale })],
    ["R12", (e: InsertEntity[], insUnits: number, scale: number) => entitiesToDxf(e, insUnits, scale, [TAG])],
  ] as const) {
    for (const [insUnits, scale] of [[4, 1], [1, 1 / 25.4]] as const) {
      it(`${label}, INSUNITS ${insUnits}: the moved text comes back where it was; an untouched one gets no override`, () => {
        const { doc, ins } = setup();
        const moved = withAttributePosition(TAG, ins, 0, { x: 110, y: 60 });
        const plain = { ...ins, id: "j", insert: { x: 0, y: 0 } };
        const back = parseDxf(write([moved, plain], insUnits, scale));
        const inserts = back.entities.filter((e): e is InsertEntity => e.type === "insert");
        const [a, b] = [inserts.find((e) => Math.abs(e.insert.x - 100) < 1e-3)!, inserts.find((e) => Math.abs(e.insert.x) < 1e-3)!];
        // Coordinates round to 6 decimals in file units: at most 0.0254 um per inch.
        const at = textOf(doc, a).at;
        expect(at.x).toBeCloseTo(110, 4);
        expect(at.y).toBeCloseTo(60, 4);
        expect(b.attributePositions).toBeUndefined();
      });
    }
  }

  it("a sketch-code edit keeps the dragged position (code has no word for it)", () => {
    const { doc, ins } = setup();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: { ...withAttributePosition(TAG, ins, 0, { x: 110, y: 60 }), name: "T1" } });
    const code = toCode(doc);
    for (const c of diffToCommands(doc, parseCode(code.replace("(100, 50)", "(101, 50)")).entities)) bus.execute(c);
    const after = doc.get("i") as InsertEntity;
    expect(after.insert.x).toBe(101);
    expect(after.attributePositions?.NO).toBeTruthy();
  });
});
