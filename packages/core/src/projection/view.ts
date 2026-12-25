import type { Entity } from "../entities";
import { newEntityId, translated } from "../entities";
import { boundsOf } from "../dxf";
import type { Point } from "../geometry";
import { Linework } from "./linework";
import { mergeSpans, Occluder, type HiddenSpan } from "./occlude";
import { planeBasis, type PlaneBasis, type ProjectableEdge, type V3 } from "./outline";
import { silhouettes, type Contour } from "./silhouette";

/**
 * 3D to 2D, step two (plan F-07, DR-04): a view of a model on a plane, split
 * into the lines you can see and the ones behind something. Pure: the web
 * layer hands in the tessellation and the B-rep edge chains from
 * `topology.ts` as plain arrays.
 *
 * Every edge chain, plus the contours of curved faces (`silhouette.ts`), is
 * clipped against the triangles in front of it (`occlude.ts`). The pieces are
 * then drawn on the edge's true curve, not its chords: a straight edge is one
 * LINE, a circle seen face-on a CIRCLE/ARC, tilted an ELLIPSE (arc), edge-on a
 * line. Each end where an edge goes behind something is moved to the exact
 * crossing with the true curve that hides it (a hole's rim, a cylinder's
 * contour), where the mesh only has that curve's chords; behind free-form
 * faces the ends are as good as the tessellation.
 *
 * Failure modes this guards: a hidden hole drawn solid through a plate, a
 * visible edge dropped, a mirrored view, a cylinder with no outline, a dashed
 * line under every solid one, and NaN from an empty model.
 */

export interface ProjectMesh {
  /** xyz triplets. */
  positions: ArrayLike<number>;
  /** Triangle vertex indices. */
  indices: ArrayLike<number>;
  /** Per-vertex normals, parallel to positions; without them they are averaged from the triangles. */
  normals?: ArrayLike<number>;
  /** Per triangle: its face id (needed for silhouettes). */
  faceOfTriangle?: ArrayLike<number>;
  /** Per face id: 1 when planar (planar faces get no silhouette lines). */
  facePlanar?: ArrayLike<number>;
}

export interface ViewOptions {
  /** In-plane direction that should point up on screen (default world Z, or Y when looking along Z). */
  up?: V3;
  /** Layer of the visible lines. */
  layer?: string;
  /** Layer of the hidden lines. */
  hiddenLayer?: string;
  /** Add contour lines of curved faces (default true). */
  silhouettes?: boolean;
  /** Free points of the model (xyz triplets), drawn as POINT entities. */
  points?: ArrayLike<number>;
  /** Leave the entities at their model coordinates instead of moving the view's lower left corner to 0,0. */
  keepOrigin?: boolean;
}

export interface ProjectedView {
  /** What the viewer sees. */
  entities: Entity[];
  /** What is behind something, less whatever a visible line covers. */
  hidden: Entity[];
  basis: PlaneBasis;
}

/** The edge's true curve on the view plane, as a function of its own parameter. */
interface Conic {
  /** Centre and the two conjugate radii as (u, v, d): point = c + a*cos t + b*sin t, |a| >= |b| in the plane. */
  c: V3;
  a: V3;
  b: V3;
  /** 1 = face-on circle, 0 = edge-on, between = ellipse. */
  ratio: number;
}

