import type { Point } from "./types";

/**
 * The nested layout's layer scheme (N-31), used by both engines: separate layers so DXF
 * export can put outer-profile cuts, hole cuts and part-number labels on
 * their own DXF layers, per this codebase's "one drawing, three renderings"
 * rule — canvas, PDF and DXF all read the same entities, so the canvas
 * drawing has to use these too, not a re-labeled copy made only at export
 * time.
 */
export const NEST_SHEET_LAYER = "Nest Sheet";
export const NEST_PARTS_LAYER = "Nest Parts";
export const NEST_HOLES_LAYER = "Nest Holes";
export const NEST_LABELS_LAYER = "Nest Labels";
export const TRUE_NEST_LAYERS = new Set([NEST_SHEET_LAYER, NEST_PARTS_LAYER, NEST_HOLES_LAYER, NEST_LABELS_LAYER]);

let groupCounter = 0;
/** Group ids are minted separately from `newEntityId()` — a group's id and an entity's id must never collide. */
export function newGroupId(): string {
  groupCounter += 1;
  return `nest-g-${Date.now().toString(36)}-${groupCounter.toString(36)}`;
}

/** An axis-aligned rectangle's outline, `(x,y)` at its min corner. */
export function rectPoly(x: number, y: number, w: number, h: number): Point[] {
  return [
    { x, y },
    { x: x + w, y },
    { x: x + w, y: y + h },
    { x, y: y + h },
  ];
}
