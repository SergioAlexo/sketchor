import type { Command } from "./commands";
import { newConstraintId, type Constraint, type PointRef } from "./constraints";
import type { SketchDocument } from "./document";
import { newEntityId, type DimensionEntity, type LineEntity } from "./entities";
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

/** Where the two lines, extended without limit, cross; null when parallel. */
function carrierCrossing(l: LineEntity, m: LineEntity): Point | null {
  const u = { x: l.b.x - l.a.x, y: l.b.y - l.a.y };
  const v = { x: m.b.x - m.a.x, y: m.b.y - m.a.y };
  const cross = u.x * v.y - u.y * v.x;
  if (Math.abs(cross) <= 1e-9 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)) return null;
  const t = ((m.a.x - l.a.x) * v.y - (m.a.y - l.a.y) * v.x) / cross;
  return { x: l.a.x + u.x * t, y: l.a.y + u.y * t };
}
