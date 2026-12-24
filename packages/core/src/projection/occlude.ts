/**
 * Which stretches of a line are behind a triangle mesh (DR-04). Everything is
 * already in view space: `u`, `v` on the drawing plane, `d` toward the viewer.
 *
 * This is analytic, not a z-buffer: a segment is clipped against each triangle
 * that could cover it, so a hidden stretch ends exactly where the triangle's
 * side crosses it - and the caller learns *which* side, to refine the end
 * against the true curve that side approximates.
 *
 * The grid keeps it fast on assemblies. Each cell lists the triangles touching
 * it, and remembers the nearest depth at which one triangle covers the whole
 * cell: nothing behind that depth can matter there, so it is neither listed
 * nor tested. Depth complexity (a machine with thousands of internal parts)
 * is what this protects against.
 */

/** A hidden stretch in segment parameters, with the triangle that hides each end (-1 = several at once) and the side of it that ends the stretch (3 = its plane, -1 = the segment itself ended). */
export interface HiddenSpan {
  a: number;
  b: number;
  aTri: number;
  aSide: number;
  bTri: number;
  bSide: number;
}

/** Upper bound on cells visited while filling the grid; it is made coarser until this holds. */
const MAX_FILL = 2e7;

export class Occluder {
  private readonly triCount: number;
  private readonly cell: number;
  private readonly W: number = 1;
  private readonly H: number = 1;
  private readonly cover: Float64Array;
  private readonly start: Uint32Array;
  private readonly items: Uint32Array;
  private readonly maxD: Float64Array;
  private readonly stamp: Uint32Array;
  private tick = 0;

  constructor(
    /** Vertices as (u, v, d) triplets. */
    readonly P: Float64Array,
    readonly I: ArrayLike<number>,
    private readonly minU: number,
    private readonly minV: number,
    maxU: number,
    maxV: number,
    /** Positional noise: triangles are widened by it so shared sides leave no slit, and depths closer than 4x it count as touching. */
    readonly eps: number,
  ) {
    const n = (this.triCount = Math.floor(I.length / 3));
    this.maxD = new Float64Array(n);
    this.stamp = new Uint32Array(n);
    // Cell boxes at the finest grid, to pick a resolution the fill can afford.
    const extent = Math.max(maxU - minU, maxV - minV, eps * 16, 1e-9);
    let res = Math.max(16, Math.min(1024, Math.ceil(Math.sqrt(n) * 1.5)));
    for (; res > 16; res = Math.ceil(res / 2)) {
      const c = extent / res;
      let sum = 0;
      for (let t = 0; t < n; t++) {
        const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, e = I[t * 3 + 2] * 3;
        const w = Math.max(P[a], P[b], P[e]) - Math.min(P[a], P[b], P[e]);
        const h = Math.max(P[a + 1], P[b + 1], P[e + 1]) - Math.min(P[a + 1], P[b + 1], P[e + 1]);
        if (w + h < Infinity) sum += (w / c + 1) * (h / c + 1);
      }
      if (sum <= MAX_FILL) break;
    }
    const cell = (this.cell = extent / res);
    const W = (this.W = Math.floor((maxU - minU) / cell) + 1);
    const H = (this.H = Math.floor((maxV - minV) / cell) + 1);
    this.cover = new Float64Array(W * H).fill(-Infinity);
    const maxD = this.maxD;
    for (let t = 0; t < n; t++) {
      const m = Math.max(P[I[t * 3] * 3 + 2], P[I[t * 3 + 1] * 3 + 2], P[I[t * 3 + 2] * 3 + 2]);
      maxD[t] = Number.isFinite(m) ? m : -Infinity;
    }

    const f = new Float64Array(12);
    // Pass 0: the depth behind which a cell is wholly covered.
    for (let t = 0; t < n; t++) {
      if (!this.plane(t, f)) continue;
      this.cells(t, (i, x, y) => {
        // Least of each side function over the cell = its value at the centre minus the half-cell reach.
        const cu = minU + (x + 0.5) * cell, cv = minV + (y + 0.5) * cell, h = cell / 2 + 2 * eps;
        for (let k = 0; k < 9; k += 3) if (f[k] * cu + f[k + 1] * cv + f[k + 2] - h * (Math.abs(f[k]) + Math.abs(f[k + 1])) < 0) return;
        const near = f[9] * cu + f[10] * cv + f[11] - h * (Math.abs(f[9]) + Math.abs(f[10]));
        if (near > this.cover[i]) this.cover[i] = near;
      });
    }
    // Passes 1 and 2: count, then list, the triangles that still matter in each cell.
    const start = (this.start = new Uint32Array(W * H + 1));
    const matters = (t: number, fn: (i: number) => void): void => {
      if (!this.plane(t, f)) return;
      this.cells(t, (i, x, y) => {
        if (maxD[t] < this.cover[i]) return;
        const cu = minU + (x + 0.5) * cell, cv = minV + (y + 0.5) * cell, h = cell / 2 + 2 * eps;
        for (let k = 0; k < 9; k += 3) if (f[k] * cu + f[k + 1] * cv + f[k + 2] + h * (Math.abs(f[k]) + Math.abs(f[k + 1])) < 0) return;
        fn(i);
      });
    };
    for (let t = 0; t < n; t++) matters(t, (i) => void start[i + 1]++);
    for (let i = 0; i < W * H; i++) start[i + 1] += start[i];
    this.items = new Uint32Array(start[W * H]);
    const at = start.slice(0, W * H);
    for (let t = 0; t < n; t++) matters(t, (i) => void (this.items[at[i]++] = t));
  }

