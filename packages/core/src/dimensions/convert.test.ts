/**
 * D-02c: converting hand-made dimensions deletes lines from the user's drawing.
 * A part edge taken for an extension line, or a wrong number accepted, damages
 * the drawing silently, so most of this pins what must be left alone.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { linearDimension } from "../dimension";
import { SketchDocument } from "../document";
import type { DimensionEntity, Entity, LineEntity } from "../entities";
import type { Point } from "../geometry";
import "../kinds/builtin";
import { convertHandMadeDimensions } from "./convert";
import { layoutOf } from "./resolve";

const P = (x: number, y: number): Point => ({ x, y });
const line = (id: string, a: Point, b: Point): LineEntity => ({ id, type: "line", a, b });
const text = (id: string, at: Point, t: string, rotation = 0): Entity => ({ id, type: "text", at, text: t, height: 2.5, rotation });

/** What the old dimension tool drew. */
function handMade(prefix: string, a: Point, b: Point, label: string, offset = 10): Entity[] {
  const d = linearDimension(a, b, { offset, textHeight: 2.5, label });
  return [...d.lines.map(([p, q], i) => line(`${prefix}${i}`, p, q)), { id: `${prefix}t`, type: "text", ...d.text } as Entity];
}

function drawing(...parts: Entity[]) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const entity of parts) bus.execute({ type: "add-entity", entity });
  const run = (ids = doc.all().map((e) => e.id)) => {
    const r = convertHandMadeDimensions(doc, ids);
    if (r.command) bus.execute(r.command);
    return r;
  };
  const dims = () => doc.all().filter((e): e is DimensionEntity => e.type === "dimension");
  const shown = () => dims().map((d) => layoutOf(d, doc).text?.text).sort();
  return { doc, bus, run, dims, shown };
}
const snapshot = (doc: SketchDocument) => JSON.stringify(doc.all().slice().sort((a, b) => a.id.localeCompare(b.id)));

