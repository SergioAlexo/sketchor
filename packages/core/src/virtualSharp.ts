import type { Command } from "./commands";
import { newConstraintId, type Constraint, type PointRef } from "./constraints";
import type { SketchDocument } from "./document";
import { newEntityId, type DimensionEntity, type EntityId, type LineEntity, type PolylineEntity } from "./entities";
import { dist, type Point } from "./geometry";

/**
 * SK-07: a fillet or chamfer cuts a corner back, and whatever was measured or
 * constrained to that corner would silently move to the new end of the line.
 * Instead a construction point stays at the old corner - the virtual sharp -
 * held on both lines' extensions, and those references move to it.
 *
 * Returns the commands to append to the fillet's batch. `before` and `after`
 * are the two lines as they were and as trimmed.
 */
export function virtualSharpCommands(doc: SketchDocument, before: readonly [LineEntity, LineEntity], after: readonly [LineEntity, LineEntity]): Command[] {
  const corner = carrierCrossing(before[0], before[1]);
  if (!corner) return [];
  const tol = 1e-6 * Math.max(1, Math.abs(corner.x), Math.abs(corner.y));

  // The line ends that were at the corner and have moved away from it.
  const cut = before.flatMap((line, i) =>
    (["a", "b"] as const).filter((end) => dist(line[end], corner) <= tol && dist(after[i][end], corner) > tol).map((end) => ({ entityId: line.id, end })),
  );
  if (cut.length === 0) return [];
  const atCorner = (ref: PointRef | null | undefined): boolean => !!ref && cut.some((c) => c.entityId === ref.entityId && c.end === ref.point);

  const sharpId = newEntityId();
  const sharp: PointRef = { entityId: sharpId, point: "a" };
  const commands: Command[] = [];
  const moved: Constraint[] = [];
  let used = false;

  for (const constraint of doc.constraints()) {
    const fields = constraint as unknown as Record<string, PointRef>;
    const hits = ["a", "b", "point"].filter((k) => typeof fields[k] === "object" && atCorner(fields[k]));
    if (hits.length === 0) continue;
    commands.push({ type: "remove-constraint", id: constraint.id });
    // The joint between the two lines is what the fillet replaces.
    if (constraint.type === "coincident" && hits.length === 2) continue;
    used = true;
    moved.push({ ...constraint, ...Object.fromEntries(hits.map((k) => [k, sharp])) } as Constraint);
  }

  const dims: DimensionEntity[] = [];
  for (const e of doc.all()) {
    if (e.type !== "dimension" || !e.refs?.some(atCorner)) continue;
    used = true;
    dims.push({ ...e, refs: e.refs.map((r) => (atCorner(r) ? sharp : r)) });
  }

  if (!used) return commands;
  const layer = before[0].layer;
  commands.push({ type: "add-entity", entity: { id: sharpId, type: "point", p: corner, construction: true, ...(layer ? { layer } : {}) } });
  for (const line of after) commands.push({ type: "add-constraint", constraint: { id: newConstraintId(), type: "point-on-curve", point: sharp, entityId: line.id } });
  for (const constraint of moved) commands.push({ type: "add-constraint", constraint });
  for (const entity of dims) commands.push({ type: "update-entity", entity });
  return commands;
}

/**
 * The same for corners rounded inside a polyline: each rounded vertex became
 * two, so references to later vertices move along (without this they would
 * silently hold the wrong corner), and references to a rounded one go to a
 * virtual sharp held on both legs' extensions. Give every polyline of one
 * edit together: `before` is it as it was, `cut` its rounded vertex indices.
 */
