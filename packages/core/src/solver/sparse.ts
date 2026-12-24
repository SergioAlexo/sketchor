/**
 * SK-13: the solver's linear algebra for large sketches. A constraint touches a
 * handful of parameters, so both the normal equations and the Jacobian are
 * almost all zeros; dense elimination costs the cube of the sketch's size, these
 * cost about its size. Small sketches stay on the dense code in `solve.ts`.
 */

/** One equation as (column, coefficient) pairs, each column at most once. */
export type SparseRow = [number, number][];

/** Columns ordered so that coupled ones sit near each other (reverse Cuthill–McKee). */
function orderColumns(rows: readonly SparseRow[], n: number): number[] {
  const near: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  for (const row of rows) for (const [i] of row) for (const [j] of row) if (i !== j) near[i].add(j);
  const degree = (i: number) => near[i].size;
  const seen = new Array<boolean>(n).fill(false);
  const order: number[] = [];
  const starts = Array.from({ length: n }, (_, i) => i).sort((a, b) => degree(a) - degree(b));
  for (const start of starts) {
    if (seen[start]) continue;
    seen[start] = true;
    order.push(start);
    for (let head = order.length - 1; head < order.length; head++) {
      const next = [...near[order[head]]].filter((j) => !seen[j]).sort((a, b) => degree(a) - degree(b));
      for (const j of next) {
        seen[j] = true;
        order.push(j);
      }
    }
  }
  return order.reverse();
}

/**
 * Solves (JᵀJ + λ·max diag · I) δ = −Jᵀr by a Cholesky factorisation that only
 * stores each row from its first non-zero to the diagonal. Null when a pivot
 * vanishes.
 */
export function sparseNormalStep(rows: readonly SparseRow[], residuals: readonly number[], n: number, lambda: number): number[] | null {
  const order = orderColumns(rows, n);
  const place = new Array<number>(n);
  order.forEach((col, i) => (place[col] = i));

  const first = Array.from({ length: n }, (_, i) => i);
  for (const row of rows) {
    let low = n;
    for (const [c] of row) low = Math.min(low, place[c]);
    for (const [c] of row) first[place[c]] = Math.min(first[place[c]], low);
  }
  // l[i][k] holds entry (i, first[i] + k).
  const l = first.map((f, i) => new Float64Array(i - f + 1));
  const b = new Float64Array(n);
  rows.forEach((row, r) => {
    for (const [ci, gi] of row) {
      const i = place[ci];
      b[i] -= gi * residuals[r];
      for (const [cj, gj] of row) {
        const j = place[cj];
        if (j <= i) l[i][j - first[i]] += gi * gj;
      }
    }
  });
  let maxDiag = 0;
  for (let i = 0; i < n; i++) maxDiag = Math.max(maxDiag, l[i][i - first[i]]);
  const damping = lambda * Math.max(maxDiag, 1e-12);
  const epsilon = Math.max(maxDiag, 1e-300) * 1e-14;

  for (let i = 0; i < n; i++) {
    const fi = first[i];
    for (let j = fi; j <= i; j++) {
      const fj = first[j];
      let sum = l[i][j - fi];
      for (let k = Math.max(fi, fj); k < j; k++) sum -= l[i][k - fi] * l[j][k - fj];
      if (j < i) l[i][j - fi] = sum / l[j][j - fj];
      else {
        sum += damping;
        if (!(sum > epsilon)) return null;
        l[i][j - fi] = Math.sqrt(sum);
      }
    }
  }
  for (let i = 0; i < n; i++) {
    for (let k = first[i]; k < i; k++) b[i] -= l[i][k - first[i]] * b[k];
    b[i] /= l[i][i - first[i]];
  }
  for (let i = n - 1; i >= 0; i--) {
    b[i] /= l[i][i - first[i]];
    for (let k = first[i]; k < i; k++) b[k] -= l[i][k - first[i]] * b[i];
  }
  const x = new Array<number>(n);
  for (let i = 0; i < n; i++) x[order[i]] = b[i];
  return x.every((v) => Number.isFinite(v)) ? x : null;
}

