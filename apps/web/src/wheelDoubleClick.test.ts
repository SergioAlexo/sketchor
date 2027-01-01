import { describe, expect, it } from "vitest";
import { createWheelDoubleClick } from "./wheelDoubleClick";

/**
 * The wheel button both pans and, clicked twice, fits the view. If a short pan is taken for a click, the view jumps
 * away from what the user was moving to; that is the failure these cases guard against.
 */
describe("wheel double-click", () => {
  const click = (w: ReturnType<typeof createWheelDoubleClick>, x: number, y: number, at: number) => {
    w.down(x, y, at);
    return w.up(x, y);
  };

  it("fires on the second release, and a third click does not fire again", () => {
    const w = createWheelDoubleClick();
    expect(click(w, 10, 10, 0)).toBe(false);
    expect(click(w, 12, 11, 200)).toBe(true);
    expect(click(w, 12, 11, 400)).toBe(false);
    expect(click(w, 12, 11, 600)).toBe(true);
  });

  it("ignores two clicks that are far apart in time or place", () => {
    const w = createWheelDoubleClick();
    click(w, 10, 10, 0);
    expect(click(w, 10, 10, 900)).toBe(false);
    expect(click(w, 60, 10, 1000)).toBe(false);
  });

  it("never counts a drag, not even one that returns to its start", () => {
    const w = createWheelDoubleClick();
    click(w, 10, 10, 0);
    w.down(10, 10, 100);
    w.move(80, 10);
    w.move(10, 10);
    expect(w.up(10, 10)).toBe(false);
    expect(click(w, 10, 10, 200)).toBe(false);
  });

  it("counts a drag seen only at the release", () => {
    const w = createWheelDoubleClick();
    click(w, 10, 10, 0);
    w.down(10, 10, 100);
    expect(w.up(40, 10)).toBe(false);
  });

  it("forgets the first click when the press is cancelled", () => {
    const w = createWheelDoubleClick();
    click(w, 10, 10, 0);
    w.down(10, 10, 100);
    w.cancel();
    expect(click(w, 10, 10, 200)).toBe(false);
  });
});
