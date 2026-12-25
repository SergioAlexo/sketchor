import type { Command } from "./commands";
import type { Entity, EntityId, PolylineEntity } from "./entities";
import { bulgeToArc, dist, type Point } from "./geometry";
import { joinEntities } from "./joinExplode";

/**
 * MF-01: corner relief for CNC routers. A round cutter leaves a radius in every
 * inside corner, so a square part will not seat in a square pocket. The outline
 * is widened at each such corner by an arc of the cutter's radius that passes
 * through the corner: "dogbone" centres it on the bisector, "t-bone" on the
 * longer of the two edges (straight edges only).
 *
 * The polyline is read as a pocket: a corner is relieved when the inside of the
 * outline turns through less than 180 degrees there, measured between the
 * edges' tangents, so a corner beside an arc counts too.
 */
export type ReliefStyle = "dogbone" | "t-bone";

export interface ReliefResult {
  entity: PolylineEntity;
  relieved: number;
  /** Corners that qualify but whose edges are too short (or, for a T-bone, are not square). */
  skipped: number;
}

const EPS = 1e-6;
const TAU = Math.PI * 2;

export function relieveCorners(poly: PolylineEntity, radius: number, style: ReliefStyle = "dogbone"): ReliefResult {
  const pts = poly.points;
  const n = pts.length;
  const none = { entity: poly, relieved: 0, skipped: 0 };
  if (!poly.closed || n < 3 || !(radius > 0)) return none;
  const bulge = (i: number) => poly.bulges?.[i] ?? 0;

  // Twice the signed area, arc legs included: an outline that is mostly arc has next to none between its vertices.
  let area = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area += a.x * b.y - b.x * a.y;
    const arc = bulge(i) ? bulgeToArc(a, b, bulge(i)) : null;
    if (!arc) continue;
    const sweep = 4 * Math.atan(bulge(i));
    area += arc.radius * arc.radius * (sweep - Math.sin(sweep));
  }
  const turn = area >= 0 ? 1 : -1;

  /** The leg from vertex i to i+1: its length, travel directions at both ends, and its circle when it is an arc. */
  const legs = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const length = dist(a, b);
    const chord = length < EPS ? { x: 0, y: 0 } : { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    const arc = bulge(i) ? bulgeToArc(a, b, bulge(i)) : null;
    if (!arc) return { length, out: chord, in: chord, arc: null };
    const half = 2 * Math.atan(bulge(i));
    const turned = (angle: number) => ({ x: chord.x * Math.cos(angle) - chord.y * Math.sin(angle), y: chord.x * Math.sin(angle) + chord.y * Math.cos(angle) });
    return { length: arc.radius * Math.abs(2 * half), out: turned(-half), in: turned(half), arc };
  });

  /** Room already taken on each leg by reliefs, and the angle they took off an arc leg. */
  const used = new Array<number>(n).fill(0);
  const trimmed = new Array<number>(n).fill(0);
  /** What replaces vertex i: its points, each with the bulge of the leg leaving it. */
  const replacement = new Map<number, { p: Point; bulge: number }[]>();
  let skipped = 0;

  for (let i = 0; i < n; i++) {
    const before = (i + n - 1) % n;
    const v = pts[i];
    const l1 = legs[before].length;
    const l2 = legs[i].length;
    if (l1 < EPS || l2 < EPS) continue;
    const u1 = { x: -legs[before].in.x, y: -legs[before].in.y };
    const u2 = legs[i].out;
    // Cross of the incoming and outgoing directions: same sign as the outline's turn = an inside corner of the pocket.
    const cross = -u1.x * u2.y + u1.y * u2.x;
    if (cross * turn <= EPS) continue;
    const theta = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
    const along = (u: Point, t: number) => ({ x: v.x + u.x * t, y: v.y + u.y * t });

    if (style === "dogbone") {
      const sum = { x: u1.x + u2.x, y: u1.y + u2.y };
      const size = Math.hypot(sum.x, sum.y);
      if (size < EPS) continue;
      // The cutter's circle passes through the corner, centred on the bisector.
      const centre = along({ x: sum.x / size, y: sum.y / size }, radius);
      /** Where that circle leaves a leg again, and how much of the leg that takes. */
      const cut = (leg: number, u: Point, incoming: boolean): { p: Point; length: number; angle: number } | null => {
        const arc = legs[leg].arc;
        if (!arc) {
          const t = 2 * radius * ((u.x * sum.x + u.y * sum.y) / size);
          return t > EPS ? { p: along(u, t), length: t, angle: 0 } : null;
        }
        // Two circles through the corner meet again at its mirror image in the line of their centres.
        const dx = arc.center.x - centre.x;
        const dy = arc.center.y - centre.y;
        const d = Math.hypot(dx, dy);
        if (d < EPS) return null;
        const k = (2 * ((v.x - centre.x) * dx + (v.y - centre.y) * dy)) / (d * d);
        const p = { x: centre.x + k * dx - (v.x - centre.x), y: centre.y + k * dy - (v.y - centre.y) };
        const angleOf = (q: Point) => Math.atan2(q.y - arc.center.y, q.x - arc.center.x);
        const way = Math.sign(bulge(leg)) * (incoming ? -1 : 1);
        const angle = (((way * (angleOf(p) - angleOf(v))) % TAU) + TAU) % TAU;
        return angle > EPS ? { p, length: arc.radius * angle, angle } : null;
      };
      const a = cut(before, u1, true);
      const b = cut(i, u2, false);
      if (!a || !b || used[before] + a.length > l1 - EPS || used[i] + b.length > l2 - EPS) {
        skipped++;
        continue;
      }
      used[before] += a.length;
      used[i] += b.length;
      trimmed[before] += a.angle;
      trimmed[i] += b.angle;
      const angleOf = (q: Point) => Math.atan2(q.y - centre.y, q.x - centre.x);
      const sweep = (((turn * (angleOf(b.p) - angleOf(a.p))) % TAU) + TAU) % TAU;
      replacement.set(i, [
        { p: a.p, bulge: turn * Math.tan(sweep / 4) },
        { p: b.p, bulge: 0 },
      ]);
    } else {
      // A T-bone runs along a straight edge: corners beside arcs are left to the dogbone.
      if (legs[before].arc || legs[i].arc) continue;
      const d = 2 * radius;
      const onFirst = l1 >= l2;
      const leg = onFirst ? before : i;
      if (Math.abs(theta - Math.PI / 2) > 0.02 || used[leg] + d > (onFirst ? l1 : l2) - EPS) {
        skipped++;
        continue;
      }
      used[leg] += d;
      // A half circle between the corner and a point one cutter diameter along the edge.
      replacement.set(
        i,
        onFirst
          ? [{ p: along(u1, d), bulge: turn }, { p: v, bulge: 0 }]
          : [{ p: v, bulge: turn }, { p: along(u2, d), bulge: 0 }],
      );
    }
  }

  if (replacement.size === 0) return { ...none, skipped };
  const points: Point[] = [];
  const bulges: number[] = [];
  for (let i = 0; i < n; i++) {
    for (const part of replacement.get(i) ?? [{ p: pts[i], bulge: 0 }]) {
      points.push(part.p);
      bulges.push(part.bulge);
    }
    // The leg leaving this vertex keeps its own arc, shortened by whatever the reliefs took off it.
    const arc = legs[i].arc;
    const sweep = 4 * Math.atan(Math.abs(bulge(i))) - trimmed[i];
    bulges[bulges.length - 1] = arc && trimmed[i] ? Math.sign(bulge(i)) * Math.tan(sweep / 4) : bulge(i);
  }
  return { entity: { ...poly, points, bulges }, relieved: replacement.size, skipped };
}

