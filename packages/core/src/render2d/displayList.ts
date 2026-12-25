import type { SketchDocument } from "../document";
import { inDrawOrder } from "../drawOrder";
import type { Entity } from "../entities";
import { layerOf } from "../entities";
import { shownIn, type AnnotationView } from "../annotative/annotative";
import { spaceOf } from "../layouts/types";
import { resolveColor, resolveLinetype } from "../layerTable";
import { effectiveLtscale } from "../linetypes";
import { insertContents } from "../kinds/insert";
import { kindBounds } from "../kinds/registry";
import { isPlainStroke, plainStrokeBounds } from "./strokeBatch";

/**
 * What one space of a document draws, back to front, with everything a frame needs that only a change of the
 * document can change. Pan and zoom run through these arrays instead of asking the document again per entity.
 */
export interface DisplayList {
  /** As stored (ids, selection). */
  source: readonly Entity[];
  /** As drawn: annotative objects at the annotation scale. */
  shown: readonly Entity[];
  layer: readonly string[];
  /** Own or layer colour; undefined = the theme's ink. */
  color: readonly (string | undefined)[];
  linetype: readonly string[];
  /** Linetype scale, LTSCALE included. */
  ltscale: Float64Array;
  /** What an entity strokes: itself, a block instance's contents when they are nothing but plain strokes, or null (drawn by `drawEntity`). */
  strokes: readonly (readonly Entity[] | null)[];
  /** The drawing's own linetype scale. */
  drawingLtscale: number;
  /** minX, minY, maxX, maxY per entity; NaN where the bounds have to be asked for per frame (text, inserts, dimensions...). */
  bounds: Float64Array;
}

export function buildDisplayList(doc: SketchDocument, space: string | null, anno: AnnotationView | null): DisplayList {
  const source: Entity[] = [];
  const shown: Entity[] = [];
  for (const e of inDrawOrder(doc.all().filter((x) => (spaceOf(x) ?? null) === space))) {
    const s = shownIn(e, anno);
    if (!s) continue;
    source.push(e);
    shown.push(s);
  }
  const drawing = doc.settings.ltscale ?? 1;
  const ltscale = new Float64Array(shown.length);
  const bounds = new Float64Array(shown.length * 4).fill(NaN);
  const strokes = shown.map(strokesOf);
  shown.forEach((e, i) => {
    ltscale[i] = effectiveLtscale(drawing, e);
    const b = isPlainStroke(e) ? plainStrokeBounds(e) : strokes[i] ? kindBounds(e) : null;
    if (b) bounds.set([b.minX, b.minY, b.maxX, b.maxY], i * 4);
  });
  return { source, shown, layer: source.map(layerOf), color: shown.map((e) => resolveColor(doc, e)), linetype: source.map((e) => resolveLinetype(doc, e)), ltscale, strokes, drawingLtscale: drawing, bounds };
}

const cache = new WeakMap<SketchDocument, { key: string; list: DisplayList }[]>();
/** Model space and the layout beside it, so switching between the two does not rebuild. */
const KEPT = 2;

function strokesOf(e: Entity): readonly Entity[] | null {
  if (e.fill) return null;
  if (isPlainStroke(e)) return [e];
  if (e.type !== "insert") return null;
  const parts = insertContents(e);
  return parts.length > 0 && parts.every((p) => isPlainStroke(p) && !p.fill) ? parts : null;
}

/** {@link buildDisplayList}, rebuilt only when the document (`revision`) or the annotation scale changed. */
export function displayListOf(doc: SketchDocument, space: string | null, anno: AnnotationView | null): DisplayList {
  const key = `${doc.revision}|${space ?? ""}|${space === null}|${anno ? `${anno.scale}|${anno.allVisible}` : ""}`;
  let kept = cache.get(doc);
  if (!kept) cache.set(doc, (kept = []));
  const hit = kept.find((k) => k.key === key);
  if (hit) return hit.list;
  const list = buildDisplayList(doc, space, anno);
  kept.unshift({ key, list });
  kept.length = Math.min(kept.length, KEPT);
  return list;
}
