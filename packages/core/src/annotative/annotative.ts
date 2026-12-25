import { scaledColumns, type Entity } from "../entities";
import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import type { DocSettings } from "../tables";
import { activeBlocks } from "../blocks/context";
import type { BlockDefinition, BlocksHost } from "../blocks/types";
import { MAX_BLOCK_DEPTH } from "../blocks/types";
import { parseScale } from "../layouts/viewport";

/**
 * D-08: annotative scaling. An annotative entity stores its *paper* size; seen at annotation scale `1:50`
 * (50 model units per paper unit) it is drawn 50 times larger. This module is the pure part: parsing scale
 * names, deciding what an entity looks like (or whether it shows) at a scale, and the edits that mark entities
 * annotative or add a scale. The renderer and the PDF plotter both call {@link annotatedFor}, so the canvas,
 * the viewport and the printed sheet agree.
 */

export const DEFAULT_ANNOTATION_SCALE = "1:1";

/** The list a new drawing offers (architectural forms included). */
export const DEFAULT_ANNOTATION_SCALES: readonly string[] = [
  "1:1", "1:2", "1:5", "1:10", "1:20", "1:25", "1:50", "1:100", "1:200", "1:500", "1:1000",
  "2:1", "5:1", "10:1",
  '1"=1\'-0"', '1/2"=1\'-0"', '1/4"=1\'-0"', '1/8"=1\'-0"',
];

/** The drawing's scale list: `settings.annotationScales` when set and non-empty, else the defaults. */
export function annotationScaleList(settings: DocSettings): string[] {
  const l = settings.annotationScales;
  const names = Array.isArray(l) ? l.filter((s): s is string => typeof s === "string") : [];
  return names.length > 0 ? names : [...DEFAULT_ANNOTATION_SCALES];
}

function num(text: string): number {
  const m = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(text);
  return m ? parseFloat(m[1]) / parseFloat(m[2]) : parseFloat(text);
}

/**
 * Paper units per model unit for a scale name: `1:50` -> 0.02, `2:1` -> 2, `1/4"=1'-0"` -> 1/48.
 * null when the text is not a scale.
 */
export function parseAnnotationScale(name: string): number | null {
  const plain = parseScale(name);
  if (plain !== null) return plain;
  const m = /^\s*(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)?)\s*"\s*=\s*(\d+(?:\.\d+)?)\s*'\s*(?:-?\s*(\d+(?:\.\d+)?)\s*")?\s*$/.exec(name);
  if (!m) return null;
  const paperIn = num(m[1]);
  const modelIn = parseFloat(m[2]) * 12 + (m[3] ? parseFloat(m[3]) : 0);
  return paperIn > 0 && modelIn > 0 ? paperIn / modelIn : null;
}

/** Model units per paper unit (the multiplier an annotative size gets); 1 for an unparsable name. */
export function annotationFactor(name: string | undefined): number {
  if (!name) return 1;
  const s = parseAnnotationScale(name);
  return s && s > 0 ? 1 / s : 1;
}

/** True when two names mean the same ratio (`1:50` and `1 : 50.0`), or are the same text. */
export function sameAnnotationScale(a: string, b: string): boolean {
  if (a === b) return true;
  const x = parseAnnotationScale(a);
  const y = parseAnnotationScale(b);
  return x !== null && y !== null && Math.abs(x - y) <= 1e-9 * Math.max(x, y);
}

/** The scale in force in model space. */
export function currentAnnotationScale(settings: DocSettings): string {
  return typeof settings.annotationScale === "string" && settings.annotationScale ? settings.annotationScale : DEFAULT_ANNOTATION_SCALE;
}

type Annotatable = Extract<Entity, { type: "text" | "mtext" | "hatch" | "insert" | "dimension" }>;

export function canBeAnnotative(e: Entity): e is Annotatable {
  return e.type === "text" || e.type === "mtext" || e.type === "hatch" || e.type === "insert" || e.type === "dimension";
}

export function isAnnotative(e: Entity): boolean {
  return canBeAnnotative(e) && e.annotative === true;
}

/** Does `e` support `scale`? A non-annotative entity, or one with no scale list, supports every scale. */
export function supportsScale(e: Entity, scale: string): boolean {
  if (!isAnnotative(e)) return true;
  const l = (e as Annotatable).annoScales;
  return !l || l.length === 0 || l.some((s) => sameAnnotationScale(s, scale));
}

