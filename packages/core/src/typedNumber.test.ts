/** A sum typed into a size field must come out in the right unit: an inch drawing off by 25.4 is a scrapped part. */
import { describe, expect, it } from "vitest";
import { typedNumber, type TypedNumberKind } from "./typedNumber";

const env = new Map([["w", 40], ["ang", Math.PI / 6]]);
const of = (text: string, kind: TypedNumberKind, unitToMm = 1) => {
  const r = typedNumber(text, kind, env, unitToMm);
  return r.ok ? r.value : r.error;
};

describe("typedNumber", () => {
  it("reads lengths in the display unit unless a unit or a variable says otherwise", () => {
    expect(of("1/2 + 1", "length", 25.4)).toBeCloseTo(38.1, 9);
    expect(of("10mm", "length", 25.4)).toBe(10);
    expect(of("w / 2", "length", 25.4)).toBe(20);
    expect(of("-3", "length")).toBe(-3);
    expect(of("0", "length")).toBe(0);
  });

  it("reads angles in degrees and gives back exactly what was typed", () => {
    for (const a of [0, 30, 45.5, -90, 359.999]) expect(of(String(a), "degrees")).toBe(a);
    expect(of("360/7*2", "degrees")).toBeCloseTo(720 / 7, 8);
    expect(of("ang", "degrees")).toBe(30);
    expect(of("90deg", "degrees")).toBe(90);
  });

  it("reads counts and factors as plain numbers", () => {
    expect(of("w/10", "number", 25.4)).toBe(4);
    expect(of("1e2", "number")).toBe(100);
  });

  it.each(["", "  ", "2 +", "nope", "1/0", "Infinity", "(", "2w"])("says what is wrong with %j", (text) => {
    for (const kind of ["length", "degrees", "number"] as const) expect(typeof of(text, kind)).toBe("string");
  });
});
