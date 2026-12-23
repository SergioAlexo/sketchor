/**
 * SK-08: a grouped logo that loses its shape when it is located by a dimension
 * is cut wrong, so the members must move as one body through solving, editing
 * and undo.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import type { Constraint } from "./constraints";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import { rotated, translated, type CircleEntity, type Entity, type LineEntity } from "./entities";
import { dist } from "./geometry";

const logo: Entity[] = [
  { id: "l", type: "line", a: { x: 100, y: 100 }, b: { x: 140, y: 110 } },
  { id: "c", type: "circle", center: { x: 120, y: 130 }, radius: 7 },
  { id: "p", type: "polyline", points: [{ x: 100, y: 100 }, { x: 100, y: 140 }, { x: 130, y: 150 }], closed: false, bulges: [0.4, 0] },
];

const build = () => {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const entity of logo) bus.execute({ type: "add-entity", entity });
  bus.execute({ type: "add-constraint", constraint: { id: "g", type: "rigid", entityIds: ["l", "c", "p"] } });
  const at = () => ({ l: doc.get("l") as LineEntity, c: doc.get("c") as CircleEntity, p: (doc.get("p") as { points: { x: number; y: number }[] }).points });
  /** Every distance between the members' points: the group's shape. */
  const shape = () => {
    const { l, c, p } = at();
    const points = [l.a, l.b, c.center, ...p];
    return points.flatMap((a, i) => points.slice(i + 1).map((b) => dist(a, b)));
  };
  const sameShape = (was: number[]) => shape().forEach((d, i) => expect(d).toBeCloseTo(was[i], 5));
  return { doc, bus, at, shape, sameShape };
};

describe("rigid groups", () => {
  it("has three degrees of freedom and is located by constraining any member", () => {
    const { doc, bus, at, shape, sameShape } = build();
    expect(bus.lastSolve?.dof).toBe(3);
    const was = shape();
    bus.execute({ type: "add-entity", entity: { id: "o", type: "point", p: { x: 0, y: 0 } } });
    bus.execute({ type: "add-constraint", constraint: { id: "fix", type: "fix", entityId: "o" } });
    bus.execute({ type: "add-constraint", constraint: { id: "at", type: "coincident", a: { entityId: "c", point: "center" }, b: { entityId: "o", point: "a" } } });
    bus.execute({ type: "add-constraint", constraint: { id: "h", type: "horizontal", entityId: "l" } });
    expect(at().c.center.x).toBeCloseTo(0, 6);
    expect(at().c.center.y).toBeCloseTo(0, 6);
    expect(at().l.a.y).toBeCloseTo(at().l.b.y, 6);
    sameShape(was);
    expect(bus.lastSolve).toMatchObject({ dof: 0, conflicts: [] });
    expect(doc.get("c")).toMatchObject({ radius: 7 });
  });

  it("carries the other members when one is moved or turned, and undoes in one step", () => {
    const { bus, doc, shape, sameShape } = build();
    const was = shape();
    const before = doc.all();
    bus.execute({ type: "update-entity", entity: rotated(translated(doc.get("l")!, 50, -20), { x: 0, y: 0 }, 0.6) });
    sameShape(was);
    bus.undo();
    expect([...doc.all()].sort((a, b) => a.id.localeCompare(b.id))).toEqual([...before].sort((a, b) => a.id.localeCompare(b.id)));
    bus.redo();
    sameShape(was);
  });

  it("does not move the rest when a member is reshaped, and keeps the group through DXF", () => {
    const { bus, doc } = build();
    const circle = doc.get("c");
    bus.execute({ type: "update-entity", entity: { ...(doc.get("l") as LineEntity), b: { x: 160, y: 100 } } });
    expect(doc.get("c")).toBe(circle);
    const back = parseDxf(entitiesToDxf2018(doc.all(), { constraints: doc.constraints() }));
    expect(back.constraints?.find((c: Constraint) => c.type === "rigid")).toMatchObject({ entityIds: ["l", "c", "p"] });
  });
});