interface Chain {
  /** (u, v, d) triplets. */
  p: Float64Array;
  n: number;
  /** "flat" = a curve seen edge-on: straight on paper, possibly doubling back. */
  kind: "line" | "conic" | "curve" | "flat";
  conic?: Conic;
  /** A full circle: its ends are one point. */
  closed?: boolean;
  /** Per vertex, the parameter on the true curve (angle, or fraction of a line). */
  t: Float64Array;
  /** Per vertex, length along the chain on paper. */
  along: Float64Array;
  /** How far the chords stray from the true curve. */
  sagitta: number;
  face: number;
  slack: number;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/**
 * Project a model along `dir` (the direction from the model toward the
 * viewer). Returns null for a zero direction; an empty model gives no entities.
 */
export function projectView(mesh: ProjectMesh, edges: ProjectableEdge[], dir: V3, opts: ViewOptions = {}): ProjectedView | null {
  const up: V3 = opts.up ?? (Math.abs(dir[2]) > 0.999 * Math.hypot(...dir) ? [0, 1, 0] : [0, 0, 1]);
  // planeBasis takes the in-plane +X hint, and u = up x n puts `up` on screen's +Y.
  const nn = planeBasis(dir, [0, 0, 0]);
  if (!nn) return null;
  const basis = planeBasis(dir, [0, 0, 0], cross(up, nn.n));
  if (!basis) return null;
  const { u, v, n } = basis;
  const none: ProjectedView = { entities: [], hidden: [], basis };

  // ---- everything into view space, and how big and how exact it is --------
  const M = mesh.positions, I = mesh.indices;
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  let largest = 0;
  const project = (src: ArrayLike<number>, i: number, dst: Float64Array, o: number) => {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    dst[o] = x * u[0] + y * u[1] + z * u[2];
    dst[o + 1] = x * v[0] + y * v[1] + z * v[2];
    dst[o + 2] = x * n[0] + y * n[1] + z * n[2];
  };
  const grow = (dst: Float64Array, o: number) => {
    if (!Number.isFinite(dst[o] + dst[o + 1] + dst[o + 2])) return;
    for (let k = 0; k < 3; k++) {
      if (dst[o + k] < lo[k]) lo[k] = dst[o + k];
      if (dst[o + k] > hi[k]) hi[k] = dst[o + k];
      largest = Math.max(largest, Math.abs(dst[o + k]));
    }
  };
  const P = new Float64Array(Math.floor(M.length / 3) * 3);
  for (let i = 0; i < P.length; i += 3) project(M, i, P, i);
  for (let i = 0; i < I.length; i++) grow(P, I[i] * 3);
  const raw: { e: ProjectableEdge | Contour; p: Float64Array }[] = [];
  const take = (e: ProjectableEdge | Contour) => {
    const m = Math.floor(e.points.length / 3);
    const p = new Float64Array(m * 3);
    let k = 0;
    for (let i = 0; i < m; i++) {
      project(e.points, i * 3, p, k);
      if (!Number.isFinite(p[k] + p[k + 1] + p[k + 2])) continue;
      grow(p, k);
      k += 3;
    }
    if (k >= 6) raw.push({ e, p: k === p.length ? p : p.slice(0, k) });
  };
  for (const e of edges) take(e);
  const dots = new Float64Array(Math.floor((opts.points?.length ?? 0) / 3) * 3);
  for (let i = 0; i < dots.length; i += 3) {
    project(opts.points!, i, dots, i);
    grow(dots, i);
  }
  if (!Number.isFinite(lo[0])) return none;
  // Coordinates come from 32-bit floats, and the topology welds points a millionth of a part apart.
  const eps = largest * 2.4e-7 + Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * 1e-6 + 1e-12;
  if (opts.silhouettes !== false) for (const c of silhouettes(mesh, n, eps)) take(c);

  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  const occluder = new Occluder(P, I, lo[0], lo[1], hi[0], hi[1], eps);
  const chains = raw.map(({ e, p }) => chainOf(e, p, basis, eps)).filter((c): c is Chain => c !== null);
  const refine = refiner(chains, occluder, mesh, eps);

  // ---- split every chain into seen and unseen -----------------------------
  const tol = 4 * eps;
  const fleck = Math.max(extent * 1e-4, tol);
  const work = new Linework(tol, Math.min(fleck, tol * 8), extent);
  for (const c of chains) {
    let spans: HiddenSpan[] = [];
    const p = c.p;
    for (let i = 0; i + 1 < c.n; i++) {
      const o = i * 3;
      for (const s of occluder.hidden(p[o], p[o + 1], p[o + 2], p[o + 3], p[o + 4], p[o + 5], mesh.faceOfTriangle, c.face, c.slack)) {
        spans.push({ ...s, a: s.a + i, b: s.b + i });
      }
    }
    spans = settle(mergeSpans(spans, 1e-9), c, Math.min(fleck, c.along[c.n - 1] * 0.02));
    const end = c.n - 1;
    let shift = 0;
    const first = spans[0], last = spans[spans.length - 1];
    if (c.closed && first && first.a <= 0 !== last.b >= end) {
      // Hidden on one side of the point where the ring happens to start: that point is an end like any other.
      shift = first.a <= 0 ? refine(c, 0, first.aTri, -1) - c.t[0] : refine(c, end, last.bTri, -1) - c.t[end];
    }
    const startT = c.t[0] + shift, endT = c.t[end] + shift;
    let at = 0, atT = startT;
    for (const s of spans) {
      const ta = s.a <= 0 ? startT : refine(c, s.a, s.aTri, s.aSide);
      const tb = s.b >= end ? endT : refine(c, s.b, s.bTri, s.bSide);
      if (s.a > at) emit(work, c, at, s.a, atT, ta, false);
      emit(work, c, s.a, s.b, ta, tb, true);
      at = s.b;
      atT = tb;
    }
    if (at < end) emit(work, c, at, end, atT, endT, false);
  }

  const { visible, hidden } = work.result(opts.layer, opts.hiddenLayer);
  for (let i = 0; i < dots.length; i += 3) {
    const [x, y, d] = [dots[i], dots[i + 1], dots[i + 2]];
    if (!Number.isFinite(x + y + d)) continue;
    const behind = occluder.hidden(x, y, d, x, y, d).length > 0;
    const layer = behind ? opts.hiddenLayer : opts.layer;
    (behind ? hidden : visible).push({ id: newEntityId(), type: "point", ...(layer ? { layer } : {}), p: { x, y } });
  }
  const b = opts.keepOrigin ? null : boundsOf([...visible, ...hidden]);
  const home = (e: Entity) => (b ? translated(e, -b.minX, -b.minY) : e);
  return { entities: visible.map(home), hidden: hidden.map(home), basis };
}

/** Reads what an edge really is on this view plane; null when it is a point there. */
function chainOf(e: ProjectableEdge | Contour, p: Float64Array, basis: PlaneBasis, eps: number): Chain | null {
  const n = p.length / 3;
  const along = new Float64Array(n), t = new Float64Array(n);
  for (let i = 1; i < n; i++) along[i] = along[i - 1] + Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 1] - p[i * 3 - 2]);
  if (along[n - 1] <= 4 * eps) return null;
  const contour = "face" in e ? e : null;
  const c: Chain = { p, n, kind: "curve", t, along, sagitta: contour?.sagitta ?? 0, face: contour?.face ?? -1, slack: contour?.slack ?? 0 };

  if ((e.kind === "circle" || e.kind === "arc") && e.center && e.normal && (e.radius ?? 0) > 0) {
    const k = conicOf(e.center, e.radius!, e.normal, basis, eps);
    if (k) {
      const solve = (i: number) => {
        // The circle's own two axes are square to each other, so the angle comes from 3D dot products.
        const d: V3 = [p[i * 3] - k.c[0], p[i * 3 + 1] - k.c[1], p[i * 3 + 2] - k.c[2]];
        return Math.atan2(dot(d, k.b), dot(d, k.a));
      };
      t[0] = solve(0);
      let widest = 0;
      for (let i = 1; i < n; i++) {
        const step = wrap(solve(i) - t[i - 1]);
        t[i] = t[i - 1] + step;
        widest = Math.max(widest, Math.abs(step));
      }
      if (e.kind === "circle") t[n - 1] = t[0] + Math.sign(t[n - 1] - t[0]) * 2 * Math.PI;
      return { ...c, kind: "conic", conic: k, closed: e.kind === "circle", sagitta: contour?.sagitta || e.radius! * (1 - Math.cos(widest / 2)) };
    }
  }
  const straight = e.kind === "line" || n === 2 || isStraight(p, n, eps);
  if (straight) {
    // Fractions along the line through the far ends (a curve seen edge-on may double back on itself).
    let from = 0, to = n - 1;
    if (e.kind !== "line") [from, to] = farEnds(p, n);
    const dx = p[to * 3] - p[from * 3], dy = p[to * 3 + 1] - p[from * 3 + 1], l2 = dx * dx + dy * dy;
    if (l2 <= 16 * eps * eps) return null;
    for (let i = 0; i < n; i++) t[i] = ((p[i * 3] - p[from * 3]) * dx + (p[i * 3 + 1] - p[from * 3 + 1]) * dy) / l2;
    if (e.kind === "line" || n === 2) return { ...c, kind: "line" };
    return { ...c, kind: "flat" };
  }
  for (let i = 0; i < n; i++) t[i] = i;
  return circleFit(c, basis, eps) ?? c;
}