export interface Echelon {
  rank: number;
  /** Columns that can still move: not pivots, or pivots whose row leans on such a column. */
  under: Set<number>;
  /** Ways the rows add up to nothing (row index -> coefficient), one per dependent row. */
  dependencies: Map<number, number>[];
}

/** Reduced row echelon form, built a row at a time and kept sparse. */
export function sparseEchelon(rows: readonly SparseRow[], n: number): Echelon {
  let scale = 1e-12;
  for (const row of rows) for (const [, v] of row) scale = Math.max(scale, Math.abs(v));
  const epsilon = scale * 1e-9;

  type Reduced = { values: Map<number, number>; from: Map<number, number> };
  const byPivot = new Map<number, Reduced>();
  /** column -> pivot columns whose row uses it. */
  const users = new Map<number, Set<number>>();
  const dependencies: Map<number, number>[] = [];

  const addScaled = (target: Map<number, number>, source: ReadonlyMap<number, number>, factor: number) => {
    for (const [k, v] of source) {
      const next = (target.get(k) ?? 0) + factor * v;
      if (next === 0) target.delete(k);
      else target.set(k, next);
    }
  };

  rows.forEach((row, index) => {
    const current: Reduced = { values: new Map(row), from: new Map([[index, 1]]) };
    // Pivot rows contain no other pivot column, so one pass clears them all.
    for (const [col, v] of row) {
      const pivot = byPivot.get(col);
      if (!pivot || v === 0) continue;
      const factor = -(current.values.get(col) ?? 0);
      addScaled(current.values, pivot.values, factor);
      addScaled(current.from, pivot.from, factor);
      current.values.delete(col);
    }
    let lead = -1;
    let best = epsilon;
    for (const [col, v] of current.values) {
      if (Math.abs(v) > best) {
        best = Math.abs(v);
        lead = col;
      }
    }
    if (lead < 0) {
      dependencies.push(current.from);
      return;
    }
    const inverse = 1 / current.values.get(lead)!;
    for (const [k, v] of current.values) current.values.set(k, v * inverse);
    for (const [k, v] of current.from) current.from.set(k, v * inverse);
    current.values.set(lead, 1);
    for (const owner of users.get(lead) ?? []) {
      const other = byPivot.get(owner)!;
      const factor = -(other.values.get(lead) ?? 0);
      if (factor === 0) continue;
      addScaled(other.values, current.values, factor);
      addScaled(other.from, current.from, factor);
      other.values.delete(lead);
      for (const k of current.values.keys()) {
        if (k === lead || !other.values.has(k)) continue;
        (users.get(k) ?? users.set(k, new Set()).get(k)!).add(owner);
      }
    }
    users.delete(lead);
    byPivot.set(lead, current);
    for (const k of current.values.keys()) {
      if (k !== lead) (users.get(k) ?? users.set(k, new Set()).get(k)!).add(lead);
    }
  });

  const under = new Set<number>();
  for (let c = 0; c < n; c++) if (!byPivot.has(c)) under.add(c);
  for (const [pivot, row] of byPivot) {
    for (const [k, v] of row.values) {
      if (k === pivot || Math.abs(v) <= 1e-9) continue;
      under.add(k);
      under.add(pivot);
    }
  }
  return { rank: byPivot.size, under, dependencies };
}

/** Whether taking these rows away leaves the rank as it was: the dependencies must cover each of them independently. */
export function removable(dependencies: readonly ReadonlyMap<number, number>[], rows: readonly number[]): boolean {
  const basis: { at: number; values: number[] }[] = [];
  for (const dependency of dependencies) {
    if (basis.length === rows.length) break;
    const values = rows.map((r) => dependency.get(r) ?? 0);
    for (const b of basis) {
      const factor = values[b.at] / b.values[b.at];
      if (factor) for (let i = 0; i < values.length; i++) values[i] -= factor * b.values[i];
    }
    let at = -1;
    let best = 1e-7;
    for (let i = 0; i < values.length; i++) {
      if (Math.abs(values[i]) > best) {
        best = Math.abs(values[i]);
        at = i;
      }
    }
    if (at >= 0) basis.push({ at, values });
  }
  return basis.length === rows.length;
}
