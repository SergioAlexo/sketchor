import type { ProjectableEdge, V3 } from "./outline";
import type { ProjectMesh } from "./view";

/**
 * Small tessellated solids for the projection tests, shaped like what the
 * STEP reader delivers: triangles tagged by face, smooth normals per face, and
 * edge chains that run through the same vertices as the triangles.
 */

export interface Solid {
  mesh: ProjectMesh & { positions: number[]; indices: number[]; normals: number[]; faceOfTriangle: number[]; facePlanar: number[] };
  edges: ProjectableEdge[];
}

class Builder {
  positions: number[] = [];
  indices: number[] = [];
  normals: number[] = [];
  faceOfTriangle: number[] = [];
  facePlanar: number[] = [];
  edges: ProjectableEdge[] = [];
  face(planar: boolean, tris: V3[][], normal: (p: V3) => V3): void {
    const f = this.facePlanar.push(planar ? 1 : 0) - 1;
    const at = new Map<string, number>();
    for (const tri of tris) {
      for (const p of tri) {
        const k = p.join();
        if (!at.has(k)) {
          at.set(k, this.positions.length / 3);
          this.positions.push(...p);
          this.normals.push(...normal(p));
        }
        this.indices.push(at.get(k)!);
      }
      this.faceOfTriangle.push(f);
    }
  }
  line(a: V3, b: V3): void {
    this.edges.push({ kind: "line", points: [...a, ...b] });
  }
  ring(pts: V3[], center: V3, radius: number, normal: V3): void {
    this.edges.push({ kind: "circle", points: [...pts, pts[0]].flat(), center, radius, normal });
  }
  done(): Solid {
    const { positions, indices, normals, faceOfTriangle, facePlanar, edges } = this;
    return { mesh: { positions, indices, normals, faceOfTriangle, facePlanar }, edges };
  }
}

const quad = (a: V3, b: V3, c: V3, d: V3): V3[][] => [[a, b, c], [a, c, d]];
const circle = (x: number, y: number, z: number, r: number, n: number, turn: number): V3[] =>
  Array.from({ length: n }, (_, i) => [x + r * Math.cos(turn + (i / n) * 2 * Math.PI), y + r * Math.sin(turn + (i / n) * 2 * Math.PI), z]);

/** An axis-aligned box, optionally with a round hole through it along Z (`sides` a multiple of 4; `turn` keeps vertices off the axes). */
export function box(lo: V3, hi: V3, hole?: { x: number; y: number; r: number; sides?: number; turn?: number }): Solid {
  const b = new Builder();
  const c = (i: number, j: number, k: number): V3 => [i ? hi[0] : lo[0], j ? hi[1] : lo[1], k ? hi[2] : lo[2]];
  const rims: V3[][] = [];
  for (const k of [0, 1]) {
    const ring = [c(0, 0, k), c(1, 0, k), c(1, 1, k), c(0, 1, k)];
    let tris = quad(ring[0], ring[1], ring[2], ring[3]);
    if (hole) {
      const n = hole.sides ?? 24, z = k ? hi[2] : lo[2];
      const rim = circle(hole.x, hole.y, z, hole.r, n, hole.turn ?? 0.05);
      rims.push(rim);
      // Each corner fans to the quarter of the rim facing it; the quarters meet on the box's sides.
      const corner = [ring[2], ring[3], ring[0], ring[1]];
      tris = [];
      for (let i = 0; i < n; i++) tris.push([corner[Math.floor((i * 4) / n)], rim[(i + 1) % n], rim[i]]);
      for (let s = 0; s < 4; s++) tris.push([corner[(s + 3) % 4], corner[s], rim[(s * n) / 4]]);
    }
    b.face(true, tris, () => [0, 0, k ? 1 : -1]);
    for (let i = 0; i < 4; i++) b.line(ring[i], ring[(i + 1) % 4]);
    if (hole) b.ring(rims[k], [hole.x, hole.y, k ? hi[2] : lo[2]], hole.r, [0, 0, 1]);
  }
  const walls: [V3, V3, V3][] = [[c(0, 0, 0), c(1, 0, 0), [0, -1, 0]], [c(1, 0, 0), c(1, 1, 0), [1, 0, 0]], [c(1, 1, 0), c(0, 1, 0), [0, 1, 0]], [c(0, 1, 0), c(0, 0, 0), [-1, 0, 0]]];
  for (const [p, q, n] of walls) {
    b.face(true, quad(p, q, [q[0], q[1], hi[2]], [p[0], p[1], hi[2]]), () => n);
    b.line(p, [p[0], p[1], hi[2]]);
  }
  if (hole) wall(b, rims[0], rims[1], (p) => [(hole.x - p[0]) / hole.r, (hole.y - p[1]) / hole.r, 0]);
  return b.done();
}

