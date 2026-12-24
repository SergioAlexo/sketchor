import type { ProjectableEdge, V3 } from "./outline";
import type { ProjectMesh } from "./view";

/**
 * The outline of smooth faces (DR-04): where a curved face turns away from the
 * viewer there is no B-rep edge, but a drawing needs a line.
 *
 * A face whose vertices and normals fit a cylinder, cone or sphere gives the
 * true contour - straight generators at the real radius, or the real circle -
 * not the outline of its facets, which is inside it by the tessellation error.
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
  const N = mesh.normals ?? vertexNormals(P, I);
  const byFace = new Map<number, number[]>();
  for (let t = 0; t < triCount; t++) {
    if (facePlanar[F[t]] === 1) continue;
    const list = byFace.get(F[t]);
    if (list) list.push(t);
    else byFace.set(F[t], [t]);
  }
  const out: Contour[] = [];
  const pos = (i: number): V3 => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  const nor = (i: number): V3 => [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]];
  for (const [face, tris] of byFace) {
    // Seen wholly from one side: no contour, and no need to fit anything.
    let front = false, back = false, bad = false;
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const o = I[t * 3 + k] * 3;
        const g = N[o] * n[0] + N[o + 1] * n[1] + N[o + 2] * n[2];
        if (!Number.isFinite(g + P[o] + P[o + 1] + P[o + 2])) bad = true;
        else if (g > 1e-6) front = true;
        else if (g < -1e-6) back = true;
        else front = back = true;
      }
    }
    if (bad || !front || !back) continue;
    const verts = [...new Set(tris.flatMap((t) => [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]]))];
    const ps = verts.map(pos), ns = verts.map(nor);
    const rev = fitRevolved(ps, ns, eps);
    if (rev) out.push(...generators(rev, tris, I, verts, ps, ns, n, face, eps));
    else out.push(...zeroSet(tris, I, pos, nor, n, face, fitSphere(ps, ns, eps)));
  }
  return out;
}

/** Area-weighted vertex normals from the winding, for a mesh that came without. */
function vertexNormals(P: ArrayLike<number>, I: ArrayLike<number>): Float64Array {
  const N = new Float64Array(P.length);
  for (let t = 0; t + 2 < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const m = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    for (const o of [a, b, c]) for (let k = 0; k < 3; k++) N[o + k] += m[k];
  }
  for (let i = 0; i + 2 < N.length; i += 3) {
    const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
    N[i] /= l;
    N[i + 1] /= l;
    N[i + 2] /= l;
  }
  return N;
}

/* ------------------------------ surface fits ------------------------------ */

/** A cylinder or cone: axis through `c`, radius r0 + m*h along the outward normal direction (negative for a hole). */
interface Revolved {
  axis: V3;
  c: V3;
  r0: number;
  m: number;
  /** Normal component along the axis, and across it. */
  k: number;
  s: number;
}

function fitRevolved(ps: V3[], ns: V3[], eps: number): Revolved | null {
  return fitOnce(ps, ns, eps, true) ?? withoutApex(ps, ns, eps) ?? fitOnce(ps, ns, eps, false);
}

/** A cone's tip has no normal of its own; the fit is retried without the one point it sits at. */
function withoutApex(ps: V3[], ns: V3[], eps: number): Revolved | null {
  const axis = leastAxis(ns, true);
  if (!axis) return null;
  const ks = ns.map((v) => dot(v, axis));
  const mid = ks.slice().sort((a, b) => a - b)[ks.length >> 1];
  let worst = 0;
  ks.forEach((k, i) => Math.abs(k - mid) > Math.abs(ks[worst] - mid) && (worst = i));
  const keep = ps.map((p) => len(add(p, ps[worst], -1)) > 4 * eps);
  const kept = keep.filter(Boolean).length;
  if (kept < 4 || kept === ps.length) return null;
  return fitOnce(ps.filter((_, i) => keep[i]), ns.filter((_, i) => keep[i]), eps, true);
}

