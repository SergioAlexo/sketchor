/**
 * "Read as inches" rescales everything that was just imported. A wrong factor
 * is a part cut 25.4 times too big or too small.
 */
import { describe, expect, it } from "vitest";
import type { Entity } from "@sketchor/core";
import { reinterpretFactor, svgImportUnits, svgReport } from "./importUnits";

const IN = 1, MM = 4, CM = 5;

describe("reinterpretFactor", () => {
  it("scales by the ratio of the two units, and there and back is no change", () => {
    expect(reinterpretFactor({ code: MM }, IN)).toBeCloseTo(25.4, 12);
    expect(reinterpretFactor({ code: CM }, MM)).toBeCloseTo(0.1, 12);
    expect(reinterpretFactor({ code: IN }, CM) * reinterpretFactor({ code: CM }, IN)).toBeCloseTo(1, 12);
  });

  it("starts from the file's real scale when that is not a DXF unit (an SVG at 96 dpi)", () => {
    const px = 25.4 / 96;
    expect(px * reinterpretFactor({ code: MM, fileUnitMm: px }, MM)).toBeCloseTo(1, 12);
  });

  it("treats an unknown code as millimetres", () => {
    expect(reinterpretFactor({ code: 0 }, MM)).toBe(1);
    expect(reinterpretFactor({ code: 999 }, IN)).toBeCloseTo(25.4, 12);
  });
});

describe("svgImportUnits", () => {
  it("marks a size the file never stated as assumed and re-readable", () => {
    const u = svgImportUnits({ source: "assumed", mmPerUserUnit: 25.4 / 96 } as Parameters<typeof svgImportUnits>[0]);
    expect(u).toEqual({ code: MM, source: "svg-assumed", fileUnitMm: 25.4 / 96 });
  });

  it("keeps a declared unit, and names the layer only for an overlay", () => {
    const declared = { source: "declared", insUnits: IN, mmPerUserUnit: 25.4 } as Parameters<typeof svgImportUnits>[0];
    expect(svgImportUnits(declared)).toEqual({ code: IN, source: "insunits" });
    expect(svgImportUnits(declared, "rev B")).toEqual({ code: IN, source: "insunits", layer: "rev B" });
  });
});

describe("svgReport", () => {
  it("counts entities by type", () => {
    const pt = { x: 0, y: 0 };
    const list: Entity[] = [{ id: "1", type: "line", a: pt, b: pt }, { id: "2", type: "circle", center: pt, radius: 1 }, { id: "3", type: "line", a: pt, b: pt }];
    expect(svgReport(list)).toEqual({ parsed: [{ type: "LINE", count: 2 }, { type: "CIRCLE", count: 1 }], skipped: [] });
    expect(svgReport([])).toEqual({ parsed: [], skipped: [] });
  });
});