/** Projects a circle: its widest diameter lies in the view plane, the other is foreshortened. */
function conicOf(center: V3, r: number, normal: V3, basis: PlaneBasis, eps: number): Conic | null {
  const l = Math.hypot(...normal);
  if (!(l > 0)) return null;
  let m: V3 = [normal[0] / l, normal[1] / l, normal[2] / l];
  let ratio = Math.abs(dot(m, basis.n));
  // The fitted plane is only as good as the points: call a hair's tilt no tilt.
  const noise = 4 * eps + r * 1e-6;
  if (r * (1 - ratio) <= noise) {
    ratio = 1;
    m = basis.n;
  } else if (r * ratio <= noise) ratio = 0;
  let e1 = ratio === 1 ? basis.u : cross(basis.n, m);
  const e1l = Math.hypot(...e1);
  e1 = [e1[0] / e1l, e1[1] / e1l, e1[2] / e1l];
  let e2 = cross(m, e1);
  const view = (q: V3, k: number): V3 => [dot(q, basis.u) * k, dot(q, basis.v) * k, dot(q, basis.n) * k];
  const a = view(e1, r);
  let b = view(e2, r);
  // Counterclockwise on paper, so the parameter is the ELLIPSE one.
  if (a[0] * b[1] - a[1] * b[0] < 0) {
    e2 = [-e2[0], -e2[1], -e2[2]];
    b = view(e2, r);
  }
  return { c: view(center, 1), a, b, ratio };
}

