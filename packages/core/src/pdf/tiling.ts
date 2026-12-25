/**
 * PDF tiling patterns as hatches. A cell of straight lines repeated on a lattice is exactly what a hatch pattern is:
 * each segment runs along some lattice direction, so the copies fall into families of parallel dashed lines. Whatever
 * is not (shapes, curves, several colours) is reduced to the average colour of the cell.
 */
import type { Entity, PatternFamily } from "../entities";
import { paintedPolygons } from "../hatch/loops";
import { decodePng, dataUrlBytes } from "../image/codec";
import type { Rgb } from "../eps/color";
import type { Point } from "../geometry";

const MAX_SEGMENTS = 400;
/** Lattice directions tried per segment: a line that closes on itself only after more cells than this is not a hatch line. */
const REACH = 12;

type Vec = readonly [number, number];

/** The straight segments of a cell, or null when something in it is no straight stroke. */
function segmentsOf(es: readonly Entity[]): { a: Point; b: Point }[] | null {
  const out: { a: Point; b: Point }[] = [];
  for (const e of es) {
    if (e.type === "line") out.push({ a: e.a, b: e.b });
    else if (e.type === "polyline" && !e.fill && !e.bulges?.some((v) => v)) {
      const n = e.points.length;
      for (let i = 0; i + 1 < n + (e.closed ? 1 : 0); i++) out.push({ a: e.points[i]!, b: e.points[(i + 1) % n]! });
    } else return null;
    if (out.length > MAX_SEGMENTS) return null;
  }
  return out.filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) > 1e-6);
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : Math.abs(a));

/** The hatch line families that draw `es` repeated by the lattice `u`, `v` (all in drawing units), or null. */
export function latticeFamilies(es: readonly Entity[], u: Vec, v: Vec): PatternFamily[] | null {
  const segs = segmentsOf(es);
  const area = Math.abs(u[0] * v[1] - u[1] * v[0]);
  if (!segs?.length || !(area > 1e-9)) return null;
  const tol = Math.sqrt(area) * 1e-3;
  interface Line { dir: Vec; period: number; step: Vec; d: number; runs: [number, number][] }
  const lines: Line[] = [];
  for (const { a, b } of segs) {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let dir: Vec = [(b.x - a.x) / len, (b.y - a.y) / len];
    // One sense per direction, so that lines drawn both ways meet in one family.
    if (dir[1] < -1e-9 || (Math.abs(dir[1]) <= 1e-9 && dir[0] < 0)) dir = [-dir[0], -dir[1]];
    let found: { i: number; j: number; period: number } | null = null;
    for (let i = -REACH; i <= REACH; i++) {
      for (let j = -REACH; j <= REACH; j++) {
        if (gcd(i, j) !== 1) continue;
        const p: Vec = [i * u[0] + j * v[0], i * u[1] + j * v[1]];
        const along = p[0] * dir[0] + p[1] * dir[1];
        if (along > 0 && Math.abs(p[0] * dir[1] - p[1] * dir[0]) < tol && (!found || along < found.period)) found = { i, j, period: along };
      }
    }
    if (!found) return null;
    const { period } = found;
    const spacing = area / period;
    // The lattice vector to the next parallel line: k, l with i*l - j*k = 1 (they exist, i and j share no factor).
    let step: Vec | null = null;
    for (let k = -REACH; k <= REACH && !step; k++) {
      for (let l = -REACH; l <= REACH && !step; l++) {
        if (Math.abs(found.i * l - found.j * k) !== 1) continue;
        const q: Vec = [k * u[0] + l * v[0], k * u[1] + l * v[1]];
        const x = q[0] * dir[0] + q[1] * dir[1];
        const y = -q[0] * dir[1] + q[1] * dir[0];
        step = y > 0 ? [x, y] : [-x, -y];
      }
    }
    if (!step) return null;
    // Where the segment sits once moved to the line nearest the origin.
    const d = -a.x * dir[1] + a.y * dir[0];
    const row = Math.floor(d / spacing + 1e-3);
    const from = Math.min(a.x * dir[0] + a.y * dir[1], b.x * dir[0] + b.y * dir[1]) - row * step[0];
    const at = d - row * spacing;
    let line = lines.find((q) => Math.abs(q.dir[0] - dir[0]) + Math.abs(q.dir[1] - dir[1]) < 1e-4 && Math.abs(q.d - at) < tol);
    if (!line) {
      line = { dir, period, step, d: at, runs: [] };
      lines.push(line);
    }
    line.runs.push([from, from + len]);
  }
  return lines.map((l) => {
    const P = l.period;
    const angle = (Math.atan2(l.dir[1], l.dir[0]) * 180) / Math.PI;
    const family = (s: number, dashes: number[]): PatternFamily => ({ angle, origin: { x: l.dir[0] * s - l.dir[1] * l.d, y: l.dir[1] * s + l.dir[0] * l.d }, offset: { x: l.step[0], y: l.step[1] }, dashes });
    // Pieces of one line, possibly from neighbouring cells, joined around the period.
    const cut = l.runs
      .flatMap(([s, e]) => {
        if (e - s >= P - tol) return [[0, P]] as [number, number][];
        const s0 = s - Math.floor(s / P) * P;
        const e0 = s0 + e - s;
        return (e0 > P ? [[s0, P], [0, e0 - P]] : [[s0, e0]]) as [number, number][];
      })
      .sort((p, q) => p[0] - q[0]);
    const runs: [number, number][] = [];
    for (const [s, e] of cut) {
      const prev = runs[runs.length - 1];
      if (prev && s <= prev[1] + tol) prev[1] = Math.max(prev[1], e);
      else runs.push([s, e]);
    }
    if (runs.length > 1 && runs[0]![0] < tol && runs[runs.length - 1]![1] > P - tol) {
      runs[0]![0] = runs.pop()![0] - P;
      runs.sort((p, q) => p[0] - q[0]);
    }
    if (runs.length === 1 && runs[0]![1] - runs[0]![0] >= P - 2 * tol) return family(0, []);
    return family(runs[0]![0], runs.flatMap(([s, e], i) => [e - s, -((i + 1 < runs.length ? runs[i + 1]![0] : runs[0]![0] + P) - e)]));
  });
}