function wall(b: Builder, low: V3[], high: V3[], normal: (p: V3) => V3): void {
  const n = low.length;
  const tris: V3[][] = [];
  for (let i = 0; i < n; i++) tris.push(...quad(low[i], low[(i + 1) % n], high[(i + 1) % n], high[i]));
  b.face(false, tris, normal);
}

/** A cylinder or cone frustum along Z. */
export function round(x: number, y: number, z0: number, z1: number, r0: number, r1 = r0, sides = 24, turn = 0.05): Solid {
  const b = new Builder();
  const low = circle(x, y, z0, r0, sides, turn), high = circle(x, y, z1, r1, sides, turn);
  const l = Math.hypot(z1 - z0, r0 - r1);
  wall(b, low, high, (p) => {
    const a = Math.atan2(p[1] - y, p[0] - x), s = (z1 - z0) / l;
    return [Math.cos(a) * s, Math.sin(a) * s, (r0 - r1) / l];
  });
  for (const [rim, z, r, n] of [[low, z0, r0, -1], [high, z1, r1, 1]] as const) {
    b.face(true, rim.map((p, i): V3[] => [[x, y, z], p, rim[(i + 1) % sides]]), () => [0, 0, n]);
    b.ring(rim, [x, y, z], r, [0, 0, 1]);
  }
  return b.done();
}

/** A surface of revolution about Z from a closed profile circle: a torus; with `major` 0, a sphere. */
export function torus(major: number, minor: number, sides = 32, turn = 0.05): Solid {
  const b = new Builder();
  const at = (i: number, j: number): V3 => {
    const a = turn + (i / sides) * 2 * Math.PI;
    const f = major ? turn + (j / sides) * 2 * Math.PI : ((j - sides / 2) / sides) * Math.PI;
    const r = major + minor * Math.cos(f);
    return [r * Math.cos(a), r * Math.sin(a), minor * Math.sin(f)];
  };
  const tris: V3[][] = [];
  for (let i = 0; i < sides; i++) {
    for (let j = 0; j < sides; j++) {
      const [p, q, r, s] = [at(i, j), at((i + 1) % sides, j), at((i + 1) % sides, major ? (j + 1) % sides : j + 1), at(i, major ? (j + 1) % sides : j + 1)];
      if (major || j > 0) tris.push([p, q, r]);
      if (major || j < sides - 1) tris.push([p, r, s]);
    }
  }
  b.face(false, tris, (p) => {
    const l = Math.hypot(p[0], p[1]) || 1;
    return [(p[0] - (p[0] / l) * major) / minor, (p[1] - (p[1] / l) * major) / minor, p[2] / minor];
  });
  return b.done();
}

/** Several solids as one model. */
export function together(...solids: Solid[]): Solid {
  const b = new Builder();
  for (const s of solids) {
    const v = b.positions.length / 3, f = b.facePlanar.length;
    for (const x of s.mesh.positions) b.positions.push(x);
    for (const x of s.mesh.normals) b.normals.push(x);
    for (const x of s.mesh.indices) b.indices.push(x + v);
    for (const x of s.mesh.faceOfTriangle) b.faceOfTriangle.push(x + f);
    for (const x of s.mesh.facePlanar) b.facePlanar.push(x);
    b.edges.push(...s.edges);
  }
  return b.done();
}

/** The same solid with its normals averaged from the facets by area and rounded to 32 bits, as the STEP reader delivers it. */
export function asImported(s: Solid): Solid {
  const positions = Array.from(Float32Array.from(s.mesh.positions));
  const normals = positions.map(() => 0);
  const I = s.mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
    const [x, y] = [b, c].map((o) => [0, 1, 2].map((k) => positions[o + k] - positions[a + k]));
    const m = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    for (const o of [a, b, c]) for (let k = 0; k < 3; k++) normals[o + k] += m[k];
  }
  for (let i = 0; i < normals.length; i += 3) {
    const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    for (let k = 0; k < 3; k++) normals[i + k] /= l;
  }
  const edges = s.edges.map((e) => ({ ...e, points: Array.from(Float32Array.from(e.points)) }));
  return { mesh: { ...s.mesh, positions, normals }, edges };
}