/** Resized copies by source entity and factor: the canvas, picking and snapping ask on every frame, and per-object caches (hatch fill, block evaluation) need the same object back. */
const scaledCache = new WeakMap<Entity, Map<number, Entity>>();

/** The entity grown by `factor` (model units per paper unit) about its own anchor. Entities that cannot be annotative come back unchanged. */
export function scaledForAnnotation<T extends Entity>(e: T, factor: number): T {
  if (!(factor > 0) || !Number.isFinite(factor) || factor === 1) return e;
  let byFactor = scaledCache.get(e);
  if (!byFactor) scaledCache.set(e, (byFactor = new Map()));
  let out = byFactor.get(factor) as T | undefined;
  if (!out) byFactor.set(factor, (out = resized(e, factor)));
  return out;
}

function resized<T extends Entity>(e: T, factor: number): T {
  const x = e as Entity;
  switch (x.type) {
    case "text":
      return { ...x, height: x.height * factor } as T;
    case "mtext":
      return { ...x, height: x.height * factor, width: x.width * factor, ...(x.columns ? { columns: scaledColumns(x.columns, factor) } : {}) } as T;
    case "hatch":
      return x.paint.kind === "pattern" ? ({ ...x, paint: { ...x.paint, scale: x.paint.scale * factor } } as T) : e;
    case "insert":
      return { ...x, scale: { x: x.scale.x * factor, y: x.scale.y * factor } } as T;
    case "dimension":
      return { ...x, scale: (x.scale && x.scale > 0 ? x.scale : 1) * factor } as T;
    default:
      return e;
  }
}

export interface AnnotatedForOptions {
  /** AutoCAD ANNOALLVISIBLE: show an object at its first supported scale even when the view's scale is not in its list (default: hide it). */
  allVisible?: boolean;
}

/**
 * What `e` looks like at annotation scale `scale`: the entity itself when it is not annotative, a resized copy
 * when it is, `null` when it does not support the scale (and `allVisible` is off). A block that is not annotative
 * itself but holds annotative objects comes back as a copy that evaluates them at this scale; in an annotative
 * block they stay as defined, because the block already grows as a whole.
 */
export function annotatedFor(e: Entity, scale: string, opts: AnnotatedForOptions = {}): Entity | null {
  if (!isAnnotative(e)) return e.type === "insert" && holdsAnnotative(e.block) ? withContentsView(e, scale, opts.allVisible === true) : e;
  if (supportsScale(e, scale)) return shiftedForScale(scaledForAnnotation(e, annotationFactor(scale)), scaleOffsetOf(e, scale));
  if (!opts.allVisible) return null;
  const own = (e as Annotatable).annoScales?.[0];
  return shiftedForScale(scaledForAnnotation(e, annotationFactor(own)), own === undefined ? undefined : scaleOffsetOf(e, own));
}

/* --------------------------- blocks with annotative contents --------------------------- */

type InsertOf = Extract<Entity, { type: "insert" }>;

const holdsCache = new WeakMap<BlocksHost, { rev: number; byName: Map<string, boolean> }>();

/** Does the active drawing's block `name` contain annotative objects, itself or through nested blocks that are not annotative? */
function holdsAnnotative(name: string): boolean {
  const host = activeBlocks();
  if (!host) return false;
  let c = holdsCache.get(host);
  if (!c || c.rev !== host.tablesRevision) holdsCache.set(host, (c = { rev: host.tablesRevision, byName: new Map() }));
  const known = c.byName.get(name);
  if (known !== undefined) return known;
  const walk = (block: string, depth: number): boolean => {
    const def = host.getRecord("blocks", block) as BlockDefinition | undefined;
    return !!def && depth < MAX_BLOCK_DEPTH && def.entities.some((e) => isAnnotative(e) || (e.type === "insert" && walk(e.block, depth + 1)));
  };
  const out = walk(name, 0);
  c.byName.set(name, out);
  return out;
}

const viewCache = new WeakMap<InsertOf, Map<string, InsertOf>>();

/** The insert as `scale` shows it: the same object back per view, so evaluation stays cached between frames. */
function withContentsView(e: InsertOf, scale: string, allVisible: boolean): InsertOf {
  const key = `${allVisible ? 1 : 0}|${scale}`;
  let byView = viewCache.get(e);
  if (!byView) viewCache.set(e, (byView = new Map()));
  let out = byView.get(key);
  if (!out) byView.set(key, (out = { ...e, annoView: { scale, ...(allVisible ? { allVisible } : {}) } }));
  return out;
}

