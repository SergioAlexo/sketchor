import type { ProjectableEdge, V3 } from "./outline";
import type { ProjectMesh } from "./view";

/**
 * The outline of smooth faces (DR-04): where a curved face turns away from the
 * viewer there is no B-rep edge, but a drawing needs a line.
 *
 * A face whose vertices fit a cylinder, cone or sphere gives the true contour -
 * straight generators at the real radius, or the real circle - not the outline
 * of its facets, which is inside it by the tessellation error. The fits use
 * positions and facet planes, never vertex normals: the STEP reader averages
 * those from the facets, so at a rim or a seam they lean by half a facet.
 * Any other face gets the curve where its interpolated normal is square to the
 * view, with points lifted off the facets by the normals (a PN-triangle edge).
 */

export interface Contour extends ProjectableEdge {
  /** The face this is the outline of. */
  face: number;
  /** How far apart in depth the facets and the true surface may be along the contour. */
  slack: number;
  /** How far the facets' outline may fall short of this one, in the view plane. */
  sagitta: number;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const wrap = (x: number) => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

/** Contours of every curved face seen along `n` (unit, toward the viewer). `eps` is the positional noise. */
export function silhouettes(mesh: ProjectMesh, n: V3, eps: number): Contour[] {
  const { positions: P, indices: I, faceOfTriangle: F, facePlanar } = mesh;
  if (!F || !facePlanar) return [];
  const triCount = Math.floor(I.length / 3);
  const N = mesh.normals;
  const byFace = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    if (facePlanar[F[t]] === 1) continue;
    const list = byFace.get(F[t]);
    if (list) list.push(t);
    else byFace.set(F[t], [t]);
  }
  const out: Contour[] = [];
  for (const [face, tris] of byFace) {
    const facets: V3[] = [];
    let front = false, back = false, bad = false;
    for (const t of tris) {
      const m = facetNormal(P, I, t);
      const g = dot(m, n), l = len(m);
      if (!Number.isFinite(g)) bad = true;
      if (!(l > 0)) continue;
      facets.push([m[0] / l, m[1] / l, m[2] / l]);
      if (g > -1e-6 * l) front = true;
      if (g < 1e-6 * l) back = true;
    }
    if (bad || facets.length === 0) continue;
    // All facets one way and no rim near the turn: no contour. Half a facet's tilt decides "near".
    if (front !== back) {
      const least = Math.min(...facets.map((m) => Math.abs(dot(m, n))));
      if (least > 0.5) continue;
    }
    const s = new Patch(tris, P, I, N);
    const rev = fitRevolved(s, facets, eps);
    if (rev) out.push(...generators(rev, s, n, face, eps));
    else if (front && back) out.push(...zeroSet(s, n, face, fitSphere(s, eps)));
  }
  return out;
}

function facetNormal(P: ArrayLike<number>, I: ArrayLike<number>, t: number): V3 {
  const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
  return cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
}

/** One face's triangles with vertices at the same point made one, so a closed face has no slit along its seam. */
class Patch {
  readonly ps: V3[] = [];
  /** Vertex numbers into `ps`, three per triangle. */
  readonly tri: [number, number, number][] = [];
  private readonly given: V3[] = [];

  constructor(tris: number[], P: ArrayLike<number>, I: ArrayLike<number>, N?: ArrayLike<number>) {
    const at = new Map<string, number>();
    const id = (i: number): number => {
      const k = `${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`;
      let v = at.get(k);
      if (v === undefined) {
        at.set(k, (v = this.ps.length));
        this.ps.push([P[i * 3], P[i * 3 + 1], P[i * 3 + 2]]);
        if (N) this.given.push([N[i * 3], N[i * 3 + 1], N[i * 3 + 2]]);
      }
      return v;
    };
    for (const t of tris) this.tri.push([id(I[t * 3]), id(I[t * 3 + 1]), id(I[t * 3 + 2])]);
  }

