import type { SketchDocument } from "../document";
import { inDrawOrder } from "../drawOrder";
import type { Entity } from "../entities";
import { layerOf } from "../entities";
import { shownIn, type AnnotationView } from "../annotative/annotative";
import { isSheet, surfaceOf } from "../modelling/sketchOf";
import { resolveColor, resolveLinetype } from "../layerTable";
import { effectiveLtscale } from "../linetypes";
import { activeBlocks } from "../blocks/context";
import { fieldRevision } from "../blocks/fields";
import { alignLists } from "./alignLists";
import { insertContents } from "../kinds/insert";
import { kindBounds } from "../kinds/registry";
import { isPlainStroke, plainStrokeBounds } from "./strokeBatch";

/**
 * What one surface of a document (a sketch or a sheet, see `surfaceOf`) draws, back to front, with everything a frame needs that only a change of the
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
  /** minX, minY, maxX, maxY per entity; NaN where the bounds have to be asked for per frame (text, dimensions, instances with text in them...). */
  bounds: Float64Array;
  /** The same object in every list of one space of one document, so what was made from the last one can be updated. */
  lineage: object;
}

/** What {@link nextDisplayList} may take over from the list before: everything but the entities themselves is as it was. */
interface Built {
  list: DisplayList;
  /** Tables, settings, block fields and annotation scale: all that an unchanged entity's looks depend on. */
  look: string;
}

export function buildDisplayList(doc: SketchDocument, space: string | null, anno: AnnotationView | null): DisplayList {
  return nextDisplayList(doc, space, anno, null).list;
}

/** {@link buildDisplayList} that takes over what the edit since `before` left alone, which is nearly everything. */
function nextDisplayList(doc: SketchDocument, space: string | null, anno: AnnotationView | null, before: Built | null): Built {
  const look = `${doc.tablesRevision}|${fieldRevision()}|${activeBlocks() === doc}|${annoKey(anno)}`;
  const old = before?.list;
  const sameLook = before?.look === look;
  const all = inDrawOrder(doc.all().filter((x) => (surfaceOf(x) ?? null) === space));
  const drawing = doc.settings.ltscale ?? 1;
  // An edit leaves the list before and after it alone. Sheets are asked entity by entity, for their title blocks.
  if (old && sameLook && !isSheet(space)) {
    const n = all.length, m = old.source.length;
    let head = 0, tail = 0;
    while (head < n && head < m && all[head] === old.source[head]) head++;
    while (tail < n - head && tail < m - head && all[n - 1 - tail] === old.source[m - 1 - tail]) tail++;
    if (head + tail > n / 2) {
      const mid = describe(doc, space, anno, drawing, all.slice(head, n - tail), { ...slice(old, head, m - tail), lineage: old.lineage }, true);
      return { look, list: join(slice(old, 0, head), mid, slice(old, m - tail, m), old.lineage) };
    }
  }
  return { look, list: describe(doc, space, anno, drawing, all, old ?? null, sameLook) };
}

/** Some consecutive entities of a list. */
function slice(l: DisplayList, from: number, to: number): DisplayList {
  return { ...l, source: l.source.slice(from, to), shown: l.shown.slice(from, to), layer: l.layer.slice(from, to), color: l.color.slice(from, to), linetype: l.linetype.slice(from, to), strokes: l.strokes.slice(from, to), ltscale: l.ltscale.subarray(from, to), bounds: l.bounds.subarray(from * 4, to * 4) };
}

function join(a: DisplayList, b: DisplayList, c: DisplayList, lineage: object): DisplayList {
  const n = a.source.length + b.source.length + c.source.length;
  const ltscale = new Float64Array(n), bounds = new Float64Array(n * 4);
  let at = 0;
  for (const l of [a, b, c]) {
    ltscale.set(l.ltscale, at);
    bounds.set(l.bounds, at * 4);
    at += l.source.length;
  }
  return {
    source: a.source.concat(b.source, c.source),
    shown: a.shown.concat(b.shown, c.shown),
    layer: a.layer.concat(b.layer, c.layer),
    color: a.color.concat(b.color, c.color),
    linetype: a.linetype.concat(b.linetype, c.linetype),
    strokes: a.strokes.concat(b.strokes, c.strokes),
    ltscale,
    bounds,
    drawingLtscale: b.drawingLtscale,
    lineage,
  };
}

