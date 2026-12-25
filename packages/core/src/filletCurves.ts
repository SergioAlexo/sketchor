import type { ArcEntity, Entity, LineEntity } from "./entities";
import { dist, type Point } from "./geometry";
import { closestParam, entityFromPath, exactPathOf, intersectCurves, paramAtDistance, pointAt, subCurve, tangentAt, type XCurve } from "./intersect";

/**
 * Fillet between any two single-curve entities (C-08): line, arc, circle,
 * ellipse, spline. `filletLines` stays the exact closed form for two lines;
 * this is the numeric one for every other pair.
 *
 * The fillet circle's centre is `P1(t1) ± r·n1(t1) = P2(t2) ± r·n2(t2)` —
 * the same point offset by r along each curve's normal. That is two
 * equations in (t1, t2), solved by Newton from a grid of seeds for each of
 * the four side combinations; the candidate whose tangent points lie nearest
 * the user's two picks wins (the same rule that decides which quadrant of a
 * "+" gets rounded).
 *
 * Lines extend along their line to reach a tangent point; arcs, ellipse arcs
 * and splines do not. A circle or other closed curve is never trimmed (the
 * fillet arc is just added), as in AutoCAD. Radius 0 is the corner join:
 * trim/extend both to where they meet.
 */

export interface CurveFillet {
  first: Entity;
  second: Entity;
  /** The fillet arc (radius > 0), id left blank for the caller. */
  arc: ArcEntity | null;
}

interface Operand {
  entity: Entity;
  curve: XCurve;
  closed: boolean;
  /** Parameter of the click on the curve. */
  tc: number;
}

const operand = (entity: Entity, near: Point): Operand | null => {
  const path = exactPathOf(entity);
  if (!path || path.curves.length !== 1) return null;
  const curve = path.curves[0];
  return { entity, curve, closed: path.closed, tc: closestT(curve, near) };
};

function closestT(c: XCurve, p: Point): number {
  if (c.kind === "segment") {
    const dx = c.b.x - c.a.x;
    const dy = c.b.y - c.a.y;
    const l2 = dx * dx + dy * dy;
    return l2 > 0 ? ((p.x - c.a.x) * dx + (p.y - c.a.y) * dy) / l2 : 0;
  }
  // Sample: good enough to say which side of a tangent point the click is on.
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i <= 200; i++) {
    const d = dist(pointAt(c, i / 200), p);
    if (d < bd) {
      bd = d;
      best = i / 200;
    }
  }
  return best;
}

const normalAt = (c: XCurve, t: number): Point => {
  const d = tangentAt(c, t);
  return { x: -d.y, y: d.x };
};

/**
 * The most fillet centres one side combination can have. Offsetting a line or
 * an arc gives a line or a circle, and two of those meet at most twice, or
 * provably never - which spares the search its many hopeless starts. Infinity
 * where that does not hold (other curves, collapsed offsets) or the
 * two only touch, where the search needs all its starts.
 */
function maxCentres(a: XCurve, da: number, b: XCurve, db: number): number {
  const p = offsetShape(a, da);
  const q = offsetShape(b, db);
  if (!p || !q) return Infinity;
  if (p.rho === null && q.rho === null) return Infinity;
  // An offset shrunk to its centre: every point of the arc is a foot, so the count is not two.
  if ((p.rho ?? 1) < 1e-6 || (q.rho ?? 1) < 1e-6) return Infinity;
  if (p.rho !== null && q.rho !== null) {
    const d = dist(p.at, q.at);
    const slack = 1e-6 * (1 + d + p.rho + q.rho);
    const gap = Math.max(d - p.rho - q.rho, Math.abs(p.rho - q.rho) - d);
    return gap > slack ? 0 : gap < -slack ? 2 : Infinity;
  }
  const [line, circle] = p.rho === null ? [p, q] : [q, p];
  const rho = circle.rho ?? 0;
  const off = Math.abs((circle.at.x - line.at.x) * line.dir.y - (circle.at.y - line.at.y) * line.dir.x);
  const slack = 1e-6 * (1 + off + rho);
  return off - rho > slack ? 0 : off - rho < -slack ? 2 : Infinity;
}

