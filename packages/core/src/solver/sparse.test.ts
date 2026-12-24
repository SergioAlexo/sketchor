/**
 * SK-13: large sketches are solved by different code from small ones, so the two
 * must agree - otherwise a drawing changes its degrees-of-freedom readout the
 * moment it grows past the switch.
 */
import { describe, expect, it } from "vitest";
import { removable, sparseEchelon, sparseNormalStep, type SparseRow } from "./sparse";

let seed = 7;
const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

/** Rank by plain dense elimination, the reference answer. */
function rankOf(rows: readonly SparseRow[], n: number): number {
  const m = rows.map((row) => {
    const dense = new Array<number>(n).fill(0);
    for (const [c, v] of row) dense[c] = v;
    return dense;
  });
  let rank = 0;
  for (let col = 0; col < n && rank < m.length; col++) {
    let pivot = rank;
    for (let r = rank + 1; r < m.length; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < 1e-8) continue;
    [m[rank], m[pivot]] = [m[pivot], m[rank]];
    for (let r = rank + 1; r < m.length; r++) {
      const f = m[r][col] / m[rank][col];
      for (let c = col; c < n; c++) m[r][c] -= f * m[rank][c];
    }
    rank += 1;
  }
  return rank;
}

/** Sparse rows of small whole numbers, with some rows made of others so that there is redundancy to find. */
function system(n: number, count: number): SparseRow[] {
  const rows: SparseRow[] = [];
  for (let i = 0; i < count; i++) {
    if (rows.length > 1 && random() < 0.3) {
      const sum = new Map<number, number>();
      for (const source of [rows[Math.floor(random() * rows.length)], rows[Math.floor(random() * rows.length)]]) for (const [c, v] of source) sum.set(c, (sum.get(c) ?? 0) + v);
      rows.push([...sum].filter(([, v]) => v !== 0));
    } else {
      const picked = new Set(Array.from({ length: 1 + Math.floor(random() * 3) }, () => Math.floor(random() * n)));
      rows.push([...picked].map((c) => [c, 1 + Math.floor(random() * 3)]));
    }
  }
  return rows;
}

describe("sparse solver algebra", () => {
  it("finds the same rank, free columns and removable rows as dense elimination", () => {
    for (let trial = 0; trial < 200; trial++) {
      const n = 4 + Math.floor(random() * 14);
      const rows = system(n, 1 + Math.floor(random() * 18));
      const echelon = sparseEchelon(rows, n);
      expect(echelon.rank).toBe(rankOf(rows, n));
      // A column is pinned exactly when its unit vector is already a combination of the rows.
      for (let c = 0; c < n; c++) expect(echelon.under.has(c)).toBe(rankOf([...rows, [[c, 1]]], n) > echelon.rank);
      const pair = [0, rows.length - 1].filter((v, i, all) => all.indexOf(v) === i);
      expect(removable(echelon.dependencies, pair)).toBe(rankOf(rows.filter((_, i) => !pair.includes(i)), n) === echelon.rank);
    }
  });

  it("solves the damped normal equations", () => {
    for (let trial = 0; trial < 50; trial++) {
      const n = 3 + Math.floor(random() * 20);
      const rows = system(n, n + 5);
      const residuals = rows.map(() => random() - 0.5);
      const lambda = 0.01;
      const x = sparseNormalStep(rows, residuals, n, lambda)!;
      const normal = Array.from({ length: n }, () => new Array<number>(n).fill(0));
      const b = new Array<number>(n).fill(0);
      rows.forEach((row, r) => {
        for (const [i, gi] of row) {
          b[i] -= gi * residuals[r];
          for (const [j, gj] of row) normal[i][j] += gi * gj;
        }
      });
      const maxDiag = Math.max(...normal.map((row, i) => row[i]));
      for (let i = 0; i < n; i++) expect(normal[i].reduce((s, v, j) => s + v * x[j], lambda * maxDiag * x[i])).toBeCloseTo(b[i], 8);
    }
  });
});
