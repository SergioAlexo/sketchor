import { newConstraintId, type Constraint } from "./constraints";
import type { PolylineEntity } from "./entities";
import { bulgeToArc, dist } from "./geometry";

/**
 * SK-15: a `radius` constraint on a polyline holds its rounded corners: every arc leg keeps the radius and stays
 * tangent to the legs beside it (the solver moves only the vertices; an arc leg keeps its bulge, i.e. how far it
 * turns). That one constraint is what makes a rounded rectangle or a slot stay one while its sides are resized.
 */

/** Signed angle an arc leg turns through; 0 for a straight leg. */
export const legTurn = (e: Pick<PolylineEntity, "bulges">, i: number): number => 4 * Math.atan(e.bulges?.[i] ?? 0);

/** The legs as vertex index pairs. */
export function polylineLegs(e: Pick<PolylineEntity, "points" | "closed">): [number, number][] {
  const n = e.points.length;
  return Array.from({ length: Math.max(0, e.closed ? n : n - 1) }, (_, i) => [i, (i + 1) % n]);
}

/** Pairs of consecutive legs with an arc among them - the joints the constraint keeps smooth. */
export function arcJoints(e: Pick<PolylineEntity, "points" | "closed" | "bulges">): [number, number][] {
  const count = polylineLegs(e).length;
  const out: [number, number][] = [];
  for (let i = 0; i < (e.closed ? count : count - 1); i++) {
    const next = (i + 1) % count;
    if (next !== i && (legTurn(e, i) || legTurn(e, next))) out.push([i, next]);
  }
  return out;
}

/** The radius a `radius` constraint would hold: the one all arc legs share, when each meets its neighbours smoothly; else null. */
export function polylineCornerRadius(e: PolylineEntity, tol = 1e-6): number | null {
  const legs = polylineLegs(e);
  let radius: number | null = null;
  for (const [i, j] of legs) {
    if (dist(e.points[i], e.points[j]) < 1e-9) return null;
    const arc = bulgeToArc(e.points[i], e.points[j], e.bulges?.[i] ?? 0);
    if (!arc) continue;
    if (radius !== null && Math.abs(arc.radius - radius) > tol) return null;
    radius ??= arc.radius;
  }
  if (radius === null) return null;
  const chord = (leg: number) => {
    const [i, j] = legs[leg];
    return Math.atan2(e.points[j].y - e.points[i].y, e.points[j].x - e.points[i].x);
  };
  for (const [a, b] of arcJoints(e)) {
    const off = chord(b) - legTurn(e, b) / 2 - (chord(a) + legTurn(e, a) / 2);
    if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) > 1e-6) return null;
  }
  return radius;
}

/** What keeps a freshly drawn rounded rectangle one: its corner radius, and its first side level or upright. */
export function roundedRectConstraints(e: PolylineEntity): Constraint[] {
  const radius = polylineCornerRadius(e);
  if (radius === null) return [];
  const out: Constraint[] = [{ id: newConstraintId(), type: "radius", entityId: e.id, value: radius }];
  const [p, q] = e.points;
  if (!legTurn(e, 0)) {
    if (Math.abs(p.y - q.y) < 1e-9) out.push({ id: newConstraintId(), type: "horizontal", entityId: e.id });
    else if (Math.abs(p.x - q.x) < 1e-9) out.push({ id: newConstraintId(), type: "vertical", entityId: e.id });
  }
  return out;
}
