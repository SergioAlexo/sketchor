import type { Command } from "../commands";
import { attachPoints } from "../constraintBuilder";
import { pointRefAt } from "../constraintDisplay";
import type { PointRef } from "../constraints";
import type { SketchDocument } from "../document";
import type { ArcEntity, CircleEntity, DimensionEntity, Entity, EntityId, LineEntity } from "../entities";
import { arcSweep, dist, type Point } from "../geometry";

/**
 * SK-04: trim, split, join and explode replace entities with new ones, which
 * would silently turn every associative dimension on them into a free one.
 *
 * A point reference follows its point: a new entity with an attach point at
 * the same position takes it. A circle/arc or line target follows the piece on
 * the same circle / the same carrier line. What has nowhere to go is dropped,
 * the point it held is kept in `defPoints` (so the dimension does not move),
 * and a driving dimension that can no longer drive becomes a reference.
 */
export function repointDimensions(
  removed: readonly Entity[],
  added: readonly Entity[],
  dims: readonly DimensionEntity[],
): DimensionEntity[] {
  const gone = new Map<EntityId, Entity>(removed.map((e) => [e.id, e]));
  const out: DimensionEntity[] = [];
  for (const dim of dims) {
    if (gone.has(dim.id)) continue;
    const next = repointOne(dim, gone, added);
    if (next) out.push(next);
  }
  return out;
}

/** Appends the dimension updates a delete-and-add batch calls for, so both stay one undo step. */
export function withRepointedDimensions(doc: SketchDocument, commands: readonly Command[]): Command[] {
  const removed: Entity[] = [];
  const added: Entity[] = [];
  for (const c of commands) {
    if (c.type === "delete-entities") {
      for (const id of c.ids) {
        const e = doc.get(id);
        if (e) removed.push(e);
      }
    } else if (c.type === "add-entity") added.push(c.entity);
  }
  if (removed.length === 0) return [...commands];
  const dims = doc.all().filter((e): e is DimensionEntity => e.type === "dimension");
  const updates = repointDimensions(removed, added, dims);
  return [...commands, ...updates.map((entity): Command => ({ type: "update-entity", entity }))];
}

/** Position tolerance, relative to the size of the coordinates involved. */
const tolAt = (p: Point): number => 1e-7 * Math.max(1, Math.abs(p.x), Math.abs(p.y));

const same = (a: Point, b: Point): boolean => dist(a, b) <= tolAt(a);

function repointOne(dim: DimensionEntity, gone: ReadonlyMap<EntityId, Entity>, added: readonly Entity[]): DimensionEntity | null {
  const refGone = dim.refs?.some((r) => r && gone.has(r.entityId));
  const targetGone = dim.target !== undefined && gone.has(dim.target);
  const targetsGone = dim.targets?.some((id) => gone.has(id));
  if (!refGone && !targetGone && !targetsGone) return null;

  const defPoints = dim.defPoints.slice();
  const next: DimensionEntity = { ...dim, defPoints };
  let lost = false;

  if (refGone) {
    next.refs = dim.refs!.map((ref, i) => {
      if (!ref || !gone.has(ref.entityId)) return ref;
      const at = pointRefAt((id) => gone.get(id), ref);
      if (!at) return null;
      // The reference wins over the stored point, so the stored one may be stale.
      defPoints[i] = at;
      const found = refAt(added, at, ref);
      if (!found) lost = true;
      return found;
    });
    if (next.refs.every((r) => !r)) delete next.refs;
  }

  if (targetGone) {
    const old = gone.get(dim.target!)!;
    const found = old.type === "circle" || old.type === "arc" ? sameCircle(added, old, dim.defPoints[1]) : null;
    if (found) next.target = found.id;
    else {
      delete next.target;
      if (old.type === "circle" || old.type === "arc") defPoints[0] = old.center;
      lost = true;
    }
  }

  if (targetsGone) {
    const ids = dim.targets!.map((id, i) => {
      const old = gone.get(id);
      if (!old) return id;
      return old.type === "line" ? sameLine(added, old, dim.defPoints[i * 2 + 1])?.id : undefined;
    });
    if (ids[0] && ids[1]) next.targets = [ids[0], ids[1]];
    else {
      delete next.targets;
      lost = true;
    }
  }

  if (lost && next.driving) {
    next.driving = false;
    delete next.value;
    delete next.expression;
  }
  return next;
}

/** A new entity's reference to the point at `at`, preferring the same kind of point (centre to centre). */
function refAt(added: readonly Entity[], at: Point, old: PointRef): PointRef | null {
  const wantCenter = old.point === "center";
  let other: PointRef | null = null;
  for (const e of added) {
    for (const p of attachPoints(e)) {
      if (!same(at, p.at)) continue;
      if ((p.ref.point === "center") === wantCenter) return p.ref;
      other ??= p.ref;
    }
    // A line's midpoint is not an attach point; it survives only on an identical span.
    if (wantCenter && e.type === "line" && same(at, { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 })) {
      other ??= { entityId: e.id, point: "center" };
    }
  }
  return other;
}

/** The circle or arc on the same circle; of several arcs, the one that reaches toward `toward`. */
function sameCircle(added: readonly Entity[], old: CircleEntity | ArcEntity, toward: Point | undefined): Entity | null {
  const tol = tolAt(old.center);
  const found = added.filter(
    (e): e is CircleEntity | ArcEntity =>
      (e.type === "circle" || e.type === "arc") && same(e.center, old.center) && Math.abs(e.radius - old.radius) <= tol,
  );
  if (!toward) return found[0] ?? null;
  const angle = Math.atan2(toward.y - old.center.y, toward.x - old.center.x);
  const covers = (e: CircleEntity | ArcEntity) =>
    e.type === "circle" || arcSweep(e.startAngle, angle, e.ccw) <= arcSweep(e.startAngle, e.endAngle, e.ccw) + 1e-9;
  return found.find(covers) ?? found[0] ?? null;
}

/** The line on the same carrier; of several, the one nearest `toward`. */
function sameLine(added: readonly Entity[], old: LineEntity, toward: Point | undefined): Entity | null {
  const dx = old.b.x - old.a.x;
  const dy = old.b.y - old.a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return null;
  const off = (p: Point) => Math.abs((p.x - old.a.x) * dy - (p.y - old.a.y) * dx) / len;
  const found = added.filter((e): e is LineEntity => e.type === "line" && off(e.a) <= tolAt(e.a) && off(e.b) <= tolAt(e.b));
  if (!toward) return found[0] ?? null;
  const gap = (l: LineEntity) => Math.min(dist(l.a, toward), dist(l.b, toward));
  return found.sort((a, b) => gap(a) - gap(b))[0] ?? null;
}
