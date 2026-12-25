/**
 * The stroke font is what lettering becomes in laser and R12 output; a digit
 * that reads as something else is cut into the part.
 */
import { describe, expect, it } from "vitest";
import { textToStrokes } from "./font";

describe("stroke font digit 5", () => {
  it("leaves its bowl open on the lower left (it is not a 6 or a Cyrillic Б)", () => {
    const points = textToStrokes("5", { x: 0, y: 0 }, 1, 0).flat();
    // The closed glyph reached the leftmost edge half way up the bowl (y ≈ 0.3).
    expect(points.some((p) => p.x < 0.05 && p.y > 0.2 && p.y < 0.4)).toBe(false);
  });
});
