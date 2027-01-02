import type { Command } from "./commands";
import type { SketchDocument } from "./document";
import type { Entity, EntityId } from "./entities";
import { layerOf } from "./entities";
import { surfaceOf } from "./modelling/sketchOf";

/**
 * H-08: draw order. An entity's `drawOrder` (absent = 0) says what paints over what: lower first, ties in
 * document order. The canvas and every writer sort with {@link inDrawOrder}, so a hatch sent behind its
 * outline stays behind on screen, on paper and in an exported file. The DRAWORDER edits here only change that
 * number on the entities being moved; nothing else in the drawing is renumbered.
 */

export function drawOrderOf(e: Entity): number {
  const n = e.drawOrder;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/** `e` at `order`; order 0 is stored as no field at all. */
export function withDrawOrder<T extends Entity>(e: T, order: number): T {
  const { drawOrder: _old, ...rest } = e;
  void _old;
  return (order === 0 || !Number.isFinite(order) ? rest : { ...rest, drawOrder: order }) as T;
}

/** The entities back to front (stable). The same array when none carries an order. */
export function inDrawOrder<T extends Entity>(entities: T[]): T[];
export function inDrawOrder<T extends Entity>(entities: readonly T[]): readonly T[];
export function inDrawOrder<T extends Entity>(entities: readonly T[]): readonly T[] {
  return entities.some((e) => drawOrderOf(e) !== 0) ? [...entities].sort((a, b) => drawOrderOf(a) - drawOrderOf(b)) : entities;
}

/**
 * For writers that group by layer (SVG, EPS): one run per layer, except that an ordered drawing splits a layer
 * into one run per order so another layer can sit between them. Runs come back to front.
 */
export function layerRuns<T extends Entity>(entities: readonly T[]): { layer: string; entities: T[] }[] {
  const runs = new Map<string, { layer: string; entities: T[] }>();
  for (const e of inDrawOrder(entities)) {
    const layer = layerOf(e);
    const key = `${drawOrderOf(e)}\u0000${layer}`;
    let run = runs.get(key);
    if (!run) runs.set(key, (run = { layer, entities: [] }));
    run.entities.push(e);
  }
  return [...runs.values()];
}

/** front/back: over or under everything in the same space; above/under: relative to a reference entity. */
export type DrawOrderMove = "front" | "back" | "above" | "under";

/**
 * The DRAWORDER edit (one undo step, empty when nothing changes). The moved entities keep their order among
 * themselves; "others" are the entities sharing their space (model or one layout). `referenceId` is required
 * for above/under and is ignored if it is one of the moved entities.
 */
export function drawOrderCommands(doc: SketchDocument, ids: readonly EntityId[], move: DrawOrderMove, referenceId?: EntityId): Command[] {
  const moving = new Set(ids.filter((id) => doc.get(id)));
  const reference = referenceId === undefined || moving.has(referenceId) ? undefined : doc.get(referenceId);
  if ((move === "above" || move === "under") && !reference) return [];
  const all = doc.all();
  const out: Command[] = [];
  const spaces = new Set([...moving].map((id) => surfaceOf(doc.get(id)!) ?? null));
  for (const space of spaces) {
    if (reference && (surfaceOf(reference) ?? null) !== space) continue;
    const here = all.filter((e) => (surfaceOf(e) ?? null) === space);
    const moved = here.filter((e) => moving.has(e.id));
    const others = here.filter((e) => !moving.has(e.id));
    if (others.length === 0) continue;
    if (alreadyThere(here, moved, move, reference?.id)) continue;
    const levels = [...new Set(moved.map(drawOrderOf))].sort((a, b) => a - b);
    const n = levels.length;
    const orders = others.map(drawOrderOf);
    // The open interval (low, high) the moved levels are spread through.
    let low: number;
    let high: number;
    if (move === "front") {
      low = orders.reduce((m, o) => Math.max(m, o), -Infinity);
      high = low + n + 1;
    } else if (move === "back") {
      high = orders.reduce((m, o) => Math.min(m, o), Infinity);
      low = high - n - 1;
    } else if (move === "above") {
      low = drawOrderOf(reference!);
      const next = orders.filter((o) => o > low).reduce((m, o) => Math.min(m, o), Infinity);
      high = Number.isFinite(next) ? next : low + n + 1;
    } else {
      high = drawOrderOf(reference!);
      const prev = orders.filter((o) => o < high).reduce((m, o) => Math.max(m, o), -Infinity);
      low = Number.isFinite(prev) ? prev : high - n - 1;
    }
    for (const e of moved) {
      const order = low + ((high - low) * (levels.indexOf(drawOrderOf(e)) + 1)) / (n + 1);
      if (order !== drawOrderOf(e)) out.push({ type: "update-entity", entity: withDrawOrder(e, order) });
    }
  }
  return out.length ? [{ type: "batch", commands: out }] : [];
}

/** Whether the paint order already satisfies the move, so repeating it adds no undo step. */
function alreadyThere(here: readonly Entity[], moved: readonly Entity[], move: DrawOrderMove, referenceId?: EntityId): boolean {
  const painted = inDrawOrder(here).map((e) => e.id);
  const at = moved.map((e) => painted.indexOf(e.id));
  const first = at.reduce((m, i) => Math.min(m, i), Infinity);
  const last = at.reduce((m, i) => Math.max(m, i), -Infinity);
  // Only a move that is strictly separated by order (not by document order alone) counts as done.
  const movedSet = new Set(moved.map((e) => e.id));
  const strictly = (below: readonly Entity[], above: readonly Entity[]) => below.every((b) => above.every((a) => drawOrderOf(b) < drawOrderOf(a)));
  const rest = here.filter((e) => !movedSet.has(e.id));
  if (move === "front") return strictly(rest, moved);
  if (move === "back") return strictly(moved, rest);
  const ref = painted.indexOf(referenceId!);
  const reference = here.find((e) => e.id === referenceId)!;
  const contiguous = last - first + 1 === moved.length;
  if (!contiguous) return false;
  return move === "above" ? first === ref + 1 && strictly([reference], moved) : last === ref - 1 && strictly(moved, [reference]);
}

/** TEXTTOFRONT / HATCHTOBACK: every entity of those kinds in one space goes over (or under) the rest. */
export function annotationDrawOrderCommands(doc: SketchDocument, which: "textToFront" | "hatchToBack", space: string | null): Command[] {
  const wanted: readonly Entity["type"][] = which === "textToFront" ? ["text", "mtext", "dimension"] : ["hatch"];
  const ids = doc.all().filter((e) => (surfaceOf(e) ?? null) === space && wanted.includes(e.type)).map((e) => e.id);
  return ids.length ? drawOrderCommands(doc, ids, which === "textToFront" ? "front" : "back") : [];
}
