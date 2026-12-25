import type { PatternFamily } from "../entities";
import type { Point } from "../geometry";

/**
 * "Draw a tile" pattern designer (H-06): lines drawn inside a W x H tile that
 * repeats along both axes become `.pat` line families. For each line the tile
 * lattice (i*W, j*H) is projected on the line's normal: the smallest positive
 * step is the family's perpendicular spacing and the along-line component of
 * the lattice vector that gives it is the stagger; the lattice vector parallel
 * to the line is the dash period. A direction that is not commensurate with the
 * tile (no lattice vector runs along it) cannot repeat, so it is reported.
 */

export interface TileSegment {
  a: Point;
  b: Point;
}

const SEARCH = 24;

export function tileToFamilies(width: number, height: number, segments: readonly TileSegment[]): { families: PatternFamily[]; issues: string[] } {
  const families: PatternFamily[] = [];
  const issues: string[] = [];
  if (!(width > 0) || !(height > 0)) return { families, issues: ["tile size must be positive"] };
  const scale = Math.max(width, height);
  const eps = 1e-9 * scale;
  segments.forEach((seg, k) => {
    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;
    const len = Math.hypot(dx, dy);
    if (!(len > eps)) {
      issues.push(`line ${k + 1} has no length`);
      return;
    }
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    let s = Infinity;
    let t = 0;
    let period = Infinity;
    for (let i = -SEARCH; i <= SEARCH; i++) {
      for (let j = -SEARCH; j <= SEARCH; j++) {
        if (i === 0 && j === 0) continue;
        const vx = i * width;
        const vy = j * height;
        const perp = nx * vx + ny * vy;
        const along = ux * vx + uy * vy;
        if (Math.abs(perp) <= eps * 100) {
          if (along > eps && along < period) period = along;
        } else if (perp > 0 && (perp < s - eps || (Math.abs(perp - s) <= eps && Math.abs(along) < Math.abs(t)))) {
          s = perp;
          t = along;
        }
      }
    }
    if (!Number.isFinite(period) || !Number.isFinite(s)) {
      issues.push(`line ${k + 1} does not repeat with the tile (its direction is not a lattice direction)`);
      return;
    }
    if (len > period + eps * 100) {
      issues.push(`line ${k + 1} is longer than its repeat (${+period.toFixed(6)}) — it is shortened`);
    }
    const drawn = Math.min(len, period);
    const tt = ((t % period) + period) % period;
    families.push({
      angle: (Math.atan2(dy, dx) * 180) / Math.PI,
      origin: { x: seg.a.x, y: seg.a.y },
      offset: { x: tt, y: s },
      dashes: drawn >= period - eps * 100 ? [] : [drawn, -(period - drawn)],
    });
  });
  return { families, issues };
}

// ---------------------------------------------------------------- tile canvas (H-06)

/** The designer's text form: one `x1,y1, x2,y2` line per segment; lines that are not four finite numbers are skipped. */
export function parseTileLines(text: string): TileSegment[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.split(/[\s,;]+/).filter(Boolean).map(Number))
    .filter((n) => n.length === 4 && n.every(Number.isFinite))
    .map((n) => ({ a: { x: n[0], y: n[1] }, b: { x: n[2], y: n[3] } }));
}

const num = (v: number): string => String(Math.round(v * 1e6) / 1e6);

/** The inverse of {@link parseTileLines}. */
export function formatTileLines(segments: readonly TileSegment[]): string {
  return segments.map((s) => `${num(s.a.x)},${num(s.a.y)}, ${num(s.b.x)},${num(s.b.y)}`).join("\n");
}

/**
 * Where a click in the tile lands: clamped to the tile, then pulled to an existing segment end within `reach`,
 * else to the grid (the tile split `divisions` ways in each direction, 12 by default so halves, thirds and
 * quarters are all on it). Lines drawn this way meet exactly and repeat cleanly.
 */
export function snapTilePoint(p: Point, width: number, height: number, segments: readonly TileSegment[] = [], opts: { divisions?: number; reach?: number } = {}): Point {
  const n = Math.max(1, Math.round(opts.divisions ?? 12));
  const reach = opts.reach ?? Math.min(width, height) / (2 * n);
  const c = { x: Math.min(width, Math.max(0, p.x)), y: Math.min(height, Math.max(0, p.y)) };
  let best: Point | null = null;
  let bestD = reach;
  for (const s of segments) {
    for (const q of [s.a, s.b]) {
      const d = Math.hypot(q.x - c.x, q.y - c.y);
      if (d <= bestD) {
        bestD = d;
        best = q;
      }
    }
  }
  if (best) return { x: best.x, y: best.y };
  const sx = width / n;
  const sy = height / n;
  return { x: Math.round(c.x / sx) * sx, y: Math.round(c.y / sy) * sy };
}

/** The index of the segment nearest `p` within `reach` (for removing it), or -1. */
export function nearestTileSegment(p: Point, segments: readonly TileSegment[], reach: number): number {
  let best = -1;
  let bestD = reach;
  segments.forEach((s, i) => {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const l = dx * dx + dy * dy;
    const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l));
    const d = Math.hypot(p.x - (s.a.x + t * dx), p.y - (s.a.y + t * dy));
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}