  /** Three inward unit side functions and the depth plane of a triangle, or false when it is edge-on or not finite. */
  private plane(t: number, f: Float64Array): boolean {
    const P = this.P;
    const a = this.I[t * 3] * 3, b = this.I[t * 3 + 1] * 3, c = this.I[t * 3 + 2] * 3;
    const au = P[a], av = P[a + 1], bu = P[b], bv = P[b + 1], cu = P[c], cv = P[c + 1];
    const area = (bu - au) * (cv - av) - (cu - au) * (bv - av);
    const longest = Math.max(Math.hypot(bu - au, bv - av), Math.hypot(cu - bu, cv - bv), Math.hypot(au - cu, av - cv));
    // Thinner than the noise: it covers nothing worth clipping against.
    if (!(Math.abs(area) > longest * this.eps) || !(maxFinite(P[a + 2], P[b + 2], P[c + 2]) < Infinity)) return false;
    const s = area > 0 ? 1 : -1;
    side(f, 0, au, av, bu, bv, s);
    side(f, 3, bu, bv, cu, cv, s);
    side(f, 6, cu, cv, au, av, s);
    const db = P[b + 2] - P[a + 2], dc = P[c + 2] - P[a + 2];
    f[9] = (db * (cv - av) - dc * (bv - av)) / area;
    f[10] = (dc * (bu - au) - db * (cu - au)) / area;
    f[11] = P[a + 2] - f[9] * au - f[10] * av;
    return true;
  }