describe("convertHandMadeDimensions", () => {
  it("replaces the old tool's lines and text by one dimension attached to the part, in one undo step", () => {
    const edge = line("edge", P(0, 0), P(120, 0));
    const { doc, bus, run, dims, shown } = drawing(edge, ...handMade("d", P(0, 0), P(120, 0), "120 mm"));
    bus.execute({ type: "group-entities", groupId: "g", ids: ["d0", "d1", "d2", "d3", "d4", "dt"] });
    const before = snapshot(doc);
    expect(run().skipped).toBe(0);
    expect(doc.all().map((e) => e.type).sort()).toEqual(["dimension", "line"]);
    expect(shown()).toEqual(["120 mm"]);
    expect(dims()[0].refs?.slice(0, 2)).toEqual([{ entityId: "edge", point: "a" }, { entityId: "edge", point: "b" }]);
    expect(dims()[0].defPoints[2].y).toBeCloseTo(10, 9);
    expect(doc.groups()).toHaveLength(0);
    bus.execute({ type: "update-entity", entity: { ...edge, b: P(150, 0) } });
    expect(shown()).toEqual(["150 mm"]);
    bus.undo();
    bus.undo();
    expect(snapshot(doc)).toBe(before);
    expect(doc.groups()).toHaveLength(1);
  });

  it("keeps upright, sloped, comma-decimal, grouped-digit and inch values as they were written", () => {
    const cases: [Point, string][] = [[P(0, 50), "50"], [P(30, 40), "50.0"], [P(12.5, 0), "12,5"], [P(1200, 0), "1 200"], [P(50.8, 0), '2.00"'], [P(76.2, 0), "3 in"], [P(80, 0), "2x 80 TYP"]];
    for (const [to, label] of cases) {
      const { run, dims, shown } = drawing(...handMade("d", P(0, 0), to, label));
      run();
      expect(dims(), label).toHaveLength(1);
      expect(shown()[0], label).toBe(label === "1 200" ? "1200" : label);
    }
  });

  it("does not touch an edge with its length written beside it", () => {
    const { doc, run } = drawing(line("edge", P(0, 0), P(100, 0)), text("t", P(45, 1), "100"));
    const before = snapshot(doc);
    expect(run()).toEqual({ command: null, created: [], skipped: 1 });
    expect(snapshot(doc)).toBe(before);
  });

  it("does not take the sides of a rectangle for extension lines, however near the text is to an end", () => {
    const sides = [line("l", P(0, 0), P(0, 40)), line("r", P(100, 0), P(100, 40)), line("b", P(0, 0), P(100, 0)), line("t", P(0, 40), P(100, 40))];
    for (const y of [20, 35, 40]) {
      const { run } = drawing(...sides, line("d", P(0, y), P(100, y)), text("n", P(45, y + 1), "100"));
      expect(run().command, `y ${y}`).toBeNull();
    }
  });

  it("does not take short edges of the part for arrow heads", () => {
    const { run } = drawing(line("e", P(0, 0), P(100, 0)), line("c1", P(0, 0), P(-2, 2)), line("s1", P(-2, 2), P(-2, 40)), line("c2", P(100, 0), P(102, 2)), line("s2", P(102, 2), P(102, 40)), text("n", P(45, 1), "100"));
    expect(run().command).toBeNull();
  });

  it("does not convert a number that is not the length, a diameter, an angle or an ambiguous text", () => {
    for (const label of ["95", "%%c100", "R100", "100°", "100 x 100", "1/100", "SEE NOTE"]) {
      const { run } = drawing(...handMade("d", P(0, 0), P(100, 0), label));
      expect(run().command, label).toBeNull();
    }
  });

  it("accepts arrow heads without extension lines, and removes them", () => {
    const arrow = (id: string, x: number, s: number): Entity => ({ id, type: "polyline", closed: true, points: [P(x, 10), P(x + 2.5 * s, 10.4), P(x + 2.5 * s, 9.6)] });
    const { doc, run, dims } = drawing(line("d", P(0, 10), P(100, 10)), arrow("a1", 0, 1), arrow("a2", 100, -1), text("n", P(45, 11), "100"));
    run();
    expect(doc.all()).toHaveLength(1);
    expect(dims()[0].defPoints[0]).toEqual(P(0, 10));
  });

  it("converts a chain sharing extension lines; one that stays hand-made keeps its lines", () => {
    const parts = (second: string) => [...handMade("a", P(0, 0), P(50, 0), "50"), ...handMade("b", P(50, 0), P(80, 0), second)];
    const both = drawing(...parts("30"));
    both.run();
    expect(both.shown()).toEqual(["30", "50"]);
    expect(both.doc.all()).toHaveLength(2);
    const one = drawing(...parts("31"));
    expect(one.run().skipped).toBe(1);
    expect(one.shown()).toEqual(["50"]);
    for (const id of ["b0", "b1", "b2", "bt"]) expect(one.doc.get(id), id).toBeDefined();
  });

  it("uses and deletes only what is selected, and converting again does nothing", () => {
    const { doc, run } = drawing(...handMade("a", P(0, 0), P(50, 0), "50"), ...handMade("b", P(0, 100), P(70, 100), "70"));
    run(["a0", "a1", "a2", "a3", "a4", "at"]);
    expect(doc.get("b2")).toBeDefined();
    run();
    expect(doc.all().every((e) => e.type === "dimension")).toBe(true);
    expect(run().command).toBeNull();
  });

  it("text moved aside stays where it was put, and its height is kept", () => {
    const parts = handMade("d", P(0, 0), P(100, 0), "100").map((e) => (e.type === "text" ? { ...e, at: P(80, 14), height: 4 } : e));
    const { run, dims } = drawing(...parts);
    run();
    expect(dims()[0].textPos!.x).toBeGreaterThan(80);
    expect(dims()[0].overrides?.textHeight).toBe(4);
  });
});
