import type { Command } from "./commands";
import { dimBetweenPoints, dimOfCircle, dimOfLine } from "./dimensions/build";
import type { DimensionEntity, Entity, PolylineEntity } from "./entities";
import type { Point } from "./geometry";

/**
 * T-08 post-commit quick edit: the length of the line (or the radius of the
 * circle/arc) a tool has just drawn can be retyped without drawing it again.
 * Pure: the tool collects the typed number, this says what to change.
 *
 *  - a line keeps its first end and direction, the far end moves;
 *  - a circle or arc keeps its centre (an arc its sweep), the radius changes;
 *  - a rectangle keeps its angle and the point `keep` (the corner it was drawn
 *    from, or its centre), its width and height change;
 *  - an open polyline's last straight segment keeps its direction, the last
 *    vertex moves;
 *  - with `driving` the edit also leaves a driving dimension (D-02b) holding
 *    the typed value, so the sketch keeps it; geometry is moved first so the
 *    solver has nothing left to correct (the far end, not both ends, moves).
 */

export type QuickEditKind = "length" | "radius" | "size";

/** A typed rectangle size; a missing side stays as it is. */
export interface QuickEditSize {
  width?: number;
  height?: number;
}

export interface QuickEditTarget {
  kind: QuickEditKind;
  /** Current value in world units (mm); the width of a rectangle. */
  value: number;
  /** `size` only: the rectangle's height. */
  height?: number;
}

interface Rect {
  /** Corner 0 and the unit directions / lengths of the edges 0-1 and 1-2. */
  origin: Point;
  u: Point;
  v: Point;
  lu: number;
  lv: number;
  /** Edge 0-1 is the width (the flatter of the two). */
  widthFirst: boolean;
}

/** `e` as a rectangle: closed, four corners, straight sides, right angles. */
function rectOf(e: PolylineEntity): Rect | null {
  if (!e.closed || e.points.length !== 4 || e.bulges?.some((b) => b !== 0)) return null;
  const [a, b, c, d] = e.points;
  const lu = Math.hypot(b.x - a.x, b.y - a.y);
  const lv = Math.hypot(c.x - b.x, c.y - b.y);
  if (lu < 1e-9 || lv < 1e-9) return null;
  const u = { x: (b.x - a.x) / lu, y: (b.y - a.y) / lu };
  const v = { x: (c.x - b.x) / lv, y: (c.y - b.y) / lv };
  const tol = 1e-6 * Math.max(lu, lv);
  if (Math.abs(u.x * v.x + u.y * v.y) > 1e-6 || Math.hypot(a.x + c.x - b.x - d.x, a.y + c.y - b.y - d.y) > tol) return null;
  return { origin: a, u, v, lu, lv, widthFirst: Math.abs(u.x) >= Math.abs(v.x) - 1e-9 };
}

/** The last leg of an open polyline when it is straight and has a length. */
function lastLeg(e: PolylineEntity): { from: Point; to: Point; length: number } | null {
  const n = e.points.length;
  if (e.closed || n < 2 || (e.bulges?.[n - 2] ?? 0) !== 0) return null;
  const [from, to] = [e.points[n - 2], e.points[n - 1]];
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length > 1e-9 ? { from, to, length } : null;
}

/** What can be retyped on `e`, or null (infinite construction lines, zero-length lines, other types). */
export function quickEditTarget(e: Entity): QuickEditTarget | null {
  if (e.type === "line") {
    if (e.infinite) return null;
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    return len > 1e-9 ? { kind: "length", value: len } : null;
  }
  if ((e.type === "circle" || e.type === "arc") && e.radius > 1e-9) return { kind: "radius", value: e.radius };
  if (e.type === "polyline") {
    const rect = rectOf(e);
    if (rect) return rect.widthFirst ? { kind: "size", value: rect.lu, height: rect.lv } : { kind: "size", value: rect.lv, height: rect.lu };
    const leg = lastLeg(e);
    return leg ? { kind: "length", value: leg.length } : null;
  }
  return null;
}

/** Where the box belongs: beside the measured thing. */
export function quickEditPoint(e: Entity): Point | null {
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  if (e.type === "line") return mid(e.a, e.b);
  if (e.type === "circle" || e.type === "arc") return { x: e.center.x + e.radius, y: e.center.y };
  if (e.type === "polyline") {
    if (rectOf(e)) return mid(e.points[1], e.points[2]);
    const leg = lastLeg(e);
    return leg ? mid(leg.from, leg.to) : null;
  }
  return null;
}

/** `e` with the target set to `value`; null when the value is unusable (not finite, zero or negative) or `e` has no target. */
export function applyQuickEdit(e: Entity, value: number | QuickEditSize, keep?: Point): Entity | null {
  const target = quickEditTarget(e);
  if (!target) return null;
  const usable = (v: number): boolean => Number.isFinite(v) && v > 1e-9;
  if (target.kind === "size") return e.type === "polyline" ? resizedRect(e, typeof value === "number" ? { width: value } : value, keep) : null;
  if (typeof value !== "number" || !usable(value)) return null;
  if (e.type === "polyline") {
    const leg = lastLeg(e)!;
    const k = value / leg.length;
    const end = { x: leg.from.x + (leg.to.x - leg.from.x) * k, y: leg.from.y + (leg.to.y - leg.from.y) * k };
    return { ...e, points: [...e.points.slice(0, -1), end] };
  }
  if (e.type === "line") {
    const len = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
    const k = value / len;
    return { ...e, b: { x: e.a.x + (e.b.x - e.a.x) * k, y: e.a.y + (e.b.y - e.a.y) * k } };
  }
  if (e.type === "circle" || e.type === "arc") return { ...e, radius: value };
  return null;
}

