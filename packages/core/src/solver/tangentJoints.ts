import { constraintEntityIds, type Constraint, type PointRef } from "../constraints";
import { centerOf, directionOf, pointOf, type SketchModel } from "./model";
import { cross, div, dot, konst, length, mul, vsub, type Num, type Vec } from "./num";

/**
 * SK-10: tangency at a point the two curves already share — the joint of
 * every fillet and slot, where a line's end *is* the arc's end.
 *
 * The general equation ("the centre is a radius away from the line") is the
 * wrong one there. Once the shared point is on the circle, the centre can
 * only get *closer* to the line than a radius, so the residual touches zero
 * without crossing it: a double root. Its gradient at the solution repeats
 * the coincidence's, so Newton steps halve the error instead of squaring it
 * (a slot spent all 64 iterations and ended a millionth of a radian off), the
 * rank is short by one (a fully dimensioned slot read as free to move and its
 * tangencies as redundant), and nothing resists the arc ending up on the
 * other side.
 *
 * With the joint known, tangency is a statement about directions there: the
 * line is square to the radius, or the two centres are in line with the point.
 */

const key = (r: PointRef) => `${r.entityId}:${r.point}${r.point === "vertex" ? (r.index ?? 0) : ""}`;

/** Finds, for each tangent constraint, a point that other constraints put on both curves. */
export function addTangentJoints(model: SketchModel, constraints: readonly Constraint[]): void {
  const tangents = constraints.filter((c) => c.type === "tangent");
  if (tangents.length === 0) return;

  // Points tied together by coincidence are one point.
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while ((parent.get(root) ?? root) !== root) root = parent.get(root)!;
    return root;
  };
  for (const c of constraints) if (c.type === "coincident") parent.set(find(key(c.a)), find(key(c.b)));

  // Which of those points lie on each curve: its own ends, and whatever is constrained onto it.
  const on = new Map<string, Map<string, PointRef>>();
  const wanted = new Set(tangents.flatMap(constraintEntityIds));
  const put = (id: string, ref: PointRef) => {
    if (!wanted.has(id)) return;
    const points = on.get(id) ?? on.set(id, new Map()).get(id)!;
    const cluster = find(key(ref));
    if (!points.has(cluster)) points.set(cluster, ref);
  };
  for (const id of wanted) {
    const type = model.entities.get(id)?.type;
    if (type === "line" || type === "arc") for (const point of ["a", "b"] as const) put(id, { entityId: id, point });
  }
  for (const c of constraints) if (c.type === "point-on-curve" && c.segment === undefined) put(c.entityId, c.point);

  const joints = new Map<string, PointRef>();
  for (const c of tangents) {
    if (c.type !== "tangent" || !joinable(model, c.a, c.b)) continue;
    let best = Infinity;
    for (const [cluster, ref] of on.get(c.a) ?? []) {
      if (!on.get(c.b)?.has(cluster)) continue;
      const off = Math.abs(jointResidual(model, c.a, c.b, ref)?.v ?? Infinity);
      if (off < best) {
        best = off;
        joints.set(c.id, ref);
      }
    }
  }
  if (joints.size > 0) model.joints = joints;
}

/** Line + round or round + round; ellipses and splines have their own foot parameter. */
function joinable(model: SketchModel, a: string, b: string): boolean {
  const types = [a, b].map((id) => model.entities.get(id)?.type);
  const round = types.filter((t) => t === "circle" || t === "arc").length;
  return round === 2 || (round === 1 && types.includes("line"));
}

const over = (n: Num, u: Vec, v: Vec): Num => {
  const denom = mul(length(u), length(v));
  return div(n, denom.v < 1e-12 ? konst(1e-12) : denom);
};

/** How far from tangent the two curves are at `joint`, as the sine of the angle. */
export function jointResidual(model: SketchModel, a: string, b: string, joint: PointRef): Num | null {
  const p = pointOf(model, joint);
  if (!p) return null;
  const [ca, cb] = [centerOf(model, a), centerOf(model, b)];
  if (ca && cb) {
    const [u, v] = [vsub(ca, p), vsub(cb, p)];
    return over(cross(u, v), u, v);
  }
  const center = ca ?? cb;
  const d = directionOf(model, ca ? b : a);
  if (!center || !d) return null;
  const r = vsub(center, p);
  return over(dot(d, r), d, r);
}
