/**
 * F-11: mesh decimation — fewer triangles for the same shape, so a 2-million
 * facet scan exports (or views) at a size a slicer, a browser or an e-mail
 * accepts. Garland–Heckbert quadric error edge collapse:
 *
 *  - every vertex carries the sum of the squared-distance quadrics of the
 *    planes of its triangles (area weighted); an open edge also adds a stiff
 *    plane perpendicular to its triangle, so borders keep their outline;
 *  - the cheapest edge collapses to the point minimising the summed quadric
 *    (or the best of its ends / midpoint when that system is singular);
 *  - a collapse is refused when it would flip or crush a neighbouring
 *    triangle, or break the surface's topology (the link condition, and never
 *    pinching two borders together through an interior edge).
 *
 * Pure and deterministic: welds first (an STL is a triangle soup), keeps a
 * vertex colour of the surviving end, and returns a compact part.
 */
import type { MeshPart } from "./parse";
import { WELD_TOLERANCE, weldVertices } from "./write";

export interface DecimateOptions {
  /** Keep this fraction of the triangles (0..1). Default 0.5. Ignored when `targetTriangles` is set. */
  ratio?: number;
  targetTriangles?: number;
  /** Stop before any collapse whose error (a squared distance, file units²) exceeds this. Default: no limit. */
  maxError?: number;
  tolerance?: number;
}

export interface DecimateReport {
  trianglesBefore: number;
  trianglesAfter: number;
  /** Largest error of a performed collapse, as a distance (√ of the quadric error). */
  maxDeviation: number;
}

type Quadric = Float64Array; // a², ab, ac, ad, b², bc, bd, c², cd, d²

function addPlane(q: Quadric, o: number, a: number, b: number, c: number, d: number, w: number): void {
  q[o] += w * a * a; q[o + 1] += w * a * b; q[o + 2] += w * a * c; q[o + 3] += w * a * d;
  q[o + 4] += w * b * b; q[o + 5] += w * b * c; q[o + 6] += w * b * d;
  q[o + 7] += w * c * c; q[o + 8] += w * c * d; q[o + 9] += w * d * d;
}

function qError(q: ArrayLike<number>, x: number, y: number, z: number): number {
  return (
    q[0] * x * x + 2 * q[1] * x * y + 2 * q[2] * x * z + 2 * q[3] * x +
    q[4] * y * y + 2 * q[5] * y * z + 2 * q[6] * y +
    q[7] * z * z + 2 * q[8] * z + q[9]
  );
}

interface Candidate {
  cost: number;
  a: number;
  b: number;
  sa: number;
  sb: number;
  x: number;
  y: number;
  z: number;
}

/** Binary min-heap on cost. */
class Heap {
  private h: Candidate[] = [];
  get size(): number {
    return this.h.length;
  }
  push(c: Candidate): void {
    const h = this.h;
    h.push(c);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p].cost <= h[i].cost) break;
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  }
  pop(): Candidate | undefined {
    const h = this.h;
    if (h.length === 0) return undefined;
    const top = h[0];
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && h[l].cost < h[m].cost) m = l;
        if (r < h.length && h[r].cost < h[m].cost) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }
    return top;
  }
}