function farEnds(p: Float64Array, n: number): [number, number] {
  const far = (i: number) => {
    let best = i, d = -1;
    for (let j = 0; j < n; j++) {
      const q = Math.hypot(p[j * 3] - p[i * 3], p[j * 3 + 1] - p[i * 3 + 1]);
      if (q > d) (d = q), (best = j);
    }
    return best;
  };
  const a = far(0);
  return [a, far(a)];
}

function isStraight(p: Float64Array, n: number, eps: number): boolean {
  const [a, b] = farEnds(p, n);
  const dx = p[b * 3] - p[a * 3], dy = p[b * 3 + 1] - p[a * 3 + 1], l = Math.hypot(dx, dy) || 1;
  for (let i = 0; i < n; i++) if (Math.abs((p[i * 3] - p[a * 3]) * dy - (p[i * 3 + 1] - p[a * 3 + 1]) * dx) > l * eps * 4) return false;
  return true;
}

/** A free contour that is really a circle parallel to the paper (a torus from above) becomes one. */
function circleFit(c: Chain, basis: PlaneBasis, eps: number): Chain | null {
  const { p, n } = c;
  if (c.face < 0 || n < 6) return null;
  const q = (i: number) => [p[i * 3], p[i * 3 + 1]];
  const [a, b, d] = [q(0), q(Math.floor(n / 3)), q(Math.floor((2 * n) / 3))];
  const k = 2 * (a[0] * (b[1] - d[1]) + b[0] * (d[1] - a[1]) + d[0] * (a[1] - b[1]));
  if (k === 0) return null;
  const sq = (s: number[]) => s[0] * s[0] + s[1] * s[1];
  const x = (sq(a) * (b[1] - d[1]) + sq(b) * (d[1] - a[1]) + sq(d) * (a[1] - b[1])) / k;
  const y = (sq(a) * (d[0] - b[0]) + sq(b) * (a[0] - d[0]) + sq(d) * (b[0] - a[0])) / k;
  const r = Math.hypot(a[0] - x, a[1] - y);
  const tol = r * 2e-4 + 4 * eps;
  if (!Number.isFinite(r) || c.along[n - 1] < r * 0.5) return null;
  for (let i = 0; i < n; i++) {
    if (Math.abs(Math.hypot(p[i * 3] - x, p[i * 3 + 1] - y) - r) > tol || Math.abs(p[i * 3 + 2] - p[2]) > tol) return null;
  }
  const at: V3 = [0, 1, 2].map((j) => x * basis.u[j] + y * basis.v[j] + p[2] * basis.n[j]) as V3;
  const closed = Math.hypot(p[0] - p[n * 3 - 3], p[1] - p[n * 3 - 2]) <= 4 * eps;
  const back = chainOf({ kind: closed ? "circle" : "arc", points: [], center: at, radius: r, normal: basis.n }, p, basis, eps);
  return back && { ...back, face: c.face, slack: c.slack };
}

