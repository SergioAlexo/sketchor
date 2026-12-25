/**
 * The number on screen is what gets cut. Units only change how a stored
 * millimetre is shown, so a wrong factor (an area needs it squared) is a wrong
 * dimension nobody notices until the part is in hand.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DISPLAY_UNITS, displayUnitToDxfCode, dxfCodeToDisplayUnit, factorFromMm, formatArea, formatLength, formatMass, formatVolume, loadDisplayUnit } from "./units";

describe("formatting", () => {
  it("shows one inch, square inch and cubic inch in every unit", () => {
    const mm = 25.4;
    expect(DISPLAY_UNITS.map((u) => formatLength(mm, u.id))).toEqual(["25.4mm", "2.54cm", "0.025m", "1in", "0.083ft"]);
    expect(DISPLAY_UNITS.map((u) => formatArea(mm ** 2, u.id))).toEqual(["645.16mm²", "6.452cm²", "0.001m²", "1in²", "0.007ft²"]);
    expect(formatVolume(mm ** 3, "in")).toBe("1in³");
    expect(formatVolume(1000, "cm")).toBe("1cm³");
  });

  it("never shows a negative zero", () => {
    expect(formatLength(-0.0001, "mm")).toBe("0mm");
    expect(formatArea(-0, "in")).toBe("0in²");
  });

  it("shows mass in the system of the length unit, small ones in the small unit", () => {
    expect([formatMass(1500, "mm"), formatMass(12, "m")]).toEqual(["1.5kg", "12g"]);
    expect([formatMass(453.59237, "in"), formatMass(28.349523125, "ft")]).toEqual(["1lb", "1oz"]);
  });
});

describe("DXF unit codes", () => {
  it("round-trips every display unit", () => {
    for (const { id } of DISPLAY_UNITS) expect(dxfCodeToDisplayUnit(displayUnitToDxfCode(id))).toBe(id);
  });

  it("shows other units in the nearest one, and has none for unitless or unknown codes", () => {
    expect([dxfCodeToDisplayUnit(9), dxfCodeToDisplayUnit(13), dxfCodeToDisplayUnit(21)]).toEqual(["in", "mm", "ft"]);
    for (const code of [0, 25, -1, Number.NaN]) expect(dxfCodeToDisplayUnit(code)).toBeNull();
  });

  it("agrees with the inch the exporter scales by", () => {
    expect(factorFromMm("in") * 25.4).toBeCloseTo(1, 15);
    expect(factorFromMm("ft") * 12 * 25.4).toBeCloseTo(1, 15);
  });
});

describe("the remembered unit", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stored = (getItem: () => string | null) => {
    vi.stubGlobal("localStorage", { getItem });
    return loadDisplayUnit();
  };

  it("is ignored when it is damaged or storage is blocked", () => {
    expect(stored(() => "ft")).toBe("ft");
    expect(stored(() => "furlong")).toBeNull();
    expect(stored(() => null)).toBeNull();
    expect(stored(() => { throw new Error("blocked"); })).toBeNull();
  });
});
