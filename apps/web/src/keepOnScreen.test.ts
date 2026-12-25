import { describe, expect, it } from "vitest";
import { shiftIntoView } from "./keepOnScreen";

/** A dropdown hung from a wrapped toolbar opened mostly outside the window, with its title and buttons out of reach. */
describe("shiftIntoView", () => {
  it("leaves a box that fits where it is", () => {
    expect(shiftIntoView(100, 500, 1200)).toBe(0);
  });

  it("brings either edge back inside", () => {
    expect(shiftIntoView(-66, 354, 1200)).toBe(74);
    expect(shiftIntoView(900, 1320, 1200)).toBe(-128);
  });

  it("shows the left edge of a box wider than the window, where its title is", () => {
    expect(100 + shiftIntoView(100, 700, 400)).toBe(8);
  });
});