/** `e` from a block definition as an insert seen in `view` draws it. What is resized is no longer annotative: its size is final. */
export function contentForView(e: Entity, view: AnnotationView): Entity | null {
  const shown = annotatedFor(e, view.scale, view);
  if (!shown || !isAnnotative(shown)) return shown;
  const { annotative: _flag, annoScales: _scales, annoOffsets: _offsets, ...rest } = shown as Annotatable;
  return rest as Entity;
}

/* ------------------------- per-scale position overrides ------------------------- */

type Vec = { x: number; y: number };

/** The position override `e` has at `scale` (matched like the scale list), or undefined. */
export function scaleOffsetOf(e: Entity, scale: string): Vec | undefined {
  if (!canBeAnnotative(e) || !e.annoOffsets) return undefined;
  for (const [name, v] of Object.entries(e.annoOffsets)) if (sameAnnotationScale(name, scale) && Number.isFinite(v?.x) && Number.isFinite(v?.y)) return v;
  return undefined;
}

const addVec = (p: Vec, d: Vec, k = 1): Vec => ({ x: p.x + k * d.x, y: p.y + k * d.y });

/** `e` with its overridable position moved by `d` (times `k`): the anchor of a text / mtext / insert, a dimension's line location and moved text. */
function moveAnchor<T extends Entity>(e: T, d: Vec, k = 1): T {
  const x = e as Entity;
  switch (x.type) {
    case "text":
    case "mtext":
      return { ...x, at: addVec(x.at, d, k) } as T;
    case "insert":
      return { ...x, insert: addVec(x.insert, d, k) } as T;
    case "dimension": {
      const pts = x.defPoints.slice();
      if (pts.length) pts[pts.length - 1] = addVec(pts[pts.length - 1], d, k);
      return { ...x, defPoints: pts, ...(x.textPos ? { textPos: addVec(x.textPos, d, k) } : {}) } as T;
    }
    default:
      return e;
  }
}

const shiftedCache = new WeakMap<Entity, Map<string, Entity>>();

/** `e` moved by a per-scale override (same object back for none, cached per entity like {@link scaledForAnnotation}). */
function shiftedForScale(e: Entity, off: Vec | undefined): Entity {
  if (!off || (off.x === 0 && off.y === 0)) return e;
  const key = `${off.x},${off.y}`;
  let byOff = shiftedCache.get(e);
  if (!byOff) shiftedCache.set(e, (byOff = new Map()));
  let out = byOff.get(key);
  if (!out) byOff.set(key, (out = moveAnchor(e, off)));
  return out;
}

/** The point {@link moveAnchor} moves, to measure how far a shown copy sits from the stored entity. */
function anchorOf(e: Entity): Vec | undefined {
  switch (e.type) {
    case "text":
    case "mtext":
      return e.at;
    case "insert":
      return e.insert;
    case "dimension":
      return e.defPoints[e.defPoints.length - 1];
    default:
      return undefined;
  }
}

/** "Move at this scale only": adds `delta` to `e`'s override at `scale`. Null when `e` is not annotative, cannot move, or does not show at `scale`. */
export function withScaleOffset(e: Entity, scale: string, delta: Vec): Entity | null {
  if (!isAnnotative(e) || anchorOf(e) === undefined || !supportsScale(e, scale)) return null;
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y) || (delta.x === 0 && delta.y === 0)) return null;
  const { annoOffsets: old, ...rest } = e as Annotatable;
  const offsets: Record<string, Vec> = {};
  let key = scale;
  for (const [name, v] of Object.entries(old ?? {})) {
    if (sameAnnotationScale(name, scale)) key = name;
    else offsets[name] = v;
  }
  const now = addVec(scaleOffsetOf(e, scale) ?? { x: 0, y: 0 }, delta);
  if (Math.abs(now.x) > 1e-12 || Math.abs(now.y) > 1e-12) offsets[key] = now;
  return (Object.keys(offsets).length ? { ...rest, annoOffsets: offsets } : rest) as Entity;
}

/** ANNORESET: every scale back to the stored position. Null when there is nothing to reset. */
export function withScaleOffsetsReset(e: Entity): Entity | null {
  if (!canBeAnnotative(e) || !e.annoOffsets) return null;
  const { annoOffsets: old, ...rest } = e;
  void old;
  return rest as Entity;
}