  /**
   * The mesh's own normals when they say more than its facets do, else the
   * facets averaged by corner angle - which, unlike by area, does not depend
   * on which way each quad was split.
   */
  normals(): V3[] {
    const zero = () => this.ps.map((): V3 => [0, 0, 0]);
    const byArea = zero(), byAngle = zero();
    for (const vs of this.tri) {
      const [a, b, c] = vs.map((v) => this.ps[v]);
      const m = cross(add(b, a, -1), add(c, a, -1)), l = len(m);
      if (!(l > 0)) continue;
      vs.forEach((v, k) => {
        const p = this.ps[v], x = add(this.ps[vs[(k + 1) % 3]], p, -1), y = add(this.ps[vs[(k + 2) % 3]], p, -1);
        const angle = Math.atan2(len(cross(x, y)), dot(x, y));
        byArea[v] = add(byArea[v], m);
        byAngle[v] = add(byAngle[v], m, angle / l);
      });
    }
    const unit = (v: V3): V3 => {
      const l = len(v) || 1;
      return [v[0] / l, v[1] / l, v[2] / l];
    };
    // A corner of a single triangle tells: an averaged normal there is just that triangle's.
    const uses = this.ps.map(() => 0);
    for (const vs of this.tri) for (const v of vs) uses[v]++;
    const real = this.given.length > 0 && this.given.some((v, i) => (uses[i] === 1 || uses[i] > 3) && len(add(v, unit(byArea[i]), -1)) > 1e-3 && len(add(v, unit(byArea[i]), -1)) < 0.5);
    return real ? this.given : byAngle.map(unit);
  }
}

/* ------------------------------ surface fits ------------------------------ */

/**
 * A cylinder or cone: at height h along `axis` its surface is r0 + m*h from
 * the line through `c`, measured along the outward normal's direction across
 * the axis - so the radius is negative for a hole.
 */
interface Revolved {
  axis: V3;
  c: V3;
  r0: number;
  m: number;
  /** The surface normal's component along the axis, and across it. */
  k: number;
  s: number;
}

function fitRevolved(f: Patch, facets: V3[], eps: number): Revolved | null {
  // Every facet of a cylinder or cone leans the same way against the axis. A short arc's facets hardly
  // differ, and then only "square to all of them" (a cylinder) still finds the axis.
  return fitAround(f, facets, leastAxis(facets, true), eps) ?? fitAround(f, facets, leastAxis(facets, false), eps);
}

function fitAround(f: Patch, facets: V3[], axis: V3 | null, eps: number): Revolved | null {
  if (!axis) return null;
  const k0 = facets.reduce((s, m) => s + dot(m, axis), 0) / facets.length;
  if (Math.abs(k0) > 0.999 || facets.some((m) => Math.abs(dot(m, axis) - k0) > 0.02)) return null;
  const x = cross(axis, Math.abs(axis[0]) < 0.7 ? [1, 0, 0] : [0, 1, 0]);
  const e1 = add([0, 0, 0], x, 1 / len(x)), e2 = cross(axis, e1);
  const base = f.ps[0];
  const q = f.ps.map((p) => {
    const d = add(p, base, -1);
    return [dot(d, e1), dot(d, e2), dot(d, axis)];
  });
  // Start from the plain circle through the points, with the facets' slope; Gauss-Newton does the rest.
  const slope0 = Math.abs(k0) < 1e-4 ? 0 : k0 / Math.sqrt(1 - k0 * k0);
  let best: { cx: number; cy: number; r: number; m: number } | null = null;
  for (const m0 of slope0 ? [slope0, -slope0] : [0]) {
    // |q - c| = r + m*h, squared and rearranged: linear in cx, cy, r and r^2 - |c|^2.
    const start = solve(q.map(([a, b, h]) => (m0 ? [2 * a, 2 * b, 2 * m0 * h, 1] : [2 * a, 2 * b, 1])), q.map(([a, b, h]) => a * a + b * b - m0 * m0 * h * h));
    if (!start) continue;
    let cx = start[0], cy = start[1], m = m0;
    let r = m0 ? start[2] : Math.sqrt(Math.max(0, start[2] + cx * cx + cy * cy));
    for (let i = 0; i < 8; i++) {
      const J: number[][] = [], y: number[] = [];
      for (const [a, b, h] of q) {
        // On the axis (a cone's tip) every direction is as good as another; the row still fixes r + m*h.
        const l = Math.hypot(a - cx, b - cy);
        const u = l < 1e-9 ? [1, 0] : [(a - cx) / l, (b - cy) / l];
        J.push(m0 ? [...u, 1, h] : [...u, 1]);
        y.push(l - r - m * h);
      }
      const step = solve(J, y);
      if (!step) break;
      cx += step[0];
      cy += step[1];
      r += step[2];
      m += step[3] ?? 0;
    }
    if (![cx, cy, r, m].every(Number.isFinite)) continue;
    const rMax = Math.max(...q.map(([, , h]) => Math.abs(r + m * h)));
    const tol = rMax * 3e-4 + 4 * eps;
    if (q.every(([a, b, h]) => Math.abs(Math.hypot(a - cx, b - cy) - r - m * h) <= tol)) {
      best = { cx, cy, r, m };
      break;
    }
  }
  if (!best) return null;
  const { cx, cy, r, m } = best;
  const h0 = dot(base, axis);
  const c = add(add(add(base, e1, cx), e2, cy), axis, -h0);
  // Outward or inward: does the first facet that can tell face away from the axis?
  let side = 0;
  for (const [i, j, l] of f.tri) {
    const u = cross(add(f.ps[j], f.ps[i], -1), add(f.ps[l], f.ps[i], -1));
    const mid = [0, 1].map((d) => (q[i][d] + q[j][d] + q[l][d]) / 3 - (d ? cy : cx));
    side += dot(u, e1) * mid[0] + dot(u, e2) * mid[1];
  }
  const sign = side < 0 ? -1 : 1;
  const w = Math.hypot(1, m);
  return { axis, c, r0: sign * (r - m * h0), m: sign * m, k: (-sign * m) / w, s: 1 / w };
}