/** The list for `all`, asking `old` first. `sameLook`: nothing an unchanged entity's looks depend on has changed since. */
function describe(doc: SketchDocument, space: string | null, anno: AnnotationView | null, drawing: number, all: readonly Entity[], old: DisplayList | null, sameLook: boolean): DisplayList {
  // Hidden (annotative) entities are missing from the old list, so they are asked again; there are never many.
  const was = old ? alignLists(old.source, all) : null;
  const source: Entity[] = [], shown: Entity[] = [], layer: string[] = [], color: (string | undefined)[] = [], linetype: string[] = [];
  const strokes: (readonly Entity[] | null)[] = [];
  const ltscale = new Float64Array(all.length);
  const bounds = new Float64Array(all.length * 4).fill(NaN);
  for (let k = 0; k < all.length; k++) {
    const e = all[k];
    const j = was ? was[k] : -1;
    const kept = j >= 0 && sameLook;
    const s = kept ? old!.shown[j] : shownIn(e, anno);
    if (!s) continue;
    const i = source.length;
    source.push(e);
    shown.push(s);
    layer.push(j >= 0 ? old!.layer[j] : layerOf(e));
    color.push(kept ? old!.color[j] : resolveColor(doc, s));
    linetype.push(kept ? old!.linetype[j] : resolveLinetype(doc, e));
    ltscale[i] = effectiveLtscale(drawing, s);
    // A block instance on a sheet can change without the document's tables changing (its title block's fields).
    const same = j >= 0 && s === old!.shown[j] && (s.type !== "insert" || (sameLook && !isSheet(space)));
    strokes.push(same ? old!.strokes[j] : strokesOf(s));
    if (same) {
      for (let c = 0; c < 4; c++) bounds[i * 4 + c] = old!.bounds[j * 4 + c];
      continue;
    }
    const b = isPlainStroke(s) ? plainStrokeBounds(s) : strokes[i] || s.type === "hatch" ? kindBounds(s) : null;
    if (b) bounds.set([b.minX, b.minY, b.maxX, b.maxY], i * 4);
  }
  return { source, shown, layer, color, linetype, ltscale: ltscale.subarray(0, source.length), strokes, drawingLtscale: drawing, bounds: bounds.subarray(0, source.length * 4), lineage: old?.lineage ?? {} };
}

const annoKey = (anno: AnnotationView | null): string => (anno ? `${anno.scale}|${anno.allVisible}` : "");

const cache = new WeakMap<SketchDocument, (Built & { key: string; space: string | null })[]>();
/** The sketch in front and the surface beside it, so switching between the two does not rebuild. */
const KEPT = 2;

function strokesOf(e: Entity): readonly Entity[] | null {
  if (e.fill) return null;
  if (isPlainStroke(e)) return [e];
  if (e.type !== "insert") return null;
  const parts = insertContents(e);
  return parts.length > 0 && parts.every((p) => isPlainStroke(p) && !p.fill) ? parts : null;
}

/** {@link buildDisplayList}, brought up to date only when the document (`revision`) or the annotation scale changed. */
export function displayListOf(doc: SketchDocument, space: string | null, anno: AnnotationView | null): DisplayList {
  const key = `${doc.revision}|${fieldRevision()}|${annoKey(anno)}`;
  let kept = cache.get(doc);
  if (!kept) cache.set(doc, (kept = []));
  const at = kept.findIndex((k) => k.space === space);
  const before = at < 0 ? null : kept[at];
  if (before?.key === key) return before.list;
  const built = { ...nextDisplayList(doc, space, anno, before), key, space };
  if (before) kept.splice(at, 1);
  kept.unshift(built);
  kept.length = Math.min(kept.length, KEPT);
  return built.list;
}
