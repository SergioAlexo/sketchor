import { isActive, type Constraint, type PointRef } from "./constraints";
import type { Entity, EntityId } from "./entities";
import type { Point } from "./geometry";
import { arcPointAt, dist } from "./geometry";
import { closestParam, pathOf } from "./intersect";
import { kindBounds } from "./kinds/registry";
import { ellipsePointAt, ellipseSweep, isFullEllipse } from "./ellipse";
import { nurbsDomain, nurbsPointAt } from "./nurbs";

/**
 * SK-03: profile health. Every end of an open curve is one of:
 *  - `tied`: a constraint holds it (coincident, point-on-curve, midpoint), so it stays joined when a dimension changes;
 *  - `untied`: it touches another curve (an end, or anywhere along it) only by position - the loop closes now, but
 *    nothing keeps it closed;
 *  - `open`: it touches nothing.
 * Curves with no ends (circles, closed polylines and splines, full ellipses) have nothing to report.
 */

export type EndStatus = "open" | "untied" | "tied";

export interface ProfileEnd {
  entityId: EntityId;
  point: Point;
  ref: PointRef;
  status: EndStatus;
}

interface End {
  point: Point;
  ref: PointRef;
}

/** The two ends of an open curve, with the reference a constraint would use for each; none for a closed one. */
export function endsOf(e: Entity): End[] {
  switch (e.type) {
    case "line":
      return [
        { point: e.a, ref: { entityId: e.id, point: "a" } },
        { point: e.b, ref: { entityId: e.id, point: "b" } },
      ];
    case "arc":
      return [
        { point: arcPointAt(e.center, e.radius, e.startAngle), ref: { entityId: e.id, point: "a" } },
        { point: arcPointAt(e.center, e.radius, e.endAngle), ref: { entityId: e.id, point: "b" } },
      ];
    case "polyline": {
      if (e.closed || e.points.length < 2) return [];
      const last = e.points.length - 1;
      return [
        { point: e.points[0], ref: { entityId: e.id, point: "vertex", index: 0 } },
        { point: e.points[last], ref: { entityId: e.id, point: "vertex", index: last } },
      ];
    }
    case "spline": {
      if (e.closed) return [];
      const [t0, t1] = nurbsDomain(e);
      return [
        { point: nurbsPointAt(e, t0), ref: { entityId: e.id, point: "a" } },
        { point: nurbsPointAt(e, t1), ref: { entityId: e.id, point: "b" } },
      ];
    }
    case "ellipse":
      if (isFullEllipse(e)) return [];
      return [
        { point: ellipsePointAt(e, e.start), ref: { entityId: e.id, point: "a" } },
        { point: ellipsePointAt(e, e.start + ellipseSweep(e)), ref: { entityId: e.id, point: "b" } },
      ];
    default:
      return [];
  }
}

const sameRef = (a: PointRef, b: PointRef): boolean => a.entityId === b.entityId && a.point === b.point && (a.index ?? 0) === (b.index ?? 0);

/** Above this many end-against-curve tests the "touches along a curve" check is skipped (ends are still matched by position). */
const CURVE_TEST_BUDGET = 4_000_000;

/**
 * Every end of every open curve in `entities`, classified. `tolerance` is the distance (mm) at which things touch.
 * Works on what it is given, so the caller passes the entities of one space.
 */
export function profileEnds(entities: readonly Entity[], constraints: readonly Constraint[] = [], tolerance = 1e-6): ProfileEnd[] {
  const held: PointRef[] = [];
  for (const c of constraints.filter(isActive)) {
    if (c.type === "coincident") held.push(c.a, c.b);
    else if (c.type === "point-on-curve" || c.type === "midpoint") held.push(c.point);
  }
  const all: ProfileEnd[] = [];
  const cell = Math.max(tolerance * 4, 1e-9);
  const grid = new Map<string, number[]>();
  const key = (x: number, y: number) => `${Math.round(x / cell)},${Math.round(y / cell)}`;
  for (const e of entities) {
    for (const end of endsOf(e)) {
      const status: EndStatus = held.some((h) => sameRef(h, end.ref)) ? "tied" : "open";
      const index = all.push({ entityId: e.id, point: end.point, ref: end.ref, status }) - 1;
      const k = key(end.point.x, end.point.y);
      const bucket = grid.get(k);
      if (bucket) bucket.push(index);
      else grid.set(k, [index]);
    }
  }
  const touchesEnd = (p: ProfileEnd, index: number): boolean => {
    const cx = Math.round(p.point.x / cell);
    const cy = Math.round(p.point.y / cell);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          if (j !== index && all[j].entityId !== p.entityId && dist(all[j].point, p.point) <= tolerance) return true;
        }
      }
    }
    return false;
  };
  const bounds = entities.map((e) => kindBounds(e));
  const testCurves = all.filter((p) => p.status === "open").length * entities.length <= CURVE_TEST_BUDGET;
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    if (p.status === "tied") continue;
    let touches = touchesEnd(p, i);
    for (let k = 0; testCurves && !touches && k < entities.length; k++) {
      const e = entities[k];
      const b = bounds[k];
      if (e.id === p.entityId || (b && (p.point.x < b.minX - tolerance || p.point.x > b.maxX + tolerance || p.point.y < b.minY - tolerance || p.point.y > b.maxY + tolerance))) continue;
      const path = pathOf(e);
      touches = !!path && path.curves.some((c) => closestParam(c, p.point).distance <= tolerance);
    }
    if (touches) p.status = "untied";
  }
  return all;
}

/** How many ends are in each state, for a status readout. */
export function profileSummary(ends: readonly ProfileEnd[]): Record<EndStatus, number> {
  const out: Record<EndStatus, number> = { open: 0, untied: 0, tied: 0 };
  for (const e of ends) out[e.status]++;
  return out;
}

/** A run of joined curves that did not close: its two free ends, and how many curves it is made of. */
export interface OpenRun {
  start: Point;
  end: Point;
  pieces: number;
}

/** One free end and what it should have met: the nearest other free end, or null when nothing is near enough to be meant. */
export interface EndGap {
  run: number;
  at: Point;
  to: Point | null;
  gap: number;
}

/** Above this many runs only a run's own other end is looked at. */
const MAX_GAP_RUNS = 1500;

/**
 * Where open outlines fail to meet, two entries per run (start, end). An outline broken in two places is two runs, and
 * each gap lies between one's end and the other's - not between the ends of the same run, which are far apart. A lone
 * curve's own two ends are never a gap, and it only counts as nearly meeting something closer than half its length.
 */
export function endGaps(runs: readonly OpenRun[]): EndGap[] {
  const ends = runs.flatMap((r, run) => [{ run, at: r.start }, { run, at: r.end }]);
  return ends.map(({ run, at }, i) => {
    const own = runs[run].pieces > 1 ? ends[i ^ 1].at : null;
    let to = own;
    let gap = own ? dist(at, own) : runs[run].pieces > 1 ? Infinity : dist(runs[run].start, runs[run].end) / 2;
    if (runs.length <= MAX_GAP_RUNS) {
      for (const other of ends) {
        if (other.run === run) continue;
        const d = dist(at, other.at);
        if (d < gap) {
          gap = d;
          to = other.at;
        }
      }
    }
    return { run, at, to, gap: to ? gap : 0 };
  });
}
