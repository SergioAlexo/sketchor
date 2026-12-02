/**
 * F-11 decimation. What breaks for a user: a "reduced" scan that comes back
 * with holes (a slicer then refuses it), a part that shrinks or loses its
 * outline, flipped triangles that print as voids, or a hang on a big file.
 * Properties, not coordinates: still closed, same volume and outline, every
 * vertex still on the original surface, triangle budget met.
 */
import { describe, expect, it } from "vitest";
import { decimateMesh } from "./decimate";
import type { MeshPart } from "./parse";
import { checkMesh } from "./write";

/** UV sphere, indexed, outward winding. */
function sphere(r: number, seg: number, rings: number): MeshPart {
  const pos: number[] = [0, 0, r];
  for (let i = 1; i < rings; i++) {
    const th = (Math.PI * i) / rings;
    for (let j = 0; j < seg; j++) {
      const ph = (2 * Math.PI * j) / seg;
      pos.push(r * Math.sin(th) * Math.cos(ph), r * Math.sin(th) * Math.sin(ph), r * Math.cos(th));
    }
  }
  pos.push(0, 0, -r);
  const south = pos.length / 3 - 1;
  const at = (i: number, j: number) => 1 + (i - 1) * seg + (j % seg);
  const idx: number[] = [];
  for (let j = 0; j < seg; j++) idx.push(0, at(1, j), at(1, j + 1));
  for (let i = 1; i < rings - 1; i++)
    for (let j = 0; j < seg; j++) idx.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  for (let j = 0; j < seg; j++) idx.push(south, at(rings - 1, j + 1), at(rings - 1, j));
  return { name: "Sphere", positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** A flat n×n grid plate in z = 0 over [0, s]². */
function plate(n: number, s: number): MeshPart {
  const pos: number[] = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) pos.push((s * i) / n, (s * j) / n, 0);
  const id = (i: number, j: number) => i * (n + 1) + j;
  const idx: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) idx.push(id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j), id(i + 1, j + 1), id(i, j + 1));
  return { name: "Plate", positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

function volume(p: MeshPart): number {
  let v = 0;
  const P = p.positions;
  for (let t = 0; t < p.indices.length; t += 3) {
    const [a, b, c] = [p.indices[t] * 3, p.indices[t + 1] * 3, p.indices[t + 2] * 3];
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return v;
}

function area(p: MeshPart): number {
  let s = 0;
  const P = p.positions;
  for (let t = 0; t < p.indices.length; t += 3) {
    const [a, b, c] = [p.indices[t] * 3, p.indices[t + 1] * 3, p.indices[t + 2] * 3];
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const wx = P[c] - P[a], wy = P[c + 1] - P[a + 1], wz = P[c + 2] - P[a + 2];
    s += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  return s;
}

describe("decimateMesh", () => {
  it("a closed sphere stays closed and outward, keeps its volume and stays on the surface", () => {
    const src = sphere(10, 64, 32);
    const before = src.indices.length / 3;
    const { part, report } = decimateMesh(src, { ratio: 0.2 });
    expect(report.trianglesBefore).toBe(before);
    expect(report.trianglesAfter).toBeLessThanOrEqual(Math.ceil(before * 0.2) + 2);
    const check = checkMesh(part);
    expect(check.openEdges).toBe(0);
    expect(check.nonManifoldEdges).toBe(0);
    expect(volume(part) / volume(src)).toBeGreaterThan(0.95);
    expect(volume(part) / volume(src)).toBeLessThan(1.05);
    for (let i = 0; i < part.positions.length; i += 3) {
      expect(Math.hypot(part.positions[i], part.positions[i + 1], part.positions[i + 2])).toBeGreaterThan(9.5);
      expect(Math.hypot(part.positions[i], part.positions[i + 1], part.positions[i + 2])).toBeLessThan(10.5);
    }
  });

  it("a flat plate collapses to a handful of triangles with zero deviation and the same outline", () => {
    const src = plate(20, 50);
    const { part, report } = decimateMesh(src, { ratio: 0, maxError: 1e-9 });
    expect(report.trianglesAfter).toBeLessThan(src.indices.length / 3 / 10);
    expect(report.maxDeviation).toBeLessThan(1e-6);
    expect(area(part)).toBeCloseTo(2500, 3);
    for (let i = 0; i < part.positions.length; i += 3) expect(Math.abs(part.positions[i + 2])).toBeLessThan(1e-9);
    const xs = Array.from({ length: part.positions.length / 3 }, (_, i) => part.positions[i * 3]);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(50, 6);
  });

  it("maxError stops before shape-changing collapses", () => {
    const src = sphere(10, 32, 16);
    const { part } = decimateMesh(src, { ratio: 0, maxError: 1e-12 });
    // Every collapse on a sphere costs something: nothing (or almost nothing) goes.
    expect(part.indices.length / 3).toBeGreaterThan((src.indices.length / 3) * 0.95);
  });

  it("welds a triangle soup first, so an STL-style part decimates instead of falling apart", () => {
    const indexed = sphere(5, 24, 12);
    const pos: number[] = [];
    for (const i of indexed.indices) pos.push(indexed.positions[i * 3], indexed.positions[i * 3 + 1], indexed.positions[i * 3 + 2]);
    const soup: MeshPart = { name: "Soup", positions: Float32Array.from(pos), indices: Uint32Array.from({ length: pos.length / 3 }, (_, i) => i) };
    const { part } = decimateMesh(soup, { ratio: 0.5 });
    expect(checkMesh(part).openEdges).toBe(0);
    expect(part.indices.length).toBeLessThan(soup.indices.length * 0.6);
  });

  it("carries vertex colours and tolerates empty and degenerate input", () => {
    const src = sphere(10, 16, 8);
    src.colors = new Uint8Array(src.positions.length).fill(200);
    const { part } = decimateMesh(src, { ratio: 0.5 });
    expect(part.colors?.length).toBe(part.positions.length);
    expect(Array.from(part.colors ?? []).every((c) => c === 200)).toBe(true);
    expect(decimateMesh({ name: "E", positions: new Float32Array(0), indices: new Uint32Array(0) }).part.indices.length).toBe(0);
    const degenerate: MeshPart = { name: "D", positions: Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0]), indices: Uint32Array.from([0, 1, 2, 0, 0, 1, 5, 6, 7]) };
    expect(() => decimateMesh(degenerate)).not.toThrow();
  });

  it("decimates a 50k-triangle mesh in reasonable time", () => {
    const src = sphere(10, 250, 100);
    const t = performance.now();
    const { report } = decimateMesh(src, { ratio: 0.1 });
    expect(report.trianglesAfter).toBeLessThan(report.trianglesBefore * 0.11);
    expect(performance.now() - t).toBeLessThan(8000);
  });
});
