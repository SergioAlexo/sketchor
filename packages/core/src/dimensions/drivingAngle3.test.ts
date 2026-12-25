/**
 * D-02b: typing a value into a three-point angle or an arc length dimension
 * must move the geometry to it, the way round it was measured.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { ArcEntity, DimensionEntity, Entity, LineEntity } from "../entities";
import { measureOf } from "./resolve";

const P = (x: number, y: number) => ({ x, y });

function build(entities: Entity[], dim: DimensionEntity) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const entity of [...entities, dim]) bus.execute({ type: "add-entity", entity });
  const measure = () => measureOf(doc.get("d") as DimensionEntity, { get: (id) => doc.get(id), getRecord: () => undefined, tablesRevision: 0 });
  const drive = (value: number) => bus.execute({ type: "update-entity", entity: { ...(doc.get("d") as DimensionEntity), driving: true, value } });
  return { doc, bus, measure, drive };
}

const lines: LineEntity[] = [
  { id: "u", type: "line", a: P(0, 0), b: P(20, 0) },
  { id: "w", type: "line", a: P(0, 0), b: P(0, 20) },
];
const angle = (at: { x: number; y: number }): DimensionEntity => ({
  id: "d",
  type: "dimension",
  kind: "angular3p",
  defPoints: [P(0, 0), P(20, 0), P(0, 20), at],
  refs: [{ entityId: "u", point: "a" }, { entityId: "u", point: "b" }, { entityId: "w", point: "b" }],
  driving: false,
});

describe("driving three-point angle", () => {
  for (const [name, at, from, to] of [
    ["inside", P(7, 7), 90, 60],
    ["reflex", P(-7, -7), 270, 300],
  ] as const) {
    it(`holds the ${name} angle at the typed value`, () => {
      const { measure, drive, bus } = build(lines, angle(at));
      expect(measure()).toBeCloseTo((from * Math.PI) / 180, 6);
      drive((to * Math.PI) / 180);
      expect(bus.lastSolve?.status).not.toBe("conflict");
      expect(measure()).toBeCloseTo((to * Math.PI) / 180, 6);
      bus.undo();
      expect(measure()).toBeCloseTo((from * Math.PI) / 180, 6);
    });
  }
});

describe("driving arc length", () => {
  for (const ccw of [true, false]) {
    it(`sets the length of a ${ccw ? "counterclockwise" : "clockwise"} arc`, () => {
      const arc: ArcEntity = { id: "r", type: "arc", center: P(0, 0), radius: 10, startAngle: 0, endAngle: Math.PI / 2, ccw };
      const { measure, drive, bus } = build([arc], { id: "d", type: "dimension", kind: "arclength", target: "r", defPoints: [P(0, 0), P(10, 0), P(0, 10), P(9, 9)], driving: false });
      const wanted = measure() * 1.2;
      drive(wanted);
      expect(bus.lastSolve?.status).not.toBe("conflict");
      expect(measure()).toBeCloseTo(wanted, 5);
    });
  }
});