function fitSphere(f: Patch, eps: number): { c: V3; r: number } | null {
  const o = f.ps[0];
  const d = f.ps.map((p) => add(p, o, -1));
  const x = solve(d.map((p) => [2 * p[0], 2 * p[1], 2 * p[2], 1]), d.map((p) => dot(p, p)));
  if (!x) return null;
  const c: V3 = [x[0], x[1], x[2]];
  const r = Math.sqrt(x[3] + dot(c, c));
  if (!(r > 0) || d.some((p) => Math.abs(len(add(p, c, -1)) - r) > r * 3e-4 + 4 * eps)) return null;
  // Two rims of a cone lie on a sphere too; its long facets do not.
  if (f.tri.some((vs) => vs.some((v, k) => len(add(f.ps[v], f.ps[vs[(k + 1) % 3]], -1)) > r * 0.8))) return null;
  return { c: add(o, c), r };
}

/** Least squares by normal equations (columns scaled) with pivoting; null when the points do not pin the answer. */
function solve(A: number[][], y: number[]): number[] | null {
  const n = A[0]?.length ?? 0;
  if (n === 0 || A.length < n) return null;
  const scale = Array.from({ length: n }, (_, j) => Math.sqrt(A.reduce((s, row) => s + row[j] * row[j], 0)) || 1);
  const M = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  A.forEach((row, k) => {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) M[i][j] += (row[i] / scale[i]) * (row[j] / scale[j]);
      M[i][n] += (row[i] / scale[i]) * y[k];
    }
  });
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    if (!(Math.abs(M[p][i]) > 1e-11)) return null;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = M[j][i] / M[i][i];
      for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k];
    }
  }
  return M.map((row, i) => row[n] / row[i] / scale[i]);
}

/** The direction the vectors vary least along (smallest eigenvector of their scatter, by Jacobi rotations). */
function leastAxis(vs: V3[], centred: boolean): V3 | null {
  const mean: V3 = [0, 0, 0];
  if (centred) for (const v of vs) for (let k = 0; k < 3; k++) mean[k] += v[k] / vs.length;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const v of vs) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += (v[i] - mean[i]) * (v[j] - mean[j]);
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 12; sweep++) {
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(A[p][q]) < 1e-300) continue;
      const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]);
      const c = Math.cos(th), s = Math.sin(th);
      for (let k = 0; k < 3; k++) [A[k][p], A[k][q]] = [c * A[k][p] - s * A[k][q], s * A[k][p] + c * A[k][q]];
      for (let k = 0; k < 3; k++) [A[p][k], A[q][k]] = [c * A[p][k] - s * A[q][k], s * A[p][k] + c * A[q][k]];
      for (let k = 0; k < 3; k++) [V[k][p], V[k][q]] = [c * V[k][p] - s * V[k][q], s * V[k][p] + c * V[k][q]];
    }
  }
  let best = 0;
  for (let i = 1; i < 3; i++) if (A[i][i] < A[best][best]) best = i;
  const out: V3 = [V[0][best], V[1][best], V[2][best]];
  const l = len(out);
  return l > 0 && Number.isFinite(l) ? [out[0] / l, out[1] / l, out[2] / l] : null;
}

