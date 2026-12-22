import type { PolylineEntity } from "./entities";
import { dist, type Point } from "./geometry";

/**
 * MF-01: corner relief for CNC routers. A round cutter leaves a radius in every
 * inside corner, so a square part will not seat in a square pocket. The outline
 * is widened at each such corner by an arc of the cutter's radius that passes
 * through the corner: "dogbone" centres it on the bisector, "t-bone" on the
 * longer of the two edges.
 *
 * The polyline is read as a pocket: a corner is relieved when the inside of the
 * outline turns through less than 180 degrees there. Corners next to arc legs
 * are left alone.
 */
export type ReliefStyle = "dogbone" | "t-bone";

export interface ReliefResult {
  entity: PolylineEntity;
  relieved: number;
  /** Corners that qualify but whose edges are too short (or, for a T-bone, are not square). */
  skipped: number;
}

const EPS = 1e-6;

export function relieveCorners(poly: PolylineEntity, radius: number, style: ReliefStyle = "dogbone"): ReliefResult {
  const pts = poly.points;
  const n = pts.length;
  const none = { entity: poly, relieved: 0, skipped: 0 };
  if (!poly.closed || n < 3 || !(radius > 0)) return none;
  const bulge = (i: number) => poly.bulges?.[i] ?? 0;

  // Twice the signed area (arc legs do not change which way the outline runs).
  let area = 0;
  for (let i = 0; i < n; i++) area += pts[i].x * pts[(i + 1) % n].y - pts[(i + 1) % n].x * pts[i].y;
  const turn = area >= 0 ? 1 : -1;

  /** Room already taken on leg i (from vertex i to i+1) by reliefs. */
  const used = new Array<number>(n).fill(0);
  /** What replaces vertex i: its points, each with the bulge of the leg leaving it. */
  const replacement = new Map<number, { p: Point; bulge: number }[]>();
  let skipped = 0;

  for (let i = 0; i < n; i++) {
    const before = (i + n - 1) % n;
    if (bulge(before) || bulge(i)) continue;
    const v = pts[i];
    const prev = pts[before];
    const next = pts[(i + 1) % n];
    const l1 = dist(v, prev);
    const l2 = dist(v, next);
    if (l1 < EPS || l2 < EPS) continue;
    const u1 = { x: (prev.x - v.x) / l1, y: (prev.y - v.y) / l1 };
    const u2 = { x: (next.x - v.x) / l2, y: (next.y - v.y) / l2 };
    // Cross of the incoming and outgoing directions: same sign as the outline's turn = an inside corner of the pocket.
    const cross = -u1.x * u2.y + u1.y * u2.x;
    if (cross * turn <= EPS) continue;
    const theta = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
    const along = (u: Point, t: number) => ({ x: v.x + u.x * t, y: v.y + u.y * t });

    if (style === "dogbone") {
      // The circle through the corner, centred on the bisector, cuts each edge this far from it.
      const t = 2 * radius * Math.cos(theta / 2);
      if (used[before] + t > l1 - EPS || used[i] + t > l2 - EPS) {
        skipped++;
        continue;
      }
      used[before] += t;
      used[i] += t;
      replacement.set(i, [
        { p: along(u1, t), bulge: turn * Math.tan((Math.PI - theta) / 2) },
        { p: along(u2, t), bulge: 0 },
      ]);
    } else {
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
    // The leg leaving this vertex keeps its own arc.
    bulges[bulges.length - 1] = bulge(i);
  }
  return { entity: { ...poly, points, bulges }, relieved: replacement.size, skipped };
}
