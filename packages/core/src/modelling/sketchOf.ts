import type { Entity } from "../entities";

/**
 * MD-04c: which sketch a shape belongs to. Free of imports, because the layout, drawing and command code all ask it. An entity
 * names its sketch by id in `sketch`; absent means the first one, so a plain drawing is a model with one sketch.
 */

export const FIRST_SKETCH_ID = "s1";

export const sketchIdOf = (e: Entity): string => (e as { sketch?: string }).sketch || FIRST_SKETCH_ID;

export function withSketch<T extends Entity>(e: T, sketch: string): T {
  const { sketch: _drop, ...rest } = e as T & { sketch?: string };
  return (sketch === FIRST_SKETCH_ID ? rest : { ...rest, sketch }) as T;
}

/** A surface of a document: null is the first sketch, a layout's name that sheet, and any other sketch this. */
const MARK = "\u0000";
export const sketchSurface = (sketch: string): string | null => (sketch === FIRST_SKETCH_ID ? null : MARK + sketch);
export const isSheet = (surface: string | null): boolean => surface !== null && !surface.startsWith(MARK);

/** Two entities can touch only when they lie on the same surface: coordinates of different sketches or sheets do not compare. */
export function surfaceOf(e: Entity): string | undefined {
  const { space, sketch } = e as { space?: string; sketch?: string };
  return space || (sketch && sketch !== FIRST_SKETCH_ID ? MARK + sketch : undefined);
}

/** For an entity made from `e`, which belongs where `e` is. */
export function carrySurface(e: Entity): { space?: string; sketch?: string } {
  const { space, sketch } = e as { space?: string; sketch?: string };
  return { ...(space ? { space } : {}), ...(sketch ? { sketch } : {}) };
}

/**
 * The sketch being drawn on. View state: it is not saved and no command changes it. It is kept on the document itself, not in a map
 * beside it: the app's `doc` is a stand-in that forwards to the tab in front, so it is not the object the command bus holds.
 */
export const openSketchOf = (doc: { openSketch?: string }): string => doc.openSketch ?? FIRST_SKETCH_ID;
export function setOpenSketch(doc: { openSketch?: string }, sketch: string): void {
  doc.openSketch = sketch;
}
