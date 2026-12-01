import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { DimensionEntity, Entity } from "../entities";
import { dstyleXdata, overridesFromDstyle, readDstyleXdata } from "./dxfOverrides";
import { dimStyleOf, dimStyleRecord, DEFAULT_DIM_STYLE } from "./style";

/**
 * A drawing from AutoCAD with one dimension changed by hand (bigger text, a different tolerance) must show that
 * change here, and a file written here must show it there. Lost overrides print the wrong tolerance on a part.
 */
const dim = (overrides?: DimensionEntity["overrides"]): DimensionEntity => ({ id: "d1", type: "dimension", kind: "linear", defPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }], angle: 0, ...(overrides ? { overrides } : {}) }) as DimensionEntity;
const OVER = { textHeight: 7, arrowSize: 4, decimals: 3, tolMode: "deviation", tolPlus: 0.2, tolMinus: 0.1, suffix: " mm" } as const;

/** The file with the Sketchor record hidden, as another program would have written it. */
const foreign = (text: string) => text.replace("SKETCHOR_DATA", "OTHER_DATA");
const dimsOf = (text: string) => parseDxf(text).entities.filter((e): e is DimensionEntity => e.type === "dimension");

describe("dimension style overrides in DXF", () => {
  for (const [label, insUnits, scale] of [["mm", 4, 1], ["inch", 1, 1 / 25.4], ["cm", 5, 0.1]] as const) {
    it(`round-trips overrides through ACAD XDATA in a ${label} file`, () => {
      const text = entitiesToDxf2018([dim(OVER) as Entity], { insUnits, scale });
      expect(text).toContain("1000\nDSTYLE\n1002\n{\n");
      const [back] = dimsOf(foreign(text));
      const got = back.overrides!;
      expect(got.textHeight).toBeCloseTo(7, 5);
      expect(got.arrowSize).toBeCloseTo(4, 5);
      expect(got).toMatchObject({ decimals: 3, tolMode: "deviation", suffix: " mm" });
      expect(got.tolPlus).toBeCloseTo(0.2, 6);
      expect(got.tolMinus).toBeCloseTo(0.1, 6);
      // Nothing that was not overridden comes back as an override.
      expect(Object.keys(got).sort()).toEqual(Object.keys(OVER).sort());
    });
  }

  it("writes nothing for a dimension without overrides, and reads none", () => {
    const text = entitiesToDxf2018([dim() as Entity], { insUnits: 4, scale: 1 });
    expect(text).not.toContain("DSTYLE\n1002");
    expect(dimsOf(foreign(text))[0].overrides).toBeUndefined();
  });

  it("a Sketchor file keeps its own exact record", () => {
    const [back] = dimsOf(entitiesToDxf2018([dim({ textHeight: 7 }) as Entity], { insUnits: 4, scale: 1 }));
    expect(back.overrides).toEqual({ textHeight: 7 });
  });

  it("an override that only changes the tolerance mode keeps the style's own limits", () => {
    const base = dimStyleRecord({ ...DEFAULT_DIM_STYLE, name: "T", tolPlus: 0.5, tolMinus: 0.5 });
    const got = overridesFromDstyle(base, [{ code: 71, value: "1" }, { code: 72, value: "0" }]);
    expect(dimStyleOf(base, got)).toMatchObject({ tolMode: "symmetric", tolPlus: 0.5 });
  });

  it("survives damaged lists", () => {
    const head = [{ code: 1001, value: "ACAD" }, { code: 1000, value: "DSTYLE" }];
    expect(readDstyleXdata(head)).toEqual([]);
    expect(readDstyleXdata([...head, { code: 1002, value: "{" }, { code: 1070, value: "140" }])).toEqual([]);
    expect(readDstyleXdata([...head, { code: 1002, value: "{" }, { code: 1070, value: "140" }, { code: 1010, value: "1" }])).toEqual([]);
    expect(readDstyleXdata([...head, { code: 1002, value: "{" }, { code: 1070, value: "342" }, { code: 1005, value: "ff" }, { code: 1002, value: "}" }], () => "_OPEN")).toEqual([{ code: 5, value: "_OPEN" }]);
    expect(dstyleXdata(undefined, {})).toBe("");
  });
});