export interface ReliefPlan {
  commands: Command[];
  /** The relieved outlines, to select afterwards. */
  outlines: EntityId[];
  /** Closed outlines found, relieved or not. */
  loops: number;
  relieved: number;
  skipped: number;
}

/**
 * Relief for everything closed in a selection. Separate lines and arcs that meet end to end in a loop (a rectangle
 * drawn as four lines) are joined into one outline first; open chains, and loops where no corner is relieved, are
 * left as they are.
 */
export function reliefCommands(entities: readonly Entity[], radius: number, style: ReliefStyle = "dogbone"): ReliefPlan {
  const plan: ReliefPlan = { commands: [], outlines: [], loops: 0, relieved: 0, skipped: 0 };
  const relieve = (outline: PolylineEntity, commit: (entity: PolylineEntity) => Command[]) => {
    const r = relieveCorners(outline, radius, style);
    plan.loops += 1;
    plan.relieved += r.relieved;
    plan.skipped += r.skipped;
    if (!r.relieved) return;
    plan.commands.push(...commit(r.entity));
    plan.outlines.push(r.entity.id);
  };
  const pieces: Entity[] = [];
  for (const e of entities) {
    if (e.type === "polyline" && e.closed) relieve(e, (entity) => [{ type: "update-entity", entity }]);
    else if (e.type === "line" || e.type === "arc" || e.type === "polyline") pieces.push(e);
  }
  for (const { polyline, replaced } of joinEntities(pieces)) {
    if (polyline.closed) relieve(polyline, (entity) => [{ type: "delete-entities", ids: replaced }, { type: "add-entity", entity }]);
  }
  return plan;
}
