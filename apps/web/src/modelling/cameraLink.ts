import type { View } from "@sketchor/core";

/** The drawing canvas tells the 3D view under it where it looks, in the same frame it draws, so that the two never come apart. */
export interface CanvasView extends Pick<View, "scale" | "ox" | "oy"> {
  width: number;
  height: number;
}

let last: CanvasView = { scale: 1, ox: 0, oy: 0, width: 1, height: 1 };
const listeners = new Set<(v: CanvasView) => void>();

export const canvasView = (): CanvasView => last;

export function publishCanvasView(view: View, width: number, height: number): void {
  last = { scale: view.scale, ox: view.ox, oy: view.oy, width, height };
  for (const listener of listeners) listener(last);
}

export function onCanvasView(listener: (v: CanvasView) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
