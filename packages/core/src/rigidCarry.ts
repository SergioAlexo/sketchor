/**
 * SK-08: a rigid group has no stored shape - its shape is the geometry as it
 * is. So when a command moves or turns only some members (the move tool on one
 * line of a logo), the rest have to be carried along, or the new positions
 * would quietly become the group's new shape.
 */
import { attachPoints } from "./constraintBuilder";
import { isActive, type Constraint } from "./constraints";
import type { SketchDocument } from "./document";
import { rotated, translated, type Entity, type EntityId } from "./entities";
import type { Point } from "./geometry";
import "./kinds/builtin";
import { kindBounds } from "./kinds/registry";

/** The members of every rigid group as they are now. */
export function rigidSnapshot(doc: SketchDocument): Map<EntityId, Entity> {
  const out = new Map<EntityId, Entity>();
  for (const c of doc.constraints()) {
    if (c.type !== "rigid" || !isActive(c)) continue;
    for (const id of c.entityIds) {
      const e = doc.get(id);
      if (e) out.set(id, e);
    }
  }
  return out;
}

function pointsOf(e: Entity): Point[] {
  const attach = attachPoints(e).map((p) => p.at);
  if (attach.length) return attach;
  if (e.type === "text" || e.type === "mtext") return [e.at];
  if (e.type === "insert") return [e.insert];
  const box = kindBounds(e);
  return box ? [{ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }] : [];
}

/** The turn and shift that carry `before` onto `after`, or null when the entity was reshaped instead. */
function motionOf(before: Entity, after: Entity): { from: Point; to: Point; angle: number } | null {
  const a = pointsOf(before);
  const b = pointsOf(after);
  if (a.length === 0 || a.length !== b.length) return null;
  const mean = (ps: Point[]) => ({ x: ps.reduce((s, p) => s + p.x, 0) / ps.length, y: ps.reduce((s, p) => s + p.y, 0) / ps.length });
  const from = mean(a);
  const to = mean(b);
  let dot = 0;
  let cross = 0;
  for (let i = 0; i < a.length; i++) {
    const u = { x: a[i].x - from.x, y: a[i].y - from.y };
    const v = { x: b[i].x - to.x, y: b[i].y - to.y };
    dot += u.x * v.x + u.y * v.y;
    cross += u.x * v.y - u.y * v.x;
  }
  const angle = dot === 0 && cross === 0 ? 0 : Math.atan2(cross, dot);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tolerance = 1e-6 * Math.max(1, ...a.map((p) => Math.hypot(p.x - from.x, p.y - from.y)));
  const fits = a.every((p, i) => {
    const x = to.x + cos * (p.x - from.x) - sin * (p.y - from.y);
    const y = to.y + sin * (p.x - from.x) + cos * (p.y - from.y);
    return Math.hypot(x - b[i].x, y - b[i].y) <= tolerance;
  });
  if (!fits) return null;
  if (before.type === "circle" && after.type === "circle" && Math.abs(before.radius - after.radius) > tolerance) return null;
  return { from, to, angle };
}

/** Updated copies of the members a command left behind. */
export function carryRigid(doc: SketchDocument, before: ReadonlyMap<EntityId, Entity>): Entity[] {
  if (before.size === 0) return [];
  const out = new Map<EntityId, Entity>();
  const groups: Extract<Constraint, { type: "rigid" }>[] = [];
  for (const c of doc.constraints()) if (c.type === "rigid" && isActive(c)) groups.push(c);
  for (const group of groups) {
    const members = group.entityIds.filter((id) => before.has(id) && doc.get(id));
    const moved = members.filter((id) => doc.get(id) !== before.get(id));
    if (moved.length === 0 || moved.length === members.length) continue;
    const motion = motionOf(before.get(moved[0])!, doc.get(moved[0])!);
    if (!motion) continue;
    const { from, to, angle } = motion;
    if (Math.abs(angle) < 1e-12 && Math.hypot(to.x - from.x, to.y - from.y) < 1e-9) continue;
    for (const id of members) {
      if (moved.includes(id) || out.has(id)) continue;
      out.set(id, translated(rotated(doc.get(id)!, from, angle), to.x - from.x, to.y - from.y));
    }
  }
  return [...out.values()];
}
