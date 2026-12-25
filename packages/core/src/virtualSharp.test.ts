/**
 * SK-07: after a fillet, a 40 mm dimension must still read 40 to the corner the
 * part was designed around, and the sketch must not become over-constrained.
 */
import { filletCorners, filletPolylineCorner } from "./fillet";
import { polylineCornerCommands, virtualSharpExtensions } from "./virtualSharp";
import type { PolylineEntity } from "./entities";
import type { PointRef } from "./constraints";
import { describe, expect, it } from "vitest";
import { CommandBus, type Command } from "./commands";
import { SketchDocument } from "./document";
import { measureOf } from "./dimensions/resolve";
import type { DimensionEntity, LineEntity, PointEntity } from "./entities";
import { filletConstraints } from "./associative";
import { filletLines } from "./fillet";
import { virtualSharpCommands } from "./virtualSharp";

const bottom: LineEntity = { id: "h", type: "line", a: { x: 0, y: 0 }, b: { x: 40, y: 0 } };
const side: LineEntity = { id: "v", type: "line", a: { x: 40, y: 0 }, b: { x: 40, y: 20 } };

function fillet(withDimension: boolean) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const entity of [bottom, side]) bus.execute({ type: "add-entity", entity });
  bus.execute({ type: "add-constraint", constraint: { id: "j", type: "coincident", a: { entityId: "h", point: "b" }, b: { entityId: "v", point: "a" } } });
  const dim: DimensionEntity = {
    id: "d",
    type: "dimension",
    kind: "aligned",
    defPoints: [bottom.a, bottom.b, { x: 20, y: -10 }],
    refs: [{ entityId: "h", point: "a" }, { entityId: "h", point: "b" }],
    driving: true,
    value: 40,
  };
  if (withDimension) bus.execute({ type: "add-entity", entity: dim });
  const r = filletLines(bottom, side, 5, { x: 10, y: 0 }, { x: 40, y: 10 })!;
  const arc = { ...r.arc!, id: "arc" };
  const commands: Command[] = [
    { type: "update-entity", entity: r.line1 },
    { type: "update-entity", entity: r.line2 },
    { type: "add-entity", entity: arc },
    ...virtualSharpCommands(doc, [bottom, side], [r.line1, r.line2]),
    ...filletConstraints(r.line1, r.line2, arc, true).map((constraint): Command => ({ type: "add-constraint", constraint })),
  ];
  bus.execute({ type: "batch", commands });
  return { doc, bus };
}

describe("virtualSharpCommands", () => {
  it("keeps a dimension on the corner, with no conflicts, in one undo step", () => {
    const { doc, bus } = fillet(true);
    expect(bus.lastSolve!.conflicts).toEqual([]);
    const sharp = doc.all().find((e): e is PointEntity => e.type === "point")!;
    expect(sharp).toMatchObject({ construction: true });
    expect(sharp.p.x).toBeCloseTo(40, 6);
    expect(sharp.p.y).toBeCloseTo(0, 6);
    expect(measureOf(doc.get("d") as DimensionEntity, doc)).toBeCloseTo(40, 6);
    bus.undo();
    expect(doc.all().map((e) => e.id).sort()).toEqual(["d", "h", "v"]);
    expect(doc.constraints().map((c) => c.id)).toEqual(["j"]);
  });

  it("only drops the old joint when nothing measures to the corner", () => {
    const { doc, bus } = fillet(false);
    expect(doc.all().some((e) => e.type === "point")).toBe(false);
    expect(doc.getConstraint("j")).toBeUndefined();
    expect(bus.lastSolve!.conflicts).toEqual([]);
  });
});

describe("virtual sharps on polyline corners", () => {
  const square: PolylineEntity = { id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 30 }, { x: 0, y: 30 }], closed: true };
  const vertex = (index: number) => ({ entityId: "p", point: "vertex" as const, index });

  const build = (cut: (pl: PolylineEntity) => { polyline: PolylineEntity; cut: number[] }) => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: square });
    // The diagonal across two corners, and a later vertex that will be renumbered.
    bus.execute({ type: "add-constraint", constraint: { id: "d", type: "distance", a: vertex(0), b: vertex(2), value: 50 } });
    bus.execute({ type: "add-constraint", constraint: { id: "w", type: "distance", a: vertex(2), b: vertex(3), value: 40 } });
    const { polyline, cut: corners } = cut(square);
    bus.execute({ type: "batch", commands: [{ type: "update-entity", entity: polyline }, ...polylineCornerCommands(doc, [{ before: square, cut: corners }])] });
    const at = (id: string, side: "a" | "b") => {
      const ref = (doc.getConstraint(id) as { a: PointRef; b: PointRef })[side];
      const e = doc.get(ref.entityId)!;
      return e.type === "point" ? e.p : (e as PolylineEntity).points[ref.index!];
    };
    return { doc, bus, at };
  };

  it("keeps the diagonal on the sharp corners and renumbers the rest, with a solvable sketch", () => {
    const { bus, at } = build((pl) => ({ polyline: filletPolylineCorner(pl, 2, 5)!, cut: [2] }));
    expect(at("d", "b")).toEqual({ x: 40, y: 30 });
    expect(at("w", "a")).toEqual({ x: 40, y: 30 });
    expect(at("w", "b")).toEqual({ x: 0, y: 30 });
    expect(bus.lastSolve?.status).not.toBe("conflict");
    expect(bus.lastSolve?.updates).toEqual([]);
  });

  it("draws an extension from each cut leg to the old corner", () => {
    const { doc } = build((pl) => ({ polyline: filletPolylineCorner(pl, 2, 5)!, cut: [2] }));
    const lines = virtualSharpExtensions(doc);
    expect(lines.map((l) => l.b)).toEqual([{ x: 40, y: 30 }, { x: 40, y: 30 }]);
    expect(lines.map((l) => `${l.a.x},${l.a.y}`).sort()).toEqual(["35,30", "40,25"]);
  });

  it("works with every corner rounded at once, and undoes in one step", () => {
    const { doc, bus, at } = build((pl) => filletCorners(pl, 5));
    for (const [id, side, p] of [["d", "a", { x: 0, y: 0 }], ["d", "b", { x: 40, y: 30 }], ["w", "b", { x: 0, y: 30 }]] as const) expect(at(id, side)).toEqual(p);
    expect(bus.lastSolve?.updates).toEqual([]);
    bus.undo();
    expect(doc.all()).toEqual([square]);
  });
});
