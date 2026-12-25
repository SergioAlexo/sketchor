/**
 * SK-06: dropping a point onto something should tie that point only, once.
 */
import { describe, expect, it } from "vitest";
import type { LineEntity } from "./entities";
import { dragConstraints } from "./inference";

const line = (id: string, ax: number, ay: number, bx: number, by: number): LineEntity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

describe("dragConstraints", () => {
  const base = line("base", 0, 0, 100, 0);
  const ref = { entityId: "d", point: "a" as const };

  it("ties the dropped end to the point or curve it landed on, and nothing else", () => {
    // The far end also touches `base`, but it was not the one dragged.
    const onEnd = dragConstraints(line("d", 100, 0, 30, 0), ref, [base], []);
    expect(onEnd).toEqual([expect.objectContaining({ type: "coincident", a: ref, b: { entityId: "base", point: "b" } })]);
    expect(dragConstraints(line("d", 20, 0, 20, 50), ref, [base], [])).toEqual([expect.objectContaining({ type: "point-on-curve", entityId: "base" })]);
    expect(dragConstraints(line("d", 20, 5, 20, 50), ref, [base], [])).toEqual([]);
  });

  it("adds nothing to a point that is already tied", () => {
    const held = dragConstraints(line("d", 100, 0, 30, 40), ref, [base], []);
    expect(dragConstraints(line("d", 100, 0, 30, 40), ref, [base], held)).toEqual([]);
  });
});
