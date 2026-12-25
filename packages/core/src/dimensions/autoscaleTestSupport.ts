import type { SketchDocument } from "../document";
import { boundsOf } from "../dxf";

/** Bounds of the document's geometry (dimensions left out), for tests. */
export function dxfBoundsFor(doc: SketchDocument): { minX: number; minY: number; maxX: number; maxY: number } {
  return boundsOf(doc.all().filter((e) => e.type !== "dimension"))!;
}
