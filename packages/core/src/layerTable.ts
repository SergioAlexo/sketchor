import type { SketchDocument } from "./document";
import { BYBLOCK, DEFAULT_LAYER, layerOf } from "./entities";
import type { Entity } from "./entities";
import type { LayerRecord } from "./tables";
import { CONTINUOUS } from "./linetypes";

/**
 * Layers as the UI sees them, projected from the document (Z-02): the
 * `layers` table holds each layer's persisted state (visible, locked), and a
 * layer that entities name but nobody ever configured simply has no record yet
 * and reads as visible and unlocked — which is how every imported DXF/SVG
 * starts. So the list is never out of step with the geometry: a layer appears
 * as soon as an entity uses it, and disappears when neither a record nor an
 * entity keeps it.
 */

export interface LayerInfo {
  name: string;
  visible: boolean;
  locked?: boolean;
}

/** The default layer first, then recorded layers in table order, then layers only entities mention (in first-use order). */
export function layerList(doc: SketchDocument): LayerInfo[] {
  const names = new Set<string>([DEFAULT_LAYER]);
  for (const r of doc.records("layers")) names.add(r.name);
  for (const e of doc.all()) names.add(layerOf(e));
  return [...names].map((name) => {
    const r = doc.getRecord("layers", name) as LayerRecord | undefined;
    return { name, visible: r?.visible !== false, ...(r?.locked ? { locked: true } : {}) };
  });
}

/** The record for `name` with `patch` applied — a fresh visible, unlocked one if the layer has none yet. */
export function layerRecordWith(doc: SketchDocument, name: string, patch: Partial<Omit<LayerRecord, "name">>): LayerRecord {
  const existing = doc.getRecord("layers", name) as LayerRecord | undefined;
  return { ...(existing ?? { visible: true }), ...patch, name };
}

/** Z-04: an entity's effective linetype — its own if set, else its layer's default, else CONTINUOUS (BYLAYER all the way down). */
export function resolveLinetype(doc: SketchDocument, entity: Entity): string {
  if (entity.linetype) return entity.linetype;
  const layer = doc.getRecord("layers", layerOf(entity)) as LayerRecord | undefined;
  return layer?.linetype ?? CONTINUOUS;
}

/**
 * SV-05: `entities` with BYLAYER linetype and lineweight written onto each one, for exporters that have no layer
 * table (SVG, EPS, print). Never write the result back. An entity on layer "0" inside a block body takes its
 * insert's layer, so `insideBlock` leaves those alone.
 */
export function withByLayerStyle(doc: SketchDocument, entities: readonly Entity[], insideBlock = false): Entity[] {
  return entities.map((e) => {
    if (insideBlock && layerOf(e) === DEFAULT_LAYER) return e;
    const linetype = !e.linetype ? resolveLinetype(doc, e) : CONTINUOUS;
    const lineweight = e.lineweight === undefined ? resolveLineweight(doc, e) : undefined;
    const color = e.color === undefined ? resolveColor(doc, e) : undefined;
    if (linetype === CONTINUOUS && lineweight === undefined && color === undefined) return e;
    return { ...e, ...(linetype !== CONTINUOUS ? { linetype } : {}), ...(lineweight !== undefined ? { lineweight } : {}), ...(color !== undefined ? { color } : {}) } as Entity;
  });
}

/** X-04: an entity's effective colour - its own if set, else its layer's, else undefined (the renderer's automatic colour). */
export function resolveColor(doc: SketchDocument, entity: Entity): string | undefined {
  if (entity.color === BYBLOCK) return undefined;
  if (entity.color !== undefined) return entity.color;
  const layer = doc.getRecord("layers", layerOf(entity)) as LayerRecord | undefined;
  return typeof layer?.color === "string" && layer.color ? layer.color : undefined;
}

/** Z-04: an entity's effective lineweight (mm) — its own if set, else its layer's default, else undefined (draw at the renderer's own default width). */
export function resolveLineweight(doc: SketchDocument, entity: Entity): number | undefined {
  if (entity.lineweight !== undefined) return entity.lineweight;
  const layer = doc.getRecord("layers", layerOf(entity)) as LayerRecord | undefined;
  return layer?.lineweight;
}