export function decimateMesh(part: MeshPart, opts: DecimateOptions = {}): { part: MeshPart; report: DecimateReport } {
  const before = Math.floor(part.indices.length / 3);
  const { map, positions: welded } = weldVertices(part.positions, opts.tolerance ?? WELD_TOLERANCE);
  const nv = welded.length / 3;
  const P = Float64Array.from(welded);
  // Colour of each welded vertex: the first source vertex that maps to it.
  let col: Uint8Array | undefined;
  if (part.colors && part.colors.length === part.positions.length) {
    col = new Uint8Array(nv * 3);
    const seen = new Uint8Array(nv);
    for (let i = 0; i < map.length; i++) {
      const w = map[i];
      if (seen[w]) continue;
      seen[w] = 1;
      col.set(part.colors.subarray(i * 3, i * 3 + 3), w * 3);
    }
  }

  // Triangles (welded), dropping degenerate ones.
  const F: number[] = [];
  for (let t = 0; t < before; t++) {
    const a = map[part.indices[3 * t]], b = map[part.indices[3 * t + 1]], c = map[part.indices[3 * t + 2]];
    if (a === undefined || b === undefined || c === undefined || a === b || b === c || a === c) continue;
    F.push(a, b, c);
  }
  const nf = F.length / 3;
  const alive = new Uint8Array(nf).fill(1);
  let liveCount = nf;
  const target = Math.max(0, Math.floor(opts.targetTriangles ?? nf * Math.min(1, Math.max(0, opts.ratio ?? 0.5))));
  const maxError = opts.maxError ?? Infinity;

  const vf: Set<number>[] = Array.from({ length: nv }, () => new Set<number>());
  for (let f = 0; f < nf; f++) for (let k = 0; k < 3; k++) vf[F[3 * f + k]].add(f);

  // Quadrics.
  const Q = new Float64Array(nv * 10);
  const normal = (f: number, override?: number, at?: [number, number, number]): [number, number, number, number] => {
    const pt = (v: number): [number, number, number] => (v === override && at ? at : [P[3 * v], P[3 * v + 1], P[3 * v + 2]]);
    const [ax, ay, az] = pt(F[3 * f]);
    const [bx, by, bz] = pt(F[3 * f + 1]);
    const [cx, cy, cz] = pt(F[3 * f + 2]);
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    return [nx, ny, nz, Math.hypot(nx, ny, nz)];
  };
  const edgeFaces = new Map<number, number[]>();
  const ekey = (a: number, b: number) => (a < b ? a * nv + b : b * nv + a);
  for (let f = 0; f < nf; f++) {
    const [nx, ny, nz, len] = normal(f);
    if (len > 0) {
      const a = nx / len, b = ny / len, c = nz / len;
      const v0 = F[3 * f];
      const d = -(a * P[3 * v0] + b * P[3 * v0 + 1] + c * P[3 * v0 + 2]);
      for (let k = 0; k < 3; k++) addPlane(Q, F[3 * f + k] * 10, a, b, c, d, len / 2);
    }
    for (let k = 0; k < 3; k++) {
      const key = ekey(F[3 * f + k], F[3 * f + ((k + 1) % 3)]);
      const list = edgeFaces.get(key);
      if (list) list.push(f);
      else edgeFaces.set(key, [f]);
    }
  }
  // Border constraint planes: perpendicular to the face through the open edge, weighted by edge length².
  const border = new Uint8Array(nv);
  for (const [key, faces] of edgeFaces) {
    if (faces.length !== 1) continue;
    const a = Math.floor(key / nv), b = key % nv;
    border[a] = border[b] = 1;
    const [nx, ny, nz, len] = normal(faces[0]);
    if (!(len > 0)) continue;
    const ex = P[3 * b] - P[3 * a], ey = P[3 * b + 1] - P[3 * a + 1], ez = P[3 * b + 2] - P[3 * a + 2];
    // m = e × n, normalised: the plane containing the edge, perpendicular to the face.
    let mx = ey * nz - ez * ny, my = ez * nx - ex * nz, mz = ex * ny - ey * nx;
    const ml = Math.hypot(mx, my, mz);
    if (!(ml > 0)) continue;
    mx /= ml; my /= ml; mz /= ml;
    const d = -(mx * P[3 * a] + my * P[3 * a + 1] + mz * P[3 * a + 2]);
    const w = 1000 * (ex * ex + ey * ey + ez * ez);
    addPlane(Q, a * 10, mx, my, mz, d, w);
    addPlane(Q, b * 10, mx, my, mz, d, w);
  }

  const stamp = new Uint32Array(nv);
  const dead = new Uint8Array(nv);
  const heap = new Heap();
  const qs = new Float64Array(10);
  const candidate = (a: number, b: number): Candidate => {
    for (let i = 0; i < 10; i++) qs[i] = Q[a * 10 + i] + Q[b * 10 + i];
    let best: [number, number, number] | null = null;
    // Solve the 3×3 system for the minimiser.
    const a11 = qs[0], a12 = qs[1], a13 = qs[2], a22 = qs[4], a23 = qs[5], a33 = qs[7];
    const det = a11 * (a22 * a33 - a23 * a23) - a12 * (a12 * a33 - a23 * a13) + a13 * (a12 * a23 - a22 * a13);
    const scale = Math.abs(a11) + Math.abs(a22) + Math.abs(a33);
    if (Math.abs(det) > 1e-10 * scale * scale * scale && scale > 0) {
      const b1 = -qs[3], b2 = -qs[6], b3 = -qs[8];
      const x = (b1 * (a22 * a33 - a23 * a23) - a12 * (b2 * a33 - a23 * b3) + a13 * (b2 * a23 - a22 * b3)) / det;
      const y = (a11 * (b2 * a33 - a23 * b3) - b1 * (a12 * a33 - a23 * a13) + a13 * (a12 * b3 - b2 * a13)) / det;
      const z = (a11 * (a22 * b3 - b2 * a23) - a12 * (a12 * b3 - b2 * a13) + b1 * (a12 * a23 - a22 * a13)) / det;
      // Keep the solution only near the edge: a far-away minimiser of a nearly flat quadric is noise.
      const ex = P[3 * b] - P[3 * a], ey = P[3 * b + 1] - P[3 * a + 1], ez = P[3 * b + 2] - P[3 * a + 2];
      const el = Math.hypot(ex, ey, ez);
      const mx = (P[3 * a] + P[3 * b]) / 2, my = (P[3 * a + 1] + P[3 * b + 1]) / 2, mz = (P[3 * a + 2] + P[3 * b + 2]) / 2;
      if (Number.isFinite(x + y + z) && Math.hypot(x - mx, y - my, z - mz) <= 2 * el) best = [x, y, z];
    }
    const options: [number, number, number][] = [
      [P[3 * a], P[3 * a + 1], P[3 * a + 2]],
      [P[3 * b], P[3 * b + 1], P[3 * b + 2]],
      [(P[3 * a] + P[3 * b]) / 2, (P[3 * a + 1] + P[3 * b + 1]) / 2, (P[3 * a + 2] + P[3 * b + 2]) / 2],
    ];
    if (best) options.unshift(best);
    let cost = Infinity;
    let at = options[0];
    for (const o of options) {
      const e = qError(qs, o[0], o[1], o[2]);
      if (e < cost - 1e-15) {
        cost = e;
        at = o;
      }
    }
    return { cost: Math.max(0, cost), a, b, sa: stamp[a], sb: stamp[b], x: at[0], y: at[1], z: at[2] };
  };
  for (const key of edgeFaces.keys()) heap.push(candidate(Math.floor(key / nv), key % nv));

  const neighbours = (v: number): Set<number> => {
    const s = new Set<number>();
    for (const f of vf[v]) for (let k = 0; k < 3; k++) if (F[3 * f + k] !== v) s.add(F[3 * f + k]);
    return s;
  };

  let maxDev = 0;
  while (liveCount > target && heap.size > 0) {
    const c = heap.pop()!;
    const { a, b } = c;
    if (dead[a] || dead[b] || c.sa !== stamp[a] || c.sb !== stamp[b]) continue;
    if (c.cost > maxError) break;
    const shared: number[] = [];
    for (const f of vf[a]) if (vf[b].has(f)) shared.push(f);
    if (shared.length === 0) continue;
    // Link condition: the common neighbours are exactly the shared faces' third corners.
    const na = neighbours(a);
    let common = 0;
    for (const v of neighbours(b)) if (na.has(v)) common++;
    if (common !== shared.length) continue;
    // Never pinch two borders through an interior edge.
    if (shared.length === 2 && border[a] && border[b]) continue;
    // No flipped or crushed triangle around either end.
    const at: [number, number, number] = [c.x, c.y, c.z];
    let ok = true;
    for (const v of [a, b]) {
      for (const f of vf[v]) {
        if (shared.includes(f)) continue;
        const [ox, oy, oz, ol] = normal(f);
        const [nx, ny, nz, nl] = normal(f, v, at);
        if (!(nl > 1e-12 * Math.max(1, ol)) || (ox * nx + oy * ny + oz * nz) < 0.2 * ol * nl) {
          ok = false;
          break;
        }
      }
      if (!ok) break;
    }
    if (!ok) continue;

    // Collapse b into a.
    P[3 * a] = c.x; P[3 * a + 1] = c.y; P[3 * a + 2] = c.z;
    for (let i = 0; i < 10; i++) Q[a * 10 + i] += Q[b * 10 + i];
    if (border[b]) border[a] = 1;
    for (const f of shared) {
      alive[f] = 0;
      liveCount--;
      for (let k = 0; k < 3; k++) vf[F[3 * f + k]].delete(f);
    }
    for (const f of vf[b]) {
      for (let k = 0; k < 3; k++) if (F[3 * f + k] === b) F[3 * f + k] = a;
      vf[a].add(f);
    }
    vf[b].clear();
    dead[b] = 1;
    stamp[a]++;
    maxDev = Math.max(maxDev, Math.sqrt(c.cost));
    // Only edges at `a` changed (quadric and position); the others stay valid, and topology/flip checks run at pop time.
    for (const v of neighbours(a)) heap.push(candidate(a, v));
  }

  // Compact.
  const remap = new Int32Array(nv).fill(-1);
  const outPos: number[] = [];
  const outCol: number[] = [];
  const outIdx: number[] = [];
  for (let f = 0; f < nf; f++) {
    if (!alive[f]) continue;
    for (let k = 0; k < 3; k++) {
      const v = F[3 * f + k];
      if (remap[v] < 0) {
        remap[v] = outPos.length / 3;
        outPos.push(P[3 * v], P[3 * v + 1], P[3 * v + 2]);
        if (col) outCol.push(col[3 * v], col[3 * v + 1], col[3 * v + 2]);
      }
      outIdx.push(remap[v]);
    }
  }
  const out: MeshPart = { name: part.name, positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
  if (col) out.colors = Uint8Array.from(outCol);
  return { part: out, report: { trianglesBefore: before, trianglesAfter: outIdx.length / 3, maxDeviation: maxDev } };
}
