import { describe, expect, it } from "vitest";
import { solveSketch, type Constraint, type Entity } from "@sketchor/core";
import { DRAG_MAX_PARAMETERS, DragSolver } from "./dragSolve";

/** A drag in a huge sketch must not freeze the window, nor flicker between solved and unsolved frames. */

const chain = (n: number) => {
  const entities: Entity[] = Array.from({ length: n }, (_, i) => ({ id: `l${i}`, type: "line", a: { x: i, y: 0 }, b: { x: i + 1, y: 0 } }));
  const constraints: Constraint[] = entities.slice(1).map((e, i) => ({ id: `k${i}`, type: "coincident", a: { entityId: `l${i}`, point: "b" }, b: { entityId: e.id, point: "a" } }));
  return { entities, constraints };
};
const drag = { ref: { entityId: "l0", point: "b" as const }, to: { x: 1, y: 5 } };

describe("DragSolver", () => {
  it("solves an ordinary sketch every frame", () => {
    const { entities, constraints } = chain(5);
    const solver = new DragSolver();
    const grip = {};
    for (let i = 0; i < 3; i++) expect(solver.solve(grip, drag, (o) => solveSketch(entities, constraints, o))?.updates.length).toBeGreaterThan(0);
    expect(solver.isHeldBack(grip)).toBe(false);
  });

  it("does not try a sketch over the limit, and asks only once per drag", () => {
    const { entities, constraints } = chain(DRAG_MAX_PARAMETERS / 4 + 1);
    const solver = new DragSolver();
    const grip = {};
    let runs = 0;
    const run = (o: Parameters<typeof solveSketch>[2]) => (runs++, solveSketch(entities, constraints, o));
    expect(solver.solve(grip, drag, run)).toBeNull();
    expect(solver.solve(grip, drag, run)).toBeNull();
    expect(runs).toBe(1);
    expect(solver.isHeldBack(grip)).toBe(true);
    solver.solve({}, drag, run);
    expect(runs).toBe(2); // the next drag tries again
  });
});