/** Drops specks of either kind: depth noise where an edge grazes a surface, not geometry. */
function settle(spans: HiddenSpan[], c: Chain, min: number): HiddenSpan[] {
  const end = c.n - 1;
  const len = (a: number, b: number) => place(c, b) - place(c, a);
  const out: HiddenSpan[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && len(last.b, s.a) < min) (last.b = s.b), (last.bTri = s.bTri), (last.bSide = s.bSide);
    else out.push({ ...s });
  }
  if (out.length && out[0].a > 0 && len(0, out[0].a) < min) out[0].a = 0;
  if (out.length && out[out.length - 1].b < end && len(out[out.length - 1].b, end) < min) out[out.length - 1].b = end;
  return out.filter((s) => len(s.a, s.b) >= min);
}

const lerpAt = (arr: Float64Array, s: number): number => {
  const i = Math.min(arr.length - 2, Math.max(0, Math.floor(s)));
  return arr[i] + (arr[i + 1] - arr[i]) * (s - i);
};
const place = (c: Chain, s: number) => lerpAt(c.along, s);

function emit(work: Linework, c: Chain, s0: number, s1: number, t0: number, t1: number, hidden: boolean): void {
  const p = c.p;
  if (c.kind === "conic") {
    const { c: o, a, b, ratio } = c.conic!;
    const [lo, hi] = t0 <= t1 ? [t0, t1] : [t1, t0];
    if (hi - lo < 1e-9) return;
    if (ratio === 0) {
      // Edge-on: back and forth along the diameter, turning at every multiple of pi.
      for (let k = lo; k < hi - 1e-9; ) {
        const next = Math.min(hi, (Math.floor(k / Math.PI + 1e-9) + 1) * Math.PI);
        const [x, y] = [Math.cos(k), Math.cos(next)];
        work.line(o[0] + a[0] * x, o[1] + a[1] * x, o[0] + a[0] * y, o[1] + a[1] * y, hidden);
        k = next;
      }
      return;
    }
    if (ratio === 1) work.conic(o[0], o[1], Math.hypot(a[0], a[1]), 0, 1, lo + Math.atan2(a[1], a[0]), hi + Math.atan2(a[1], a[0]), hidden);
    else work.conic(o[0], o[1], a[0], a[1], Math.hypot(b[0], b[1]) / Math.hypot(a[0], a[1]), lo, hi, hidden);
    return;
  }
  if (c.kind === "line") {
    const e = (c.n - 1) * 3;
    const at = (t: number) => [p[0] + (p[e] - p[0]) * t, p[1] + (p[e + 1] - p[1]) * t];
    const [x0, y0] = at(t0), [x1, y1] = at(t1);
    work.line(x0, y0, x1, y1, hidden);
    return;
  }
  const pts: Point[] = Array.from({ length: c.n }, (_, i) => ({ x: p[i * 3], y: p[i * 3 + 1] }));
  if (c.kind === "curve") return work.poly(pts, s0, s1, hidden);
  const on = (s: number): Point => {
    const i = Math.min(c.n - 2, Math.floor(s)), f = s - i;
    return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f };
  };
  const cut = [on(s0), ...pts.slice(Math.floor(s0) + 1, Math.ceil(s1)), on(s1)];
  for (let i = 0; i + 1 < cut.length; i++) work.line(cut[i].x, cut[i].y, cut[i + 1].x, cut[i + 1].y, hidden);
}