/* -------------------------------- contours -------------------------------- */

/** The straight contour lines of a cylinder or cone, as long as the face reaches at that angle. */
function generators(
  f: Revolved, patch: Patch, n: V3, face: number, eps: number,
): Contour[] {
  const across = add(n, f.axis, -dot(n, f.axis));
  const l = len(across);
  if (l < 1e-6) return []; // looking down the axis: the rims are the outline
  const e1: V3 = [across[0] / l, across[1] / l, across[2] / l];
  const e2 = cross(f.axis, e1);
  // n(theta).view = 0, theta measured from the view direction.
  const cos = (-f.k * dot(f.axis, n)) / (f.s * l);
  if (Math.abs(cos) >= 1) return [];
  // Where each vertex sits round the axis, as the direction of its normal; the tip of a cone has none.
  const angle = new Map<number, number>();
  const height = patch.ps.map((p) => dot(p, f.axis));
  patch.ps.forEach((p, v) => {
    const r = f.r0 + f.m * height[v], d = add(p, f.c, -1);
    if (Math.abs(r) > 8 * eps) angle.set(v, Math.atan2(dot(d, e2) * Math.sign(r), dot(d, e1) * Math.sign(r)));
  });
  const out: Contour[] = [];
  let widest = 0;
  const a0 = Math.acos(cos);
  for (const th of [a0, -a0]) {
    const spans: [number, number][] = [];
    for (const vs of patch.tri) {
      const known = vs.filter((v) => angle.has(v));
      if (known.length < 2) continue;
      const first = wrap(angle.get(known[0])! - th);
      const rel = vs.map((v) => (angle.has(v) ? first + wrap(angle.get(v)! - angle.get(known[0])!) : NaN));
      const seen = rel.filter(Number.isFinite);
      const apex = seen.reduce((s, x) => s + x, 0) / seen.length;
      const lo = Math.min(...seen), hi = Math.max(...seen);
      widest = Math.max(widest, hi - lo);
      if (lo > 1e-5 || hi < -1e-5) continue;
      let h0 = Infinity, h1 = -Infinity;
      const touch = (h: number) => ((h0 = Math.min(h0, h)), (h1 = Math.max(h1, h)));
      for (let k = 0; k < 3; k++) {
        const j = (k + 1) % 3;
        const da = Number.isFinite(rel[k]) ? rel[k] : apex, db = Number.isFinite(rel[j]) ? rel[j] : apex;
        const ha = height[vs[k]], hb = height[vs[j]];
        if (Math.abs(da) <= 1e-5) touch(ha);
        if (Math.abs(db) <= 1e-5) touch(hb);
        if (da * db < 0) touch(ha + ((hb - ha) * da) / (da - db));
        // The tip belongs to every generator.
        if (!angle.has(vs[k])) touch(ha);
      }
      if (h1 > h0) spans.push([h0, h1]);
    }
    spans.sort((p, q) => p[0] - q[0]);
    const dir: V3 = add([e1[0] * Math.cos(th), e1[1] * Math.cos(th), e1[2] * Math.cos(th)], e2, Math.sin(th));
    const at = (h: number) => add(add(f.c, f.axis, h), dir, f.r0 + f.m * h);
    let cur: [number, number] | null = null;
    const flush = () => {
      if (!cur) return;
      const r = Math.max(Math.abs(f.r0 + f.m * cur[0]), Math.abs(f.r0 + f.m * cur[1]));
      out.push({ kind: "line", points: [...at(cur[0]), ...at(cur[1])], face, slack: r * 2, sagitta: r });
    };
    for (const s of spans) {
      if (cur && s[0] <= cur[1] + 8 * eps) cur[1] = Math.max(cur[1], s[1]);
      else {
        flush();
        cur = [s[0], s[1]];
      }
    }
    flush();
  }
  // Facets span at most `widest`, so they miss the surface by the matching sagitta.
  const w = Math.min(widest, Math.PI);
  for (const c of out) {
    c.slack *= Math.sin(w / 2);
    c.sagitta *= 1 - Math.cos(w / 2);
  }
  return out;
}

