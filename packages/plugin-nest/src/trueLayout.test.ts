import { describe, expect, it } from "vitest";
import type { DocumentReadModel } from "@sketchor/plugin-sdk";
import type { Entity } from "@sketchor/core";
import { checkNestOverlaps, sheetOffsets, sheetOutlineEntities } from "./trueLayout";
import { NEST_HOLES_LAYER, NEST_LABELS_LAYER, NEST_PARTS_LAYER, NEST_SHEET_LAYER } from "./layout";
import type { TrueNestSheet } from "./trueShape/trueNest";

function poly(id: string, points: { x: number; y: number }[], closed = true): Entity {
  return { id, type: "polyline", points, closed };
}

describe("sheetOutlineEntities / sheetOffsets", () => {
  it("builds a sheet's outline and title in local (unshifted) coordinates, on the right layers", () => {
    const sheet: TrueNestSheet = { stockIndex: 0, width: 120, height: 60 };
    const { outline, title } = sheetOutlineEntities(sheet, "Sheet 1");
    expect(outline.layer).toBe(NEST_SHEET_LAYER);
    expect(title.layer).toBe(NEST_LABELS_LAYER);
    if (outline.type === "polyline") {
      const xs = outline.points.map((p) => p.x);
      const ys = outline.points.map((p) => p.y);
      expect(Math.min(...xs)).toBe(0);
      expect(Math.max(...xs)).toBe(120);
      expect(Math.min(...ys)).toBe(0);
      expect(Math.max(...ys)).toBe(60);
    }
  });

  it("stacks sheets downward by each one's own height plus the gap", () => {
    const sheets: TrueNestSheet[] = [
      { stockIndex: 0, width: 100, height: 50 },
      { stockIndex: 0, width: 100, height: 80 },
    ];
    const offsets = sheetOffsets(sheets);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(250); // 50 + 200 (SHEET_GAP)
  });
});

describe("checkNestOverlaps", () => {
  function model(entities: Entity[], groups: DocumentReadModel["groups"]): DocumentReadModel {
    return { revision: 1, entities, groups, constraints: [] };
  }
  function onLayer(e: Entity, layer: string): Entity {
    return { ...e, layer };
  }

  it("reports no issue for a clean, non-overlapping sheet", () => {
    const outline = onLayer(poly("outline", [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]), NEST_SHEET_LAYER);
    const a = onLayer(poly("a", [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }]), NEST_PARTS_LAYER);
    const b = onLayer(poly("b", [{ x: 30, y: 30 }, { x: 40, y: 30 }, { x: 40, y: 40 }, { x: 30, y: 40 }]), NEST_PARTS_LAYER);
    const groups = [{ id: "g1", members: ["outline", "a", "b"], name: "Sheet 1" }];
    expect(checkNestOverlaps(model([outline, a, b], groups))).toEqual([]);
  });

  it("flags a sheet where two placed parts overlap after a drag", () => {
    const outline = onLayer(poly("outline", [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]), NEST_SHEET_LAYER);
    const a = onLayer(poly("a", [{ x: 10, y: 10 }, { x: 25, y: 10 }, { x: 25, y: 25 }, { x: 10, y: 25 }]), NEST_PARTS_LAYER);
    const b = onLayer(poly("b", [{ x: 20, y: 20 }, { x: 35, y: 20 }, { x: 35, y: 35 }, { x: 20, y: 35 }]), NEST_PARTS_LAYER); // overlaps a
    const groups = [{ id: "g1", members: ["outline", "a", "b"], name: "Sheet 1" }];
    const issues = checkNestOverlaps(model([outline, a, b], groups));
    expect(issues).toEqual([{ groupName: "Sheet 1" }]);
  });

  it("still catches an overlap when the two parts are split across the parts and holes layers", () => {
    const outline = onLayer(poly("outline", [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]), NEST_SHEET_LAYER);
    const a = onLayer(poly("a", [{ x: 10, y: 10 }, { x: 25, y: 10 }, { x: 25, y: 25 }, { x: 10, y: 25 }]), NEST_PARTS_LAYER);
    const b = onLayer(poly("b", [{ x: 20, y: 20 }, { x: 35, y: 20 }, { x: 35, y: 35 }, { x: 20, y: 35 }]), NEST_HOLES_LAYER);
    const groups = [{ id: "g1", members: ["outline", "a", "b"], name: "Sheet 1" }];
    expect(checkNestOverlaps(model([outline, a, b], groups))).toEqual([{ groupName: "Sheet 1" }]);
  });

  it("ignores groups that aren't entirely on the nest engine's layers", () => {
    const other: Entity = { id: "x", type: "polyline", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], closed: true };
    const groups = [{ id: "g1", members: ["x"], name: "Not a nest group" }];
    expect(checkNestOverlaps(model([other], groups))).toEqual([]);
  });
});