export function polylineCornerCommands(doc: SketchDocument, corners: readonly { before: PolylineEntity; cut: readonly number[] }[]): Command[] {
  const maps = new Map(
    corners
      .filter((c) => c.cut.length > 0)
      .map(({ before, cut }) => {
        const rounded = new Set(cut);
        const first = (i: number): number => i + cut.filter((c) => c < i).length;
        const last = (i: number): number => first(i) + (rounded.has(i) ? 1 : 0);
        return [before.id, { before, rounded, first, last, sharps: new Map<number, EntityId>() }] as const;
      }),
  );
  if (maps.size === 0) return [];
  const move = (ref: PointRef): PointRef => {
    const map = maps.get(ref.entityId);
    if (!map || ref.point !== "vertex") return ref;
    const i = ref.index ?? 0;
    if (!map.rounded.has(i)) return map.first(i) === i ? ref : { ...ref, index: map.first(i) };
    let id = map.sharps.get(i);
    if (!id) map.sharps.set(i, (id = newEntityId()));
    return { entityId: id, point: "a" };
  };

  const constraints: Constraint[] = [];
  for (const constraint of doc.constraints()) {
    const fields = constraint as unknown as Record<string, unknown>;
    const changes: Record<string, unknown> = {};
    for (const key of ["a", "b", "point"]) {
      const ref = fields[key];
      if (typeof ref !== "object" || !ref) continue;
      const next = move(ref as PointRef);
      if (next !== ref) changes[key] = next;
    }
    const host = constraint.type === "point-on-curve" ? maps.get(constraint.entityId) : undefined;
    if (constraint.type === "point-on-curve" && host && constraint.segment !== undefined) {
      // A leg is named by the vertex it starts at, which may now be a rounded corner's second end.
      if (host.last(constraint.segment) !== constraint.segment) changes.segment = host.last(constraint.segment);
    }
    if (Object.keys(changes).length) constraints.push({ ...constraint, ...changes } as Constraint);
  }

  const dims: DimensionEntity[] = [];
  for (const e of doc.all()) {
    if (e.type !== "dimension" || !e.refs) continue;
    const refs = e.refs.map((r) => (r ? move(r) : r));
    if (refs.some((r, i) => r !== e.refs![i])) dims.push({ ...e, refs });
  }

  const commands: Command[] = [];
  for (const { before, last, sharps } of maps.values()) {
    for (const [i, id] of sharps) {
      const prev = (i - 1 + before.points.length) % before.points.length;
      commands.push({ type: "add-entity", entity: { id, type: "point", p: before.points[i], construction: true, ...(before.layer ? { layer: before.layer } : {}) } });
      const sharp: PointRef = { entityId: id, point: "a" };
      for (const segment of [last(prev), last(i)]) {
        commands.push({ type: "add-constraint", constraint: { id: newConstraintId(), type: "point-on-curve", point: sharp, entityId: before.id, segment } });
      }
    }
  }
  for (const constraint of constraints) commands.push({ type: "update-constraint", constraint });
  for (const entity of dims) commands.push({ type: "update-entity", entity });
  return commands;
}

/**
 * The extension lines of every virtual sharp: a construction point held on two
 * or more straight legs, joined to each leg it lies beyond. Screen aid only.
 */
export function virtualSharpExtensions(doc: SketchDocument): { pointId: EntityId; hostId: EntityId; a: Point; b: Point }[] {
  const held = new Map<EntityId, { hostId: EntityId; segment?: number }[]>();
  for (const c of doc.constraints()) {
    if (c.type !== "point-on-curve" || c.active === false) continue;
    const point = doc.get(c.point.entityId);
    if (point?.type !== "point" || !point.construction) continue;
    const list = held.get(point.id) ?? [];
    list.push({ hostId: c.entityId, segment: c.segment });
    held.set(point.id, list);
  }
  const out: { pointId: EntityId; hostId: EntityId; a: Point; b: Point }[] = [];
  for (const [pointId, hosts] of held) {
    const p = (doc.get(pointId) as { p: Point }).p;
    if (hosts.length < 2) continue;
    for (const { hostId, segment } of hosts) {
      const host = doc.get(hostId);
      let ends: [Point, Point] | null = null;
      if (host?.type === "line") ends = [host.a, host.b];
      else if (host?.type === "polyline" && segment !== undefined && !host.bulges?.[segment]) {
        const a = host.points[segment];
        const b = host.points[(segment + 1) % host.points.length];
        if (a && b) ends = [a, b];
      }
      if (!ends) continue;
      const [a, b] = ends;
      const length = dist(a, b);
      if (length <= 1e-9) continue;
      // Only past an end: a point on the leg itself needs no extension, one off its line has none.
      const t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (length * length);
      const off = Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) / length;
      if ((t >= -1e-9 && t <= 1 + 1e-9) || off > 1e-4 * Math.max(1, length)) continue;
      out.push({ pointId, hostId, a: t < 0 ? a : b, b: p });
    }
  }
  return out;
}

/** Where the two lines, extended without limit, cross; null when parallel. */
function carrierCrossing(l: LineEntity, m: LineEntity): Point | null {
  const u = { x: l.b.x - l.a.x, y: l.b.y - l.a.y };
  const v = { x: m.b.x - m.a.x, y: m.b.y - m.a.y };
  const cross = u.x * v.y - u.y * v.x;
  if (Math.abs(cross) <= 1e-9 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)) return null;
  const t = ((m.a.x - l.a.x) * v.y - (m.a.y - l.a.y) * v.x) / cross;
  return { x: l.a.x + u.x * t, y: l.a.y + u.y * t };
}