/** Where the interpolated normal is square to the view, chained into curves; exact circles for a sphere. */
function zeroSet(
  patch: Patch, n: V3, face: number, sphere: { c: V3; r: number } | null,
): Contour[] {
  const ps = patch.ps;
  const ns = sphere ? ps.map((p) => add([0, 0, 0], add(p, sphere.c, -1), 1 / sphere.r)) : patch.normals();
  // A rim that is itself square to the view (a fillet's tangent edge) is a B-rep edge already: give such a
  // vertex the sign of the face beside it, so it adds no second line.
  const g = new Map<number, number>();
  const uses = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const lean = new Map<number, number>();
  for (const vs of patch.tri) {
    for (const v of vs) if (!g.has(v)) g.set(v, dot(ns[v], n));
    const sum = vs.reduce((s, v) => s + g.get(v)!, 0);
    for (let k = 0; k < 3; k++) {
      lean.set(vs[k], (lean.get(vs[k]) ?? 0) + sum);
      const e = key(vs[k], vs[(k + 1) % 3]);
      uses.set(e, (uses.get(e) ?? 0) + 1);
    }
  }
  const rim = new Set<number>();
  for (const [e, c] of uses) if (c === 1) for (const v of e.split(",")) rim.add(Number(v));
  for (const [v, x] of g) if (Math.abs(x) < 1e-5) g.set(v, rim.has(v) && lean.get(v)! < 0 ? -1e-9 : 1e-9);

  const points = new Map<string, V3>();
  const cross0 = (a: number, b: number): string => {
    const e = key(a, b);
    if (!points.has(e)) {
      if (a > b) [a, b] = [b, a];
      const ga = g.get(a)!, f = ga / (ga - g.get(b)!);
      const p = ps[a], q = ps[b], na = ns[a], nb = ns[b];
      const d = add(q, p, -1);
      const wa = dot(d, na), wb = -dot(d, nb);
      const u = 1 - f;
      const out: V3 = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const c1 = (2 * p[k] + q[k] - wa * na[k]) / 3, c2 = (2 * q[k] + p[k] - wb * nb[k]) / 3;
        out[k] = u * u * u * p[k] + 3 * u * u * f * c1 + 3 * u * f * f * c2 + f * f * f * q[k];
      }
      points.set(e, out);
    }
    return e;
  };
  const links = new Map<string, string[]>();
  let slack = 0;
  for (const vs of patch.tri) {
    const cut: string[] = [];
    for (let k = 0; k < 3; k++) if (g.get(vs[k])! > 0 !== g.get(vs[(k + 1) % 3])! > 0) cut.push(cross0(vs[k], vs[(k + 1) % 3]));
    if (cut.length !== 2) continue;
    for (let k = 0; k < 3; k++) slack = Math.max(slack, len(add(ps[vs[k]], ps[vs[(k + 1) % 3]], -1)));
    links.set(cut[0], [...(links.get(cut[0]) ?? []), cut[1]]);
    links.set(cut[1], [...(links.get(cut[1]) ?? []), cut[0]]);
  }
  const out: Contour[] = [];
  const done = new Set<string>();
  const walk = (from: string) => {
    const chain = [from];
    done.add(from);
    for (let at: string | undefined = from; at; ) {
      const next: string | undefined = links.get(at)!.find((x) => !done.has(x));
      if (!next) break;
      done.add(next);
      chain.push(next);
      at = next;
    }
    if (chain.length > 2 && links.get(chain[chain.length - 1])!.includes(from)) chain.push(from);
    const pts = chain.map((e) => points.get(e)!);
    if (pts.length < 2) return;
    if (sphere) {
      const flat = pts.map((p) => {
        const d = add(p, sphere.c, -1);
        const q = add(d, n, -dot(d, n));
        return add(sphere.c, q, sphere.r / (len(q) || 1));
      });
      const closed = chain[0] === chain[chain.length - 1];
      const sag = sphere.r * (1 - Math.cos(Math.min(Math.PI, slack / sphere.r) / 2));
      out.push({ kind: closed ? "circle" : "arc", points: flat.flat(), center: sphere.c, radius: sphere.r, normal: n, face, slack, sagitta: sag });
    } else out.push({ kind: "curve", points: pts.flat(), face, slack, sagitta: 0 });
  };
  for (const [e, l] of links) if (l.length === 1 && !done.has(e)) walk(e);
  for (const e of links.keys()) if (!done.has(e)) walk(e);
  return out;
}