/** Command: move the selection at `scale` only (one undo step). */
export function moveAtScaleCommands(doc: SketchDocument, ids: readonly string[], scale: string, delta: Vec): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const e = doc.get(id);
    const next = e && withScaleOffset(e, scale, delta);
    if (next) out.push({ type: "update-entity", entity: next });
  }
  return batch(out);
}

/** Command: ANNORESET on the selection. */
export function resetScaleOffsetsCommands(doc: SketchDocument, ids: readonly string[]): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const e = doc.get(id);
    const next = e && withScaleOffsetsReset(e);
    if (next) out.push({ type: "update-entity", entity: next });
  }
  return batch(out);
}

/** Which annotation scale a view shows, and whether objects that do not support it are shown anyway. */
export interface AnnotationView extends AnnotatedForOptions {
  scale: string;
}

/**
 * The annotation view of a space, matching what the canvas draws: an entered viewport uses its own scale
 * (unsupported objects hidden unless ANNOALLVISIBLE is on), model space the current scale (shown unless it is
 * off). `null` on a layout's own paper space, where entities show as stored.
 */
export function annotationViewOf(settings: DocSettings, space: { layout: string | null; viewport?: { annotationScale?: string; scale: number } | null }): AnnotationView | null {
  if (space.viewport) return { scale: viewportAnnotationScale(space.viewport), allVisible: settings.annoAllVisible === true };
  if (space.layout !== null) return null;
  return { scale: currentAnnotationScale(settings), allVisible: settings.annoAllVisible !== false };
}

/** `e` as `view` draws it: `null` when hidden, `e` itself without a view or when it is not annotative. */
export function shownIn(e: Entity, view: AnnotationView | null): Entity | null {
  return view ? annotatedFor(e, view.scale, view) : e;
}

/**
 * Takes an edit made on the shown (resized) copy of an entity back to its stored paper size - what a grip drag at
 * an annotation scale commits. A size the edit did not touch is restored exactly (no multiply-then-divide drift).
 */
export function fromAnnotated(edited: Entity, stored: Entity, shown: Entity): Entity {
  if (shown === stored || edited.type !== stored.type || shown.type !== stored.type) return edited;
  if (edited.type === "insert" && edited.annoView) {
    const { annoView: _view, ...rest } = edited;
    return rest;
  }
  // A per-scale override moved the shown copy; the edit moves the stored entity, so the override stays as it was.
  const a = anchorOf(shown);
  const b = anchorOf(stored);
  const back = resizedBack(edited, stored, shown);
  return a && b && (a.x !== b.x || a.y !== b.y) ? moveAnchor(back, { x: a.x - b.x, y: a.y - b.y }, -1) : back;
}

function resizedBack(edited: Entity, stored: Entity, shown: Entity): Entity {
  const back = (now: number, drawn: number, own: number) => (now === drawn ? own : drawn !== 0 ? (now * own) / drawn : now);
  switch (edited.type) {
    case "text": {
      const d = shown as typeof edited;
      const own = stored as typeof edited;
      return { ...edited, height: back(edited.height, d.height, own.height) };
    }
    case "mtext": {
      const d = shown as typeof edited;
      const own = stored as typeof edited;
      // Width 0 means "no wrapping" and stays 0 when scaled, so the height gives the ratio for a width dragged out of nothing.
      const width = d.width !== 0 ? back(edited.width, d.width, own.width) : (edited.width * own.height) / d.height;
      return { ...edited, height: back(edited.height, d.height, own.height), width, ...(edited.columns ? { columns: scaledColumns(edited.columns, own.height / d.height) } : {}) };
    }
    case "hatch": {
      const d = shown as typeof edited;
      const own = stored as typeof edited;
      if (edited.paint.kind !== "pattern" || d.paint.kind !== "pattern" || own.paint.kind !== "pattern") return edited;
      return { ...edited, paint: { ...edited.paint, scale: back(edited.paint.scale, d.paint.scale, own.paint.scale) } };
    }
    case "insert": {
      const d = shown as typeof edited;
      const own = stored as typeof edited;
      return { ...edited, scale: { x: back(edited.scale.x, d.scale.x, own.scale.x), y: back(edited.scale.y, d.scale.y, own.scale.y) } };
    }
    case "dimension": {
      const d = shown as typeof edited;
      const own = stored as typeof edited;
      if (edited.scale !== d.scale) return { ...edited, scale: back(edited.scale ?? 1, d.scale ?? 1, own.scale ?? 1) };
      const { scale: _scale, ...rest } = edited;
      return own.scale === undefined ? rest : { ...rest, scale: own.scale };
    }
    default:
      return edited;
  }
}

