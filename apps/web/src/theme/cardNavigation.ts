/**
 * TH-03: where an arrow key takes the focus in a grid of `count` cards laid out in rows of `columns`; null for a key
 * that is not navigation. Left and Right run on across row ends, Up and Down stay in their column (from the last full
 * row Down goes to the last card), and nothing wraps around, so holding a key stops at the edge.
 */
export function nextCard(index: number, key: string, count: number, columns: number): number | null {
  const last = count - 1;
  const cols = Math.max(1, columns);
  switch (key) {
    case "ArrowRight":
      return Math.min(last, index + 1);
    case "ArrowLeft":
      return Math.max(0, index - 1);
    case "ArrowDown":
      return index + cols <= last ? index + cols : Math.floor(index / cols) < Math.floor(last / cols) ? last : index;
    case "ArrowUp":
      return index - cols >= 0 ? index - cols : index;
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}