function fitOnce(ps: V3[], ns: V3[], eps: number, centred: boolean): Revolved | null {
  const axis = leastAxis(ns, centred);
  if (!axis) return null;
  const k = ns.reduce((s, v) => s + dot(v, axis), 0) / ns.length;
  const s = Math.sqrt(Math.max(0, 1 - k * k));
  if (s < 0.02) return null;
  const m = -k / s;
  const es: V3[] = [], qs: V3[] = [];
  for (let i = 0; i < ps.length; i++) {
    if (Math.abs(dot(ns[i], axis) - k) > 2e-3) return null;
    const e = add(ns[i], axis, -dot(ns[i], axis));
    const l = len(e);
    es.push([e[0] / l, e[1] / l, e[2] / l]);
    const h = dot(ps[i], axis);
    qs.push(add(add(ps[i], axis, -h), es[i], -m * h));
  }
  const fit = fitRadius(qs, es);
  if (!fit) return null;
  const { r: r0, c } = fit;
  let rMax = 0;
  for (let i = 0; i < ps.length; i++) rMax = Math.max(rMax, Math.abs(r0 + m * dot(ps[i], axis)));
  const tol = rMax * 3e-4 + 4 * eps;
  for (let i = 0; i < ps.length; i++) if (len(add(add(qs[i], c, -1), es[i], -r0)) > tol) return null;
  return { axis, c, r0, m, k, s };
}

function fitSphere(ps: V3[], ns: V3[], eps: number): { c: V3; r: number } | null {
  const fit = fitRadius(ps, ns);
  if (!fit) return null;
  const tol = Math.abs(fit.r) * 3e-4 + 4 * eps;
  for (let i = 0; i < ps.length; i++) if (len(add(add(ps[i], fit.c, -1), ns[i], -fit.r)) > tol) return null;
  return { c: fit.c, r: Math.abs(fit.r) };
}

/** Least squares for q = c + r*e. */
function fitRadius(qs: V3[], es: V3[]): { c: V3; r: number } | null {
  const mean = (vs: V3[]): V3 => {
    const s: V3 = [0, 0, 0];
    for (const v of vs) for (let k = 0; k < 3; k++) s[k] += v[k] / vs.length;
    return s;
  };
  const qm = mean(qs), em = mean(es);
  let num = 0, den = 0;
  for (let i = 0; i < qs.length; i++) {
    const de = add(es[i], em, -1);
    num += dot(add(qs[i], qm, -1), de);
    den += dot(de, de);
  }
  if (den / qs.length < 1e-5) return null;
  const r = num / den;
  return Number.isFinite(r) && r !== 0 ? { c: add(qm, em, -r), r } : null;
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
  f: Revolved, tris: number[], I: ArrayLike<number>, verts: number[], ps: V3[], ns: V3[], n: V3, face: number, eps: number,
): Contour[] {
  const across = add(n, f.axis, -dot(n, f.axis));
  const l = len(across);
  if (l < 1e-6) return []; // looking down the axis: the rims are the outline
  const e1: V3 = [across[0] / l, across[1] / l, across[2] / l];
  const e2 = cross(f.axis, e1);
  // n(theta).view = 0, theta measured from the view direction.
  const cos = (-f.k * dot(f.axis, n)) / (f.s * l);
  if (Math.abs(cos) >= 1) return [];
  const angle = new Map<number, number>();
  const height = new Map<number, number>();
  verts.forEach((v, i) => {
    const h = dot(ps[i], f.axis);
    height.set(v, h);
    if (Math.abs(f.r0 + f.m * h) > 8 * eps) angle.set(v, Math.atan2(dot(ns[i], e2), dot(ns[i], e1)));
  });
  const out: Contour[] = [];
  let widest = 0;
  const a0 = Math.acos(cos);
  for (const th of [a0, -a0]) {
    const spans: [number, number][] = [];
    for (const t of tris) {
      const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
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
        const ha = height.get(vs[k])!, hb = height.get(vs[j])!;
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
  tris: number[], I: ArrayLike<number>, pos: (i: number) => V3, nor: (i: number) => V3, n: V3, face: number, sphere: { c: V3; r: number } | null,
): Contour[] {
  // A rim that is itself square to the view (a fillet's tangent edge) is a B-rep edge already: give such a
  // vertex the sign of the face beside it, so it adds no second line.
  const g = new Map<number, number>();
  const uses = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const lean = new Map<number, number>();
  for (const t of tris) {
    const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    for (const v of vs) if (!g.has(v)) g.set(v, dot(nor(v), n));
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
      const p = pos(a), q = pos(b), na = nor(a), nb = nor(b);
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
  for (const t of tris) {
    const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const cut: string[] = [];
    for (let k = 0; k < 3; k++) if (g.get(vs[k])! > 0 !== g.get(vs[(k + 1) % 3])! > 0) cut.push(cross0(vs[k], vs[(k + 1) % 3]));
    if (cut.length !== 2) continue;
    for (let k = 0; k < 3; k++) slack = Math.max(slack, len(add(pos(vs[k]), pos(vs[(k + 1) % 3]), -1)));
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