  private cells(t: number, fn: (i: number, x: number, y: number) => void): void {
    const P = this.P, { cell, W, H, eps } = this;
    const a = this.I[t * 3] * 3, b = this.I[t * 3 + 1] * 3, c = this.I[t * 3 + 2] * 3;
    const x0 = Math.max(0, Math.floor((Math.min(P[a], P[b], P[c]) - eps - this.minU) / cell));
    const x1 = Math.min(W - 1, Math.floor((Math.max(P[a], P[b], P[c]) + eps - this.minU) / cell));
    const y0 = Math.max(0, Math.floor((Math.min(P[a + 1], P[b + 1], P[c + 1]) - eps - this.minV) / cell));
    const y1 = Math.min(H - 1, Math.floor((Math.max(P[a + 1], P[b + 1], P[c + 1]) + eps - this.minV) / cell));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) fn(y * W + x, x, y);
  }

  /** Signed value of one side (0-2, positive inside) or the plane's height over a point (3). */
  boundary(tri: number, sideIndex: number): ((u: number, v: number, d: number) => number) | null {
    const f = new Float64Array(12);
    if (!this.plane(tri, f)) return null;
    const k = sideIndex * 3;
    const [a, b, c] = [f[k], f[k + 1], f[k + 2]];
    return sideIndex === 3 ? (u, v, d) => a * u + b * v + c - d : (u, v) => a * u + b * v + c;
  }

  /**
   * The hidden stretches of the segment, merged and in order. Triangles of
   * `ownFace` get `slack` extra depth: a contour computed on the true surface
   * must not be hidden by the facets standing in for that same surface.
   */
  hidden(
    u0: number, v0: number, d0: number, u1: number, v1: number, d1: number,
    faceOf?: ArrayLike<number>, ownFace = -1, slack = 0,
  ): HiddenSpan[] {
    const { P, I, cell, W, H, eps, cover, start, items, maxD, stamp } = this;
    const spans: HiddenSpan[] = [];
    if (this.triCount === 0) return spans;
    if (++this.tick === 0xffffffff) {
      stamp.fill(0);
      this.tick = 1;
    }
    const tick = this.tick;
    const du = u1 - u0, dv = v1 - v0, dd = d1 - d0;
    const loU = Math.min(u0, u1) - eps, hiU = Math.max(u0, u1) + eps, loV = Math.min(v0, v1) - eps, hiV = Math.max(v0, v1) + eps;
    const minD = Math.min(d0, d1);
    const f = this.scratch;
    const x0 = Math.max(0, Math.floor((loU - this.minU) / cell)), x1 = Math.min(W - 1, Math.floor((hiU - this.minU) / cell));
    for (let x = x0; x <= x1; x++) {
      // The stretch of the segment in this column, then the rows it touches.
      const [ca, cb] = clip1(u0, du, this.minU + x * cell - eps, this.minU + (x + 1) * cell + eps);
      if (ca > cb) continue;
      const va = v0 + dv * ca, vb = v0 + dv * cb;
      const y0 = Math.max(0, Math.floor((Math.min(va, vb) - eps - this.minV) / cell));
      const y1 = Math.min(H - 1, Math.floor((Math.max(va, vb) + eps - this.minV) / cell));
      for (let y = y0; y <= y1; y++) {
        const i = y * W + x;
        const [ra, rb] = clip1(v0, dv, this.minV + y * cell - eps, this.minV + (y + 1) * cell + eps);
        const ta = Math.max(ca, ra), tb = Math.min(cb, rb);
        if (ta > tb) continue;
        if (Math.max(d0 + dd * ta, d0 + dd * tb) + 4 * eps + slack < cover[i]) {
          spans.push({ a: ta, b: tb, aTri: -1, aSide: -1, bTri: -1, bSide: -1 });
          continue;
        }
        for (let q = start[i]; q < start[i + 1]; q++) {
          const t = items[q];
          if (stamp[t] === tick) continue;
          stamp[t] = tick;
          if (maxD[t] <= minD + 4 * eps) continue;
          const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
          if ((P[a] < loU && P[b] < loU && P[c] < loU) || (P[a] > hiU && P[b] > hiU && P[c] > hiU)) continue;
          if ((P[a + 1] < loV && P[b + 1] < loV && P[c + 1] < loV) || (P[a + 1] > hiV && P[b + 1] > hiV && P[c + 1] > hiV)) continue;
          if (!this.plane(t, f)) continue;
          // A steep triangle's depth is only as good as its slope times the noise.
          const need = 4 * eps + 3 * eps * Math.hypot(f[9], f[10]) + (faceOf && faceOf[t] === ownFace ? slack : 0);
          let lo = 0, hi = 1, loS = -1, hiS = -1;
          for (let k = 0; k < 4 && lo < hi; k++) {
            const o = k * 3;
            const g0 = k < 3 ? f[o] * u0 + f[o + 1] * v0 + f[o + 2] + eps : f[9] * u0 + f[10] * v0 + f[11] - d0 - need;
            const g = k < 3 ? f[o] * du + f[o + 1] * dv : f[9] * du + f[10] * dv - dd;
            const g1 = g0 + g;
            if (g0 < 0 && g1 < 0) lo = 2;
            else if (g0 < 0) {
              const r = -g0 / g;
              if (r > lo) (lo = r), (loS = k);
            } else if (g1 < 0) {
              const r = -g0 / g;
              if (r < hi) (hi = r), (hiS = k);
            }
          }
          if (lo >= hi) continue;
          spans.push({ a: lo, b: hi, aTri: t, aSide: loS, bTri: t, bSide: hiS });
          if (lo <= 0 && hi >= 1) return [spans[spans.length - 1]];
        }
      }
    }
    return mergeSpans(spans, 1e-9);
  }
  private readonly scratch = new Float64Array(12);
}

const maxFinite = (a: number, b: number, c: number) => (Number.isFinite(a + b + c) ? Math.max(Math.abs(a), Math.abs(b), Math.abs(c)) : Infinity);

function side(f: Float64Array, o: number, au: number, av: number, bu: number, bv: number, s: number): void {
  const l = Math.hypot(bu - au, bv - av) || 1;
  f[o] = (-(bv - av) / l) * s;
  f[o + 1] = ((bu - au) / l) * s;
  f[o + 2] = -(f[o] * au + f[o + 1] * av);
}

/** Parameters in [0, 1] for which lo <= p + t*dp <= hi (empty = [1, 0]). */
function clip1(p: number, dp: number, lo: number, hi: number): [number, number] {
  if (Math.abs(dp) < 1e-300) return p >= lo && p <= hi ? [0, 1] : [1, 0];
  const a = (lo - p) / dp, b = (hi - p) / dp;
  return [Math.max(0, Math.min(a, b)), Math.min(1, Math.max(a, b))];
}

/** Union of overlapping spans; ones closer than `gap` join. */
export function mergeSpans(spans: HiddenSpan[], gap: number): HiddenSpan[] {
  if (spans.length < 2) return spans;
  spans.sort((p, q) => p.a - q.a);
  const out = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const s = spans[i], last = out[out.length - 1];
    if (s.a > last.b + gap) out.push(s);
    else if (s.b > last.b) (last.b = s.b), (last.bTri = s.bTri), (last.bSide = s.bSide);
  }
  return out;
}
