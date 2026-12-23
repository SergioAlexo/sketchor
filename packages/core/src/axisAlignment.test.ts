/**
 * SK-16: removing axis alignment must leave the shape as it was - a rectangle
 * that can now turn, not one that can now skew.
 */
import { describe, expect, it } from "vitest";
import { removeAxisAlignment } from "./axisAlignment";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { LineEntity } from "./entities";

const line = (id: string, ax: number, ay: number, bx: number, by: number): LineEntity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

describe("removeAxisAlignment", () => {
  it("lets a rectangle rotate while staying a rectangle, in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const sides = [line("s", 0, 0, 40, 0), line("e", 40, 0, 40, 20), line("n", 40, 20, 0, 20), line("w", 0, 20, 0, 0)];
    for (const entity of sides) bus.execute({ type: "add-entity", entity });
    for (const [i, id] of ["s", "e", "n", "w"].entries()) bus.execute({ type: "add-constraint", constraint: { id: `k${i}`, type: i % 2 ? "vertical" : "horizontal", entityId: id } });
    const dof = bus.lastSolve!.dof;

    let n = 0;
    bus.execute({ type: "batch", commands: removeAxisAlignment(doc.constraints(), [], () => `new${n++}`) });
    expect(doc.constraints().map((c) => c.type).sort()).toEqual(["parallel", "parallel", "perpendicular"]);
    expect(bus.lastSolve!.dof).toBe(dof + 1);
    expect(bus.lastSolve!.conflicts).toEqual([]);
    expect(doc.get("s")).toEqual(sides[0]);

    bus.undo();
    expect(doc.constraints().map((c) => c.id).sort()).toEqual(["k0", "k1", "k2", "k3"]);
  });

  it("keeps to the given entities and does nothing without H/V", () => {
    expect(removeAxisAlignment([{ id: "a", type: "horizontal", entityId: "x" }], ["y"])).toEqual([]);
    expect(removeAxisAlignment([{ id: "a", type: "fix", entityId: "x" }])).toEqual([]);
  });
});
