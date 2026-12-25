/**
 * The theme cards take one Tab stop, so the arrow keys are the only keyboard way to a card: one that cannot be
 * reached, or a key that jumps out of the grid, leaves a theme that keyboard users can never choose.
 */
import { describe, expect, it } from "vitest";
import { nextCard } from "./cardNavigation";

describe("nextCard", () => {
  it("walks every card with Right and back with Left, stopping at both ends", () => {
    for (let i = 0; i < 11; i++) {
      expect(nextCard(i, "ArrowRight", 11, 3)).toBe(Math.min(10, i + 1));
      expect(nextCard(i, "ArrowLeft", 11, 3)).toBe(Math.max(0, i - 1));
    }
  });

  it("keeps the column with Up and Down, and reaches a short last row", () => {
    expect(nextCard(1, "ArrowDown", 11, 3)).toBe(4);
    expect(nextCard(4, "ArrowUp", 11, 3)).toBe(1);
    expect(nextCard(1, "ArrowUp", 11, 3)).toBe(1);
    expect(nextCard(8, "ArrowDown", 11, 3)).toBe(10); // no card below: the last one
    expect(nextCard(9, "ArrowDown", 11, 3)).toBe(9);
  });

  it("goes to the ends with Home and End, never leaves the grid, and ignores other keys", () => {
    expect(nextCard(5, "Home", 11, 3)).toBe(0);
    expect(nextCard(5, "End", 11, 3)).toBe(10);
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) expect(nextCard(0, key, 1, 0)).toBe(0);
    for (const key of ["Enter", "Tab", "a", " "]) expect(nextCard(5, key, 11, 3)).toBeNull();
  });
});
