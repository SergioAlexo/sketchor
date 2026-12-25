import { useLayoutEffect, type RefObject } from "react";

const MARGIN = 8;

/** How far to move a box right (or left, negative) so it lies inside a window `width` wide; its left edge wins. */
export function shiftIntoView(left: number, right: number, width: number, margin = MARGIN): number {
  if (left < margin) return margin - left;
  if (right > width - margin) return Math.max(width - margin - right, margin - left);
  return 0;
}

/** Keeps a dropdown inside the window: the toolbar wraps, so the button it hangs from can be near either edge. */
export function useKeepOnScreen(ref: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    const place = () => {
      const el = ref.current;
      if (!el) return;
      el.style.translate = "none";
      const box = el.getBoundingClientRect();
      const shift = shiftIntoView(box.left, box.right, window.innerWidth);
      if (shift !== 0) el.style.translate = `${shift}px 0`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [ref]);
}
