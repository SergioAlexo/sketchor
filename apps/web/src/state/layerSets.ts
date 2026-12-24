import { layerOf, type Entity } from "@sketchor/core";

/** A named drawing layer with visibility and lock toggles. */
export interface Layer {
  name: string;
  visible: boolean;
  /**
   * A locked layer is visible but untouchable: it can't be picked, boxed,
   * lassoed or edited, and it draws dimmed. This is how you trace over an
   * imported background without dragging it by accident.
   */
  locked?: boolean;
}

/** Names of the hidden layers. */
export function hiddenLayers(layers: readonly Layer[]): Set<string> {
  return new Set(layers.filter((l) => !l.visible).map((l) => l.name));
}

/** Names of the locked layers. */
export function lockedLayers(layers: readonly Layer[]): Set<string> {
  return new Set(layers.filter((l) => l.locked).map((l) => l.name));
}

/** True when `entity` can be selected: its layer is neither hidden nor locked. */
export function isPickable(entity: Entity, hidden: Set<string>, locked: Set<string>): boolean {
  const layer = layerOf(entity);
  return !hidden.has(layer) && !locked.has(layer);
}

/** True when two layer lists show the same names, order, visibility and locks (an absent `locked` is unlocked). */
export function sameLayers(a: readonly Layer[], b: readonly Layer[]): boolean {
  return a.length === b.length && a.every((l, i) => l.name === b[i].name && l.visible === b[i].visible && !!l.locked === !!b[i].locked);
}

/** Layer name for an overlay: `base` if free, else `base (2)`, `base (3)`, ... */
export function uniqueLayerName(base: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base} (${i})`)) i += 1;
  return `${base} (${i})`;
}

/** The lowest free `Untitled-N`, given the names of the tabs that were never saved. */
export function freeUntitledName(taken: readonly string[]): string {
  const used = new Set(taken);
  let i = 1;
  while (used.has(`Untitled-${i}`)) i += 1;
  return `Untitled-${i}`;
}
