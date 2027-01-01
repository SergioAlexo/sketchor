/**
 * Two quick clicks of the mouse wheel (middle button): "fit everything" in both the 2D and the 3D viewport. Browsers
 * send no `dblclick` for that button, and holding the wheel pans, so a press that moved must not count as a click.
 */

/** How far the pointer may wander during a click, and between the two, in pixels. */
const SLOP = 5;
/** Longest time between the two presses, ms. */
const MAX_GAP = 500;

interface Press {
  x: number;
  y: number;
  at: number;
}

export interface WheelDoubleClick {
  down(x: number, y: number, at: number): void;
  move(x: number, y: number): void;
  /** True when this release completes a double-click. */
  up(x: number, y: number): boolean;
  /** Forget everything: the press was taken away (pointercancel). */
  cancel(): void;
}

export function createWheelDoubleClick(): WheelDoubleClick {
  let press: Press | null = null;
  let previous: Press | null = null;
  const near = (p: Press, x: number, y: number) => Math.hypot(x - p.x, y - p.y) <= SLOP;
  const self: WheelDoubleClick = {
    down(x, y, at) {
      press = { x, y, at };
    },
    move(x, y) {
      // Once dragged it stays a drag, even if it ends where it began.
      if (press && !near(press, x, y)) self.cancel();
    },
    up(x, y) {
      self.move(x, y);
      const done = press;
      press = null;
      if (!done) return false;
      const double = previous !== null && done.at - previous.at <= MAX_GAP && near(previous, done.x, done.y);
      // A third click starts over instead of making a second pair.
      previous = double ? null : done;
      return double;
    },
    cancel() {
      press = null;
      previous = null;
    },
  };
  return self;
}
