/**
 * SK-01: autoscale resizes the whole sketch from its first dimension. If the rule fires when a second dimension, a
 * fixed point or an angle is present, typing a value silently resizes parts the user had already sized.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { dxfBoundsFor } from "./autoscaleTestSupport";
import type { DimensionEntity, Entity } from "../entities";
import { autoscaleBlocker, autoscaleCommands, autoscaleFactor } from "./autoscale";

const line = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const lengthDim = (id: string, lineId: string, a: [number, number], b: [number, number], driving = false): DimensionEntity => ({
  id,
  type: "dimension",
  kind: "aligned",
  defPoints: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, { x: a[0], y: a[1] + 10 }],
  refs: [{ entityId: lineId, point: "a" }, { entityId: lineId, point: "b" }, null],
  driving,
  ...(driving ? { value: 50 } : {}),
}) as DimensionEntity;

function rectangle(extra: Entity[] = []) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const e of [line("bottom", 0, 0, 100, 0), line("right", 100, 0, 100, 50), line("top", 100, 50, 0, 50), line("left", 0, 50, 0, 0), lengthDim("w", "bottom", [0, 0], [100, 0]), ...extra]) bus.execute({ type: "add-entity", entity: e });
  return { doc, bus };
}

describe("autoscale", () => {
  it("scales the whole sketch about its centre and records the value, in one undo step", () => {
    const { doc, bus } = rectangle();
    expect(autoscaleBlocker(doc, "w")).toBeNull();
    bus.execute(autoscaleCommands(doc, "w", 200)!);
    const b = dxfBoundsFor(doc);
    expect([b.maxX - b.minX, b.maxY - b.minY]).toEqual([expect.closeTo(200, 6), expect.closeTo(100, 6)]);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(50, 6); // about the centre, not the origin
    expect(doc.get("w")).toMatchObject({ driving: true, value: 200 });
    bus.undo();
    expect(dxfBoundsFor(doc)).toMatchObject({ minX: 0, maxX: 100, minY: 0, maxY: 50 });
    expect(doc.get("w")).toMatchObject({ driving: false });
  });

  it("says beforehand by how much, exactly when it would scale", () => {
    const { doc, bus } = rectangle();
    expect(autoscaleFactor(doc, "w", 250)).toBeCloseTo(2.5, 9);
    for (const v of [100, 0, -5, NaN]) expect([autoscaleFactor(doc, "w", v), autoscaleCommands(doc, "w", v)]).toEqual([null, null]);
    bus.execute(autoscaleCommands(doc, "w", 250)!);
    // Now it drives; retyping it still scales, until another size exists.
    expect(autoscaleFactor(doc, "w", 125)).toBeCloseTo(0.5, 9);
    bus.execute({ type: "add-entity", entity: { ...lengthDim("h", "right", [100, 0], [100, 50], true), value: 125 } as Entity });
    expect(autoscaleFactor(doc, "w", 125)).toBeNull();
  });

  it("does not apply with a second length dimension, a fix, or on an angle", () => {
    const second = rectangle([lengthDim("h", "right", [100, 0], [100, 50], true)]);
    expect(autoscaleBlocker(second.doc, "w")).toMatch(/another dimension/);
    expect(autoscaleCommands(second.doc, "w", 200)).toBeNull();

    const fixed = rectangle();
    fixed.bus.execute({ type: "add-constraint", constraint: { id: "f", type: "fix", entityId: "left" } });
    expect(autoscaleBlocker(fixed.doc, "w")).toMatch(/fixed/);

    const angular = rectangle([{ id: "a", type: "dimension", kind: "angular2l", defPoints: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], targets: ["bottom", "left"], driving: false } as DimensionEntity]);
    expect(autoscaleBlocker(angular.doc, "a")).toMatch(/angle/);
  });

  it("a reference dimension counts as not defining scale, and no-op values change nothing", () => {
    const { doc } = rectangle([lengthDim("ref", "right", [100, 0], [100, 50], false)]);
    expect(autoscaleBlocker(doc, "w")).toBeNull();
    expect(autoscaleCommands(doc, "w", 100)).toBeNull();
    expect(autoscaleCommands(doc, "w", 0)).toBeNull();
    expect(autoscaleCommands(doc, "w", Number.NaN)).toBeNull();
  });

  it("moves a dimension that has no references with the geometry without growing its text size", () => {
    const loose = { id: "free", type: "dimension", kind: "aligned", defPoints: [{ x: 0, y: 50 }, { x: 100, y: 50 }, { x: 50, y: 60 }], driving: false, scale: 2 } as DimensionEntity;
    const { doc, bus } = rectangle([loose]);
    bus.execute(autoscaleCommands(doc, "w", 200)!);
    const moved = doc.get("free") as DimensionEntity;
    expect(Math.abs(moved.defPoints[1].x - moved.defPoints[0].x)).toBeCloseTo(200, 6);
    expect(moved.scale).toBe(2);
  });
});