/** A curve's offset as a line (`rho` null: a point and unit direction) or a circle (centre and radius). */
function offsetShape(c: XCurve, d: number): { at: Point; dir: Point; rho: number | null } | null {
  if (c.kind !== "segment" && c.kind !== "arc") return null;
  const p = pointAt(c, 0.5);
  const n = normalAt(c, 0.5);
  const at = { x: p.x + d * n.x, y: p.y + d * n.y };
  const dir = { x: n.y, y: -n.x };
  if (!(Math.abs(Math.hypot(dir.x, dir.y) - 1) < 1e-9)) return null; // no direction: a zero-length line
  return c.kind === "segment" ? { at, dir, rho: null } : { at: c.center, dir, rho: dist(at, c.center) };
}

const clampT = (c: XCurve, t: number): number => (c.kind === "segment" ? t : Math.min(1, Math.max(0, t)));

export function filletCurves(e1: Entity, e2: Entity, radius: number, near1: Point, near2: Point): CurveFillet | null {
  const a = operand(e1, near1);
  const b = operand(e2, near2);
  if (!a || !b || e1.id === e2.id) return null;
  if (radius <= 0) return cornerJoin(a, b);

  const segSeeds = [-2, -1, -0.5, 0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3];
  const curveSeeds = Array.from({ length: 17 }, (_, i) => i / 16);
  const seedsOf = (o: Operand): number[] => (o.curve.kind === "segment" ? segSeeds : curveSeeds);

  type Cand = { t1: number; t2: number; f1: Point; f2: Point; center: Point };
  const found: Cand[] = [];
  const resid = (s1: number, s2: number, t1: number, t2: number): Point => {
    const p1 = pointAt(a.curve, clampT(a.curve, t1));
    const p2 = pointAt(b.curve, clampT(b.curve, t2));
    const n1 = normalAt(a.curve, clampT(a.curve, t1));
    const n2 = normalAt(b.curve, clampT(b.curve, t2));
    return { x: p1.x + s1 * radius * n1.x - p2.x - s2 * radius * n2.x, y: p1.y + s1 * radius * n1.y - p2.y - s2 * radius * n2.y };
  };

  for (const s1 of [1, -1]) {
    for (const s2 of [1, -1]) {
      const most = maxCentres(a.curve, s1 * radius, b.curve, s2 * radius);
      if (most === 0) continue;
      const before = found.length;
      search: for (const u of seedsOf(a)) {
        for (const v of seedsOf(b)) {
          let t1 = u;
          let t2 = v;
          let ok = false;
          let before1 = NaN;
          let before2 = NaN;
          for (let it = 0; it < 40; it++) {
            const f = resid(s1, s2, t1, t2);
            if (Math.hypot(f.x, f.y) < 1e-10) {
              ok = true;
              break;
            }
            const h = 1e-6;
            const fa = resid(s1, s2, t1 + h, t2);
            const fb = resid(s1, s2, t1 - h, t2);
            const fc = resid(s1, s2, t1, t2 + h);
            const fd = resid(s1, s2, t1, t2 - h);
            const j11 = (fa.x - fb.x) / (2 * h);
            const j21 = (fa.y - fb.y) / (2 * h);
            const j12 = (fc.x - fd.x) / (2 * h);
            const j22 = (fc.y - fd.y) / (2 * h);
            const det = j11 * j22 - j12 * j21;
            if (Math.abs(det) < 1e-14) break;
            const d1 = (-f.x * j22 + f.y * j12) / det;
            const d2 = (-j11 * f.y + j21 * f.x) / det;
            // Damp wild steps so a bad seed doesn't leap across the drawing.
            const k = Math.min(1, 1 / Math.max(Math.abs(d1), Math.abs(d2), 1e-12));
            const next1 = clampT(a.curve, t1 + d1 * k);
            const next2 = clampT(b.curve, t2 + d2 * k);
            // A step depends on (t1, t2) alone, so standing still or going back
            // to the state before (typical at a clamped end) never converges.
            if ((next1 === t1 && next2 === t2) || (next1 === before1 && next2 === before2)) break;
            before1 = t1;
            before2 = t2;
            t1 = next1;
            t2 = next2;
          }
          if (!ok) continue;
          const bounded = (o: Operand, t: number): boolean => o.curve.kind === "segment" || (t >= -1e-9 && t <= 1 + 1e-9);
          if (!bounded(a, t1) || !bounded(b, t2)) continue;
          const f1 = pointAt(a.curve, t1);
          const f2 = pointAt(b.curve, t2);
          const n1 = normalAt(a.curve, t1);
          const center = { x: f1.x + s1 * radius * n1.x, y: f1.y + s1 * radius * n1.y };
          if (found.some((c) => dist(c.center, center) < 1e-6 && dist(c.f1, f1) < 1e-6)) continue;
          found.push({ t1, t2, f1, f2, center });
          if (found.length - before >= most) break search;
        }
      }
    }
  }
  if (found.length === 0) return null;
  const score = (c: Cand): number => dist(c.f1, near1) + dist(c.f2, near2);
  found.sort((x, y) => score(x) - score(y));
  const best = found[0];

  const first = trimTo(a, best.t1);
  const second = trimTo(b, best.t2);
  if (!first || !second) return null;
  const a1 = Math.atan2(best.f1.y - best.center.y, best.f1.x - best.center.x);
  const a2 = Math.atan2(best.f2.y - best.center.y, best.f2.x - best.center.x);
  const ccwSweep = ((((a2 - a1) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
  const arc: ArcEntity = { id: "", type: "arc", ...props(e1), center: best.center, radius, startAngle: a1, endAngle: a2, ccw: ccwSweep <= Math.PI };
  return { first, second, arc };
}

function props(e: Entity): { layer?: string; color?: string; linetype?: string; lineweight?: number; linetypeScale?: number; transparency?: number; construction?: boolean } {
  const out: { layer?: string; color?: string; linetype?: string; lineweight?: number; linetypeScale?: number; transparency?: number; construction?: boolean } = {};
  if (e.layer !== undefined) out.layer = e.layer;
  if (e.color !== undefined) out.color = e.color;
  if (e.linetype !== undefined) out.linetype = e.linetype;
  if (e.lineweight !== undefined) out.lineweight = e.lineweight;
  if (e.linetypeScale !== undefined) out.linetypeScale = e.linetypeScale;
  if (e.transparency !== undefined) out.transparency = e.transparency;
  if (e.construction !== undefined) out.construction = e.construction;
  return out;
}

/** The operand cut at parameter `tf`, keeping the side the click was on. A closed curve is returned unchanged. */
function trimTo(o: Operand, tf: number): Entity | null {
  if (o.closed) return o.entity;
  return keepSide(o, tf, o.tc >= tf); // click is before the foot → keep the start side
}

/** The operand cut at `tf`, the end side kept when `keepEnd`, else the start side. */
function keepSide(o: Operand, tf: number, keepEnd: boolean): Entity | null {
  if (o.closed) return o.entity;
  const piece = keepEnd ? subCurve(o.curve, tf, 1) : subCurve(o.curve, 0, tf);
  const made = entityFromPath({ curves: [piece], closed: false }, o.entity, o.entity.id);
  if (!made) return null;
  const merged = { ...o.entity, ...made, id: o.entity.id } as Entity;
  if (merged.type === "spline") delete (merged as { fitPoints?: unknown }).fitPoints;
  return merged;
}

/** Radius 0: trim/extend both to the intersection nearest the picks. */
function cornerJoin(a: Operand, b: Operand): CurveFillet | null {
  const hits = intersectCurves(a.curve, b.curve, a.curve.kind === "segment", b.curve.kind === "segment");
  if (hits.length === 0) return null;
  const pa = pointAt(a.curve, a.tc);
  const pb = pointAt(b.curve, b.tc);
  hits.sort((x, y) => dist(x.point, pa) + dist(x.point, pb) - (dist(y.point, pa) + dist(y.point, pb)));
  const h = hits[0];
  const first = trimTo(a, h.t1);
  const second = trimTo(b, h.t2);
  return first && second ? { first, second, arc: null } : null;
}

/* --------------------------------- chamfer -------------------------------- */

export interface CurveChamfer {
  first: Entity;
  second: Entity;
  /** The chamfer line between the two cut points, id left blank for the caller; null when both distances are 0 (a corner join). */
  line: LineEntity | null;
}

/**
 * Chamfer between two lines, arcs, circles, ellipses or splines (T-17). Distances are
 * measured *along each curve* from where the two meet (the intersection
 * nearest the picks, a line extended to reach it as for a corner join),
 * toward the side that was clicked; the curves are cut there and a straight
 * line joins the cut points. A circle or other closed curve is never trimmed
 * (only the chamfer line is added), as for fillet. Null when the curves never
 * meet, are not single curves, or a distance runs past the end of the piece
 * to keep.
 * Both distances 0 is the corner join.
 */
export function chamferCurves(e1: Entity, e2: Entity, d1: number, d2: number, near1: Point, near2: Point): CurveChamfer | null {
  if (!(d1 >= 0) || !(d2 >= 0) || !Number.isFinite(d1) || !Number.isFinite(d2)) return null;
  const a = operand(e1, near1);
  const b = operand(e2, near2);
  if (!a || !b || e1.id === e2.id) return null;
  if (d1 === 0 && d2 === 0) {
    const j = cornerJoin(a, b);
    return j ? { first: j.first, second: j.second, line: null } : null;
  }
  const hits = intersectCurves(a.curve, b.curve, a.curve.kind === "segment", b.curve.kind === "segment");
  if (hits.length === 0) return null;
  const pa = pointAt(a.curve, a.tc);
  const pb = pointAt(b.curve, b.tc);
  hits.sort((x, y) => dist(x.point, pa) + dist(x.point, pb) - (dist(y.point, pa) + dist(y.point, pb)));
  const h = hits[0];

  const foot = (o: Operand, tHit: number, d: number, near: Point): { tf: number; keepEnd: boolean } | null => {
    const free = o.curve.kind === "ellipse" || o.curve.kind === "nurbs";
    // The sampled click parameter can fall on the wrong side of a corner it is close to; these two have an exact one.
    let delta = (free ? closestParam(o.curve, near).t : o.tc) - tHit;
    if (o.closed) delta = delta - Math.round(delta); // shortest way round
    const s = delta >= 0 ? 1 : -1;
    // The corner of two lines may lie beyond the line's ends, so a line is measured on its infinite carrier.
    if (o.curve.kind === "segment") {
      const len = dist(o.curve.a, o.curve.b);
      if (!(len > 1e-12)) return null;
      const tf = tHit + (s * d) / len;
      return (s > 0 ? tf > 1 + 1e-9 : tf < -1e-9) ? null : { tf, keepEnd: s > 0 };
    }
    const tf = paramAtDistance(o.curve, tHit, d, s, o.closed);
    // The piece kept must still be there: past the far end means the distance is too large.
    if (tf === null || (free && !o.closed && (s > 0 ? tf >= 1 - 1e-9 : tf <= 1e-9))) return null;
    return { tf, keepEnd: s > 0 };
  };
  const f1 = foot(a, h.t1, d1, near1);
  const f2 = foot(b, h.t2, d2, near2);
  if (!f1 || !f2) return null;
  const first = keepSide(a, f1.tf, f1.keepEnd);
  const second = keepSide(b, f2.tf, f2.keepEnd);
  if (!first || !second) return null;
  const p1 = pointAt(a.curve, f1.tf);
  const p2 = pointAt(b.curve, f2.tf);
  if (dist(p1, p2) < 1e-9) return null;
  const line: LineEntity = { id: "", type: "line", ...props(e1), a: p1, b: p2 };
  return { first, second, line };
}