/** The rectangle with new sides, turned as before, with `keep` (default its first corner) at the same relative place. */
function resizedRect(e: PolylineEntity, size: QuickEditSize, keep?: Point): PolylineEntity | null {
  const r = rectOf(e);
  if (!r || (size.width === undefined && size.height === undefined)) return null;
  const lu = (r.widthFirst ? size.width : size.height) ?? r.lu;
  const lv = (r.widthFirst ? size.height : size.width) ?? r.lv;
  if (![lu, lv].every((v) => Number.isFinite(v) && v > 1e-9)) return null;
  const k = keep ?? r.origin;
  const d = { x: k.x - r.origin.x, y: k.y - r.origin.y };
  const s = ((d.x * r.u.x + d.y * r.u.y) / r.lu) * lu;
  const t = ((d.x * r.v.x + d.y * r.v.y) / r.lv) * lv;
  const at = (a: number, b: number): Point => ({ x: k.x + r.u.x * (a - s) + r.v.x * (b - t), y: k.y + r.u.y * (a - s) + r.v.y * (b - t) });
  return { ...e, points: [at(0, 0), at(lu, 0), at(lu, lv), at(0, lv)] };
}

/**
 * The commands for one quick edit (empty when the value is unusable): the
 * geometry update, plus a driving dimension when `driving`. Run them as one
 * batch so it is a single undo step.
 */
export function quickEditCommands(e: Entity, value: number | QuickEditSize, opts: { driving: boolean; layer?: string; keep?: Point } = { driving: false }): Command[] {
  const next = applyQuickEdit(e, value, opts.keep);
  if (!next) return [];
  const commands: Command[] = [{ type: "update-entity", entity: next }];
  if (opts.driving) {
    for (const dim of quickEditDimensions(next, value, opts.layer)) commands.push({ type: "add-entity", entity: dim });
  }
  return commands;
}

/** Dimension between two vertices of `e`, off to the right of the way it runs from `i` to `j`. */
function vertexDimension(e: PolylineEntity, i: number, j: number, value: number, layer?: string): DimensionEntity {
  const [a, b] = [e.points[i], e.points[j]];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const off = Math.max(len * 0.15, 1e-3) / len;
  const at = { x: (a.x + b.x) / 2 + (b.y - a.y) * off, y: (a.y + b.y) / 2 - (b.x - a.x) * off };
  const dim = dimBetweenPoints(a, b, at, "aligned", layer ? { layer } : {}, [{ entityId: e.id, point: "vertex", index: i }, { entityId: e.id, point: "vertex", index: j }]);
  return { ...dim, driving: true, value };
}

/** The driving dimensions that hold the quick-edited values: one, or one per typed side of a rectangle. */
function quickEditDimensions(e: Entity, value: number | QuickEditSize, layer?: string): DimensionEntity[] {
  if (e.type === "polyline") {
    const rect = rectOf(e);
    if (!rect) return typeof value === "number" ? [vertexDimension(e, e.points.length - 2, e.points.length - 1, value, layer)] : [];
    const size = typeof value === "number" ? { width: value } : value;
    const [first, second] = rect.widthFirst ? [size.width, size.height] : [size.height, size.width];
    // Corners run counterclockwise or not; the outside is to the right only when they do.
    const ccw = rect.u.x * rect.v.y - rect.u.y * rect.v.x > 0;
    const side = (i: number, j: number, v: number) => (ccw ? vertexDimension(e, i, j, v, layer) : vertexDimension(e, j, i, v, layer));
    return [...(first !== undefined ? [side(0, 1, first)] : []), ...(second !== undefined ? [side(1, 2, second)] : [])];
  }
  const dim = typeof value === "number" ? quickEditDimension(e, value, layer) : null;
  return dim ? [dim] : [];
}

/** The driving dimension that holds a quick-edited line, circle or arc value, placed clear of the geometry. */
function quickEditDimension(e: Entity, value: number, layer?: string): DimensionEntity | null {
  const o = layer ? { layer } : {};
  let dim: DimensionEntity | null = null;
  if (e.type === "line") {
    const dx = e.b.x - e.a.x;
    const dy = e.b.y - e.a.y;
    const len = Math.hypot(dx, dy);
    const off = Math.max(len * 0.15, 1e-3);
    const mid = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
    dim = dimOfLine(e, { x: mid.x - (dy / len) * off, y: mid.y + (dx / len) * off }, o);
  } else if (e.type === "circle" || e.type === "arc") {
    dim = dimOfCircle(e, { x: e.center.x + e.radius * 2, y: e.center.y }, "radial", o);
  }
  return dim ? { ...dim, driving: true, value } : null;
}
