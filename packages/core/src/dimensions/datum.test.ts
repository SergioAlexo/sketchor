/**
 * D-06: a datum feature symbol says which surface a frame's letter means. The triangle has to sit flat on that
 * surface with the line square to it, or the letter points at nothing; and a letter given twice names two datums.
 */
import { describe, expect, it } from "vitest";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { DimensionEntity, Entity } from "../entities";
import "../kinds/builtin";
import { arrowShape } from "./arrows";
import { buildDatumFeature, nextDatumLetter } from "./leaderOps";
import { layoutOf } from "./resolve";

const P = (x: number, y: number) => ({ x, y });
const line = (bx: number, by: number): Entity => ({ id: "l", type: "line", a: P(0, 0), b: P(bx, by) });

describe("datum feature symbol", () => {
  it.each([
    ["a flat edge", line(40, 0), P(10, 0), P(17, 12), P(10, 12)],
    ["its other side", line(40, 0), P(10, 0), P(3, -9), P(10, -9)],
    ["an upright edge", line(0, 40), P(0, 10), P(8, 15), P(8, 10)],
    ["a circle", { id: "c", type: "circle", center: P(0, 0), radius: 5 } as Entity, P(5, 0), P(12, 3), P(12, 0)],
  ])("stands square to %s", (_name, surface, tip, to, end) => {
    const d = buildDatumFeature("A", tip, to, surface)!;
    expect(d.defPoints[1].x).toBeCloseTo(end.x, 6);
    expect(d.defPoints[1].y).toBeCloseTo(end.y, 6);
  });

  it("puts the triangle's base on the surface and the letter in a square at the end of the line", () => {
    const l = layoutOf(buildDatumFeature("B", P(10, 0), P(10, 12), line(40, 0))!, null);
    expect(l.fills).toHaveLength(1);
    expect(l.fills[0].filter((p) => Math.abs(p.y) < 1e-9).length).toBeGreaterThanOrEqual(2);
    const box = l.lines.at(-1)!;
    expect(Math.min(...box.map((p) => p.y))).toBeCloseTo(12, 9); // starts where the line ends
    expect(l.text).toMatchObject({ text: "B" });
    expect(l.text!.at.x).toBeCloseTo(10, 9);
    expect(l.text!.at.y).toBeCloseTo((Math.min(...box.map((p) => p.y)) + Math.max(...box.map((p) => p.y))) / 2, 9);
  });

  it("a slanted line still ends on the edge of the box", () => {
    const l = layoutOf(buildDatumFeature("A", P(0, 0), P(10, 5), null)!, null);
    expect(Math.min(...l.lines.at(-1)!.map((p) => p.x))).toBeCloseTo(10, 9);
  });

  it("is nothing without room for a line, and leaves balloons as they were", () => {
    expect(buildDatumFeature("A", P(10, 0), P(20, 0), line(40, 0))).toBeNull();
    const balloon = { ...buildDatumFeature("A", P(0, 0), P(0, 10), null)!, overrides: undefined };
    expect(layoutOf(balloon, null).text!.at.x).toBeGreaterThan(1); // beside its attach point
  });

  it("letters count up past the ones in use and skip I, O and Q", () => {
    const of = (l: string) => buildDatumFeature(l, P(0, 0), P(0, 9), null)!;
    expect(nextDatumLetter([])).toBe("A");
    expect(nextDatumLetter([..."ABCDEFGH"].map(of))).toBe("J");
    expect(nextDatumLetter([..."ABCDEFGHJKLMNPRSTUVWXYZ"].map(of))).toBe("AA");
    expect(nextDatumLetter([of("B")])).toBe("A");
  });

  it("comes back from a DXF as the same symbol", () => {
    const doc = new SketchDocument();
    const d = { ...buildDatumFeature("C", P(10, 0), P(10, 12), line(40, 0))!, id: "d" };
    for (const e of [line(40, 0), d]) doc._put(e);
    const back = parseDxf(entitiesToDxf2018(doc.all())).entities.find((e): e is DimensionEntity => e.type === "dimension")!;
    expect(back).toMatchObject({ kind: "leader", balloon: "square", landing: 0, textOverride: "C", overrides: { leaderArrow: "datumFilled" } });
    expect(layoutOf(back, null)).toEqual(layoutOf(d, null));
  });
});

describe("datum arrow heads", () => {
  it("rest their base on the tip and point back along the line", () => {
    for (const kind of ["datumFilled", "datumBlank"] as const) {
      const s = arrowShape(kind, P(0, 0), P(0, 1), 3, 20);
      const tri = [...s.fills, ...s.lines][0];
      expect(tri.filter((p) => Math.abs(p.y) < 1e-9)).toHaveLength(3); // two corners, the first repeated to close
      expect(Math.max(...tri.map((p) => p.y))).toBeCloseTo(3, 9);
    }
  });
});