const ringArea = (r: readonly Point[]): number => Math.abs(r.reduce((s, p, i) => s + p.x * r[(i + 1) % r.length]!.y - r[(i + 1) % r.length]!.x * p.y, 0)) / 2;

/** Covered area of an entity and the colour that covers it. */
function coverage(e: Entity): { area: number; color: Rgb } {
  const rgb = (css: string | undefined): Rgb => {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(css ?? "");
    return m ? [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255] : [0, 0, 0];
  };
  if (e.type === "hatch") {
    // Even-odd: a ring inside another takes away. Nesting depth decides, and the largest ring is outside.
    const areas = paintedPolygons(e).map(ringArea).sort((p, q) => q - p);
    const area = areas.length > 1 ? Math.max(areas[0]! - areas.slice(1).reduce((s, a) => s + a, 0), areas[0]! * 0.25) : (areas[0] ?? 0);
    return { area, color: rgb(e.paint.kind === "solid" ? e.paint.color : e.paint.kind === "gradient" ? e.paint.colors[0] : e.color) };
  }
  if (e.type === "image") {
    const src = dataUrlBytes(e.dataUrl);
    const im = src?.mime === "image/png" ? decodePng(src.bytes) : null;
    if (!im) return { area: e.width * e.height, color: [0.5, 0.5, 0.5] };
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < im.rgba.length; i += 4) {
      const a = im.rgba[i + 3]! / 255;
      for (let k = 0; k < 3; k++) sum[k]! += (im.rgba[i + k]! / 255) * a;
      sum[3]! += a;
    }
    const a = sum[3]! || 1;
    return { area: (e.width * e.height * sum[3]!) / (im.width * im.height), color: [sum[0]! / a, sum[1]! / a, sum[2]! / a] };
  }
  const filled = "fill" in e && e.fill ? rgb(e.fill) : null;
  if (e.type === "circle" && filled) return { area: Math.PI * e.radius * e.radius, color: filled };
  if (e.type === "polyline") {
    if (filled) return { area: ringArea(e.points), color: filled };
    const len = e.points.reduce((s, p, i) => s + (i ? Math.hypot(p.x - e.points[i - 1]!.x, p.y - e.points[i - 1]!.y) : 0), 0);
    return { area: len * (e.lineweight ?? 0.1), color: rgb(e.color) };
  }
  return { area: 0, color: rgb("color" in e ? e.color : undefined) };
}

/** The average colour of a cell of area `cell` on white paper, painted in order. */
export function cellAverage(es: readonly Entity[], cell: number): Rgb {
  let c: Rgb = [1, 1, 1];
  for (const e of es) {
    const { area, color } = coverage(e);
    const t = Math.min(1, area / cell) || 0;
    c = [0, 1, 2].map((k) => c[k]! * (1 - t) + color[k]! * t) as Rgb;
  }
  return c;
}

/** The colour of a fill that covers the whole cell first (the paper of the pattern), with what is left. */
export function cellBackground(es: readonly Entity[], cell: number): { background?: string; rest: readonly Entity[] } {
  const first = es[0];
  if (es.length < 2 || !first || first.type !== "polyline" || !first.fill || coverage(first).area < cell * 0.999) return { rest: es };
  return { background: first.fill, rest: es.slice(1) };
}