/** The annotation scale a viewport shows: its own name, else the name of its paper/model ratio. */
export function viewportAnnotationScale(vp: { annotationScale?: string; scale: number }): string {
  if (vp.annotationScale && parseAnnotationScale(vp.annotationScale) !== null) return vp.annotationScale;
  const s = vp.scale > 0 ? vp.scale : 1;
  const r = (n: number) => String(Math.round(n * 1000) / 1000);
  return s >= 1 ? `${r(s)}:1` : `1:${r(1 / s)}`;
}

/* --------------------------------- edits (pure) -------------------------------- */

/** Marks `e` annotative at `scale` (or clears the flag and its scale list). Entities that cannot be annotative come back unchanged. */
export function withAnnotative(e: Entity, on: boolean, scale: string): Entity {
  if (!canBeAnnotative(e)) return e;
  if (!on) {
    const { annotative, annoScales, annoOffsets, ...rest } = e;
    void annotative;
    void annoScales;
    void annoOffsets;
    return rest as Entity;
  }
  return { ...e, annotative: true, annoScales: e.annoScales && e.annoScales.length > 0 ? e.annoScales : [scale] } as Entity;
}

/** "Add current scale": `e` also supports `scale`. Null when nothing would change (not annotative, or already supported). */
export function withScaleAdded(e: Entity, scale: string): Entity | null {
  if (!isAnnotative(e)) return null;
  const l = (e as Annotatable).annoScales;
  if (!l || l.length === 0) return null; // already every scale
  if (l.some((s) => sameAnnotationScale(s, scale))) return null;
  return { ...e, annoScales: [...l, scale] } as Entity;
}

/** The reverse: drops `scale` from the list. The last scale cannot be removed (the object would vanish everywhere); null then, and when it was not listed. */
export function withScaleRemoved(e: Entity, scale: string): Entity | null {
  if (!isAnnotative(e)) return null;
  const l = (e as Annotatable).annoScales;
  if (!l || l.length <= 1) return null;
  const rest = l.filter((s) => !sameAnnotationScale(s, scale));
  if (rest.length === l.length || rest.length === 0) return null;
  const { annoOffsets: old, ...base } = e as Annotatable;
  const offsets = Object.entries(old ?? {}).filter(([name]) => !sameAnnotationScale(name, scale));
  return { ...base, annoScales: rest, ...(offsets.length ? { annoOffsets: Object.fromEntries(offsets) } : {}) } as Entity;
}

function batch(commands: Command[]): Command[] {
  return commands.length ? [{ type: "batch", commands }] : [];
}

/** Command: set the flag on these entities (one undo step). */
export function setAnnotativeCommands(doc: SketchDocument, ids: readonly string[], on: boolean, scale: string = currentAnnotationScale(doc.settings)): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const e = doc.get(id);
    if (!e || !canBeAnnotative(e) || isAnnotative(e) === on) continue;
    out.push({ type: "update-entity", entity: withAnnotative(e, on, scale) });
  }
  return batch(out);
}

/** Command: add `scale` to each selected annotative entity (one undo step). */
export function addScaleCommands(doc: SketchDocument, ids: readonly string[], scale: string = currentAnnotationScale(doc.settings)): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const e = doc.get(id);
    const next = e && withScaleAdded(e, scale);
    if (next) out.push({ type: "update-entity", entity: next });
  }
  return batch(out);
}

/** Command: remove `scale` from each selected annotative entity. */
export function removeScaleCommands(doc: SketchDocument, ids: readonly string[], scale: string = currentAnnotationScale(doc.settings)): Command[] {
  const out: Command[] = [];
  for (const id of ids) {
    const e = doc.get(id);
    const next = e && withScaleRemoved(e, scale);
    if (next) out.push({ type: "update-entity", entity: next });
  }
  return batch(out);
}

/** Command: set the model-space annotation scale, adding it to the drawing's list when new. Refused (empty) for an unparsable name. */
export function setAnnotationScaleCommands(doc: SketchDocument, scale: string): Command[] {
  if (parseAnnotationScale(scale) === null) return [];
  const list = annotationScaleList(doc.settings);
  const patch: DocSettings = { annotationScale: scale };
  if (!list.some((s) => sameAnnotationScale(s, scale))) patch.annotationScales = [...list, scale];
  return [{ type: "set-settings", patch }];
}