/* ------------------------------ exact ends ------------------------------ */

type Implicit = (u: number, v: number, d: number) => number;

/**
 * Moves the end of a hidden stretch from "where the chord crosses the
 * triangle" to where the true curve crosses the true boundary: the rim circle
 * whose chord that triangle side is, the contour of the triangle's cylinder,
 * or the side itself when it is straight. The move is refused beyond one mesh
 * step, so a wrong guess can never be worse than the tessellation.
 */
function refiner(chains: Chain[], occluder: Occluder, mesh: ProjectMesh, eps: number): (c: Chain, s: number, tri: number, side: number) => number {
  let rims: Map<string, { c: Chain; i: number }[]> | null = null;
  let contours: Map<number, Chain[]> | null = null;
  const q = eps * 32;
  const key = (x: number, y: number) => `${x},${y}`;
  const build = () => {
    rims = new Map();
    contours = new Map();
    for (const c of chains) {
      if (c.face >= 0 && c.sagitta > 0) contours.set(c.face, [...(contours.get(c.face) ?? []), c]);
      if (c.kind !== "conic" || c.conic!.ratio === 0 || c.face >= 0) continue;
      for (let i = 0; i + 1 < c.n; i++) {
        const k = key(Math.round((c.p[i * 3] + c.p[i * 3 + 3]) / q), Math.round((c.p[i * 3 + 1] + c.p[i * 3 + 4]) / q));
        const list = rims.get(k);
        if (list) list.push({ c, i });
        else rims.set(k, [{ c, i }]);
      }
    }
  };
  const P = occluder.P, I = occluder.I;
  const close = (c: Chain, i: number, o: number) => Math.abs(c.p[i * 3] - P[o]) + Math.abs(c.p[i * 3 + 1] - P[o + 1]) + Math.abs(c.p[i * 3 + 2] - P[o + 2]) < 12 * eps;
  const rimOf = (tri: number, side: number): Chain | null => {
    const a = I[tri * 3 + side] * 3, b = I[tri * 3 + ((side + 1) % 3)] * 3;
    const x = Math.round((P[a] + P[b]) / q), y = Math.round((P[a + 1] + P[b + 1]) / q);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const { c, i } of rims!.get(key(x + dx, y + dy)) ?? []) {
          if ((close(c, i, a) && close(c, i + 1, b)) || (close(c, i, b) && close(c, i + 1, a))) return c;
        }
      }
    }
    return null;
  };
  /** Zero on the curve, about a distance beside it. */
  const curve = (c: Chain): Implicit => {
    if (c.kind === "conic") {
      const { c: o, a, b } = c.conic!;
      const det = a[0] * b[1] - a[1] * b[0], r = Math.hypot(a[0], a[1]);
      return (x, y) => {
        const dx = x - o[0], dy = y - o[1];
        return (Math.hypot(dx * b[1] - dy * b[0], a[0] * dy - a[1] * dx) / det - 1) * r;
      };
    }
    const e = (c.n - 1) * 3, dx = c.p[e] - c.p[0], dy = c.p[e + 1] - c.p[1], l = Math.hypot(dx, dy);
    return (x, y) => ((x - c.p[0]) * dy - (y - c.p[1]) * dx) / l;
  };

  return (c, s, tri, side) => {
    const t0 = lerpAt(c.t, s);
    if (tri < 0 || c.kind === "curve" || c.kind === "flat") return t0;
    if (!rims) build();
    const at = (t: number): V3 => {
      if (c.kind === "conic") {
        const { c: o, a, b } = c.conic!, x = Math.cos(t), y = Math.sin(t);
        return [o[0] + a[0] * x + b[0] * y, o[1] + a[1] * x + b[1] * y, o[2] + a[2] * x + b[2] * y];
      }
      const e = (c.n - 1) * 3;
      return [c.p[0] + (c.p[e] - c.p[0]) * t, c.p[1] + (c.p[e + 1] - c.p[1]) * t, c.p[2] + (c.p[e + 2] - c.p[2]) * t];
    };
    const size = c.kind === "conic" ? Math.hypot(c.conic!.a[0], c.conic!.a[1]) : c.along[c.n - 1];
    const i = Math.min(c.n - 2, Math.floor(s));
    const step = Math.abs(c.t[i + 1] - c.t[i]);
    // A rim turning behind its own cylinder does so where the contour line touches it, and touches is all it
    // does: there is no crossing to solve for.
    if (c.kind === "conic") {
      const { c: o, a, b } = c.conic!;
      let best = 1.5 * step, touch = NaN;
      for (const k of contours!.get(mesh.faceOfTriangle?.[tri] ?? -1) ?? []) {
        if (k.kind !== "line") continue;
        for (const e of [0, (k.n - 1) * 3]) {
          const d: V3 = [k.p[e] - o[0], k.p[e + 1] - o[1], k.p[e + 2] - o[2]];
          const t = t0 + wrap(Math.atan2(dot(d, b), dot(d, a)) - t0);
          const p = at(t);
          if (Math.abs(t - t0) <= best && Math.hypot(p[0] - k.p[e], p[1] - k.p[e + 1], p[2] - k.p[e + 2]) < size * 1e-3) (best = Math.abs(t - t0)), (touch = t);
        }
      }
      if (Number.isFinite(touch)) return touch;
    }
    if (side < 0) return t0;
    let f: Implicit | null = null;
    let reach = c.kind === "conic" ? step : (64 * eps) / size;
    if (side < 3) {
      const here = at(t0);
      const rim = rimOf(tri, side);
      const owner = rim ?? contours!.get(mesh.faceOfTriangle?.[tri] ?? -1)?.find((k) => Math.abs(curve(k)(...here)) <= 1.2 * k.sagitta + c.sagitta + 8 * eps) ?? null;
      if (owner && owner !== c) {
        f = curve(owner);
        reach += (8 * owner.sagitta) / size;
      }
    }
    f ??= occluder.boundary(tri, side);
    if (!f) return t0;
    // Newton from the mesh's answer; every function here is smooth on this scale.
    const h = (eps * 4) / size;
    let t = t0;
    for (let k = 0; k < 12; k++) {
      const y = f(...at(t));
      if (Math.abs(y) < eps * 1e-3) break;
      const slope = (f(...at(t + h)) - f(...at(t - h))) / (2 * h);
      if (!(Math.abs(slope) > size * 1e-4)) return t0;
      t -= y / slope;
      if (!(Math.abs(t - t0) <= reach)) return t0;
    }
    return t;
  };
}
