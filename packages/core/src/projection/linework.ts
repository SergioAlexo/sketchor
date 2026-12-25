import type { Entity } from "../entities";
import { newEntityId } from "../entities";
import type { Point } from "../geometry";

/**
 * Turns the visible and hidden pieces of a view into drawing entities, each
 * stretch of paper drawn once (DR-04). In any orthographic view most edges sit
 * on top of others (a box's top and bottom rectangle), and a dashed line under
 * a solid one both looks wrong and gets cut twice - so visible pieces are
 * merged first and hidden ones only keep what no visible piece covers.
 *
 * Lines that merely touch end to end stay separate: their shared point is a
 * real corner of the part. Pieces of one circle or ellipse do join up.
 */

type Span = [number, number];
const TAU = Math.PI * 2;

/** Sorted union; spans closer than `gap` join (a negative gap needs a real overlap). */
function union(spans: Span[], gap: number): Span[] {
  const out: Span[] = [];
  for (const s of spans.slice().sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + gap) last[1] = Math.max(last[1], s[1]);
    else out.push([s[0], s[1]]);
  }
  return out;
}

/** `from` minus `holes`, dropping leftovers no longer than `min`. */
function minus(from: Span[], holes: Span[], min: number): Span[] {
  let left = from;
  for (const h of holes) {
    left = left.flatMap(([a, b]): Span[] => (h[1] <= a || h[0] >= b ? [[a, b]] : [[a, h[0]], [h[1], b]]));
  }
  return left.filter(([a, b]) => b - a > min);
}

interface Line {
  x: number;
  y: number;
  dx: number;
  dy: number;
  len: number;
  hidden: boolean;
  dead?: boolean;
}

interface Conic {
  x: number;
  y: number;
  /** Major semi-axis; (r, 0) for a circle. */
  mx: number;
  my: number;
  ratio: number;
  spans: [Span[], Span[]];
}

interface Poly {
  pts: Point[];
  spans: [Span[], Span[]];
}

const ANGLE_BINS = 32;

export class Linework {
  private readonly lines: [Line[], Line[]] = [[], []];
  private readonly conics: Conic[] = [];
  private readonly conicAt = new Map<string, Conic[]>();
  private readonly polys: Poly[] = [];
  private readonly polyAt = new Map<string, Poly[]>();

  /** `tol`: pieces this close count as coincident. `min`: hidden leftovers shorter than this are noise. */
  constructor(private readonly tol: number, private readonly min: number, private readonly extent: number) {}

  line(ax: number, ay: number, bx: number, by: number, hidden: boolean): void {
    const len = Math.hypot(bx - ax, by - ay);
    if (!(len > this.tol)) return;
    this.lines[hidden ? 1 : 0].push({ x: ax, y: ay, dx: (bx - ax) / len, dy: (by - ay) / len, len, hidden });
  }

  /** A piece t0..t1 (counterclockwise) of `centre + major*cos t + ratio*perp(major)*sin t`. */
  conic(x: number, y: number, mx: number, my: number, ratio: number, t0: number, t1: number, hidden: boolean): void {
    const r = Math.hypot(mx, my);
    let c: Conic | undefined;
    let shift = 0;
    near(this.conicAt, x, y, this.tol * 4, (o) => {
      if (c || Math.hypot(o.x - x, o.y - y) > this.tol * 2 || Math.abs(Math.hypot(o.mx, o.my) - r) > this.tol * 2) return;
      if (Math.abs(o.ratio - ratio) * r > this.tol * 2) return;
      const same = Math.hypot(o.mx - mx, o.my - my), opposite = Math.hypot(o.mx + mx, o.my + my);
      if (Math.min(same, opposite) > this.tol * 4) return;
      c = o;
      shift = opposite < same ? Math.PI : 0;
    });
    if (!c) {
      c = { x, y, mx, my, ratio, spans: [[], []] };
      this.conics.push(c);
      put(this.conicAt, x, y, this.tol * 4, c);
    }
    const list = c.spans[hidden ? 1 : 0];
    if (t1 - t0 >= TAU - 1e-9) return void list.push([0, TAU]);
    const a = (((t0 + shift) % TAU) + TAU) % TAU;
    const b = a + (t1 - t0);
    if (b > TAU) list.push([a, TAU], [0, b - TAU]);
    else list.push([a, b]);
  }

  /** The stretch s0..s1 (in vertex numbers) of a free curve; the same chain drawn twice, either way round, counts as one. */
  poly(pts: Point[], s0: number, s1: number, hidden: boolean): void {
    const n = pts.length;
    let p: Poly | undefined;
    let flip = false;
    near(this.polyAt, pts[0].x + pts[n - 1].x, pts[0].y + pts[n - 1].y, this.tol * 4, (o) => {
      if (p || o.pts.length !== n) return;
      const same = (rev: boolean) => pts.every((q, i) => Math.hypot(q.x - o.pts[rev ? n - 1 - i : i].x, q.y - o.pts[rev ? n - 1 - i : i].y) <= this.tol);
      if (same(false)) p = o;
      else if (same(true)) (p = o), (flip = true);
    });
    if (!p) {
      p = { pts, spans: [[], []] };
      this.polys.push(p);
      put(this.polyAt, pts[0].x + pts[n - 1].x, pts[0].y + pts[n - 1].y, this.tol * 4, p);
    }
    p.spans[hidden ? 1 : 0].push(flip ? [n - 1 - s1, n - 1 - s0] : [s0, s1]);
  }

  result(visibleLayer?: string, hiddenLayer?: string): { visible: Entity[]; hidden: Entity[] } {
    const out: [Entity[], Entity[]] = [[], []];
    const bases = [visibleLayer ? { layer: visibleLayer } : {}, hiddenLayer ? { layer: hiddenLayer } : {}];

    // ---- lines ----
    const shown = this.mergeLines(this.lines[0]);
    const index = new LineIndex(this.extent, this.tol);
    for (const l of shown) index.add(l);
    const left: Line[] = [];
    for (const h of this.lines[1]) {
      const holes: Span[] = [];
      index.query(h, (o) => {
        const s = overlap(h, o, this.tol);
        if (s) holes.push(s);
      });
      for (const [a, b] of minus([[0, h.len]], holes, this.min)) left.push({ ...h, x: h.x + h.dx * a, y: h.y + h.dy * a, len: b - a });
    }
    [shown, this.mergeLines(left)].forEach((ls, i) => {
      for (const l of ls) out[i].push({ id: newEntityId(), type: "line", ...bases[i], a: { x: l.x, y: l.y }, b: { x: l.x + l.dx * l.len, y: l.y + l.dy * l.len } });
    });

    // ---- circles, arcs, ellipses ----
    for (const c of this.conics) {
      const r = Math.hypot(c.mx, c.my);
      const gap = (2 * this.tol) / r + 1e-9;
      const vis = union(c.spans[0], gap);
      const hid = minus(union(c.spans[1], gap), vis, this.min / r);
      [vis, hid].forEach((spans, i) => {
        if (spans.length > 1 && spans[0][0] <= gap && spans[spans.length - 1][1] >= TAU - gap) spans[0] = [spans.pop()![0] - TAU, spans[0][1]];
        for (const [a, b] of spans) {
          const full = b - a >= TAU - gap;
          const head = { id: newEntityId(), ...bases[i], center: { x: c.x, y: c.y } };
          if (c.ratio === 1) {
            if (full) out[i].push({ ...head, type: "circle", radius: r });
            else out[i].push({ ...head, type: "arc", radius: r, startAngle: a, endAngle: b, ccw: true });
          } else out[i].push({ ...head, type: "ellipse", majorAxis: { x: c.mx, y: c.my }, ratio: c.ratio, start: full ? 0 : a, end: full ? TAU : b });
        }
      });
    }

    // ---- free curves ----
    for (const p of this.polys) {
      const vis = union(p.spans[0], 1e-9);
      const hid = minus(union(p.spans[1], 1e-9), vis, 1e-9);
      [vis, hid].forEach((spans, i) => {
        for (const [a, b] of spans) {
          const pts = stretch(p.pts, a, b, this.tol);
          if (pts.length < 2) continue;
          const closed = pts.length > 3 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) <= this.tol;
          out[i].push({ id: newEntityId(), type: "polyline", ...bases[i], points: closed ? pts.slice(0, -1) : pts, closed });
        }
      });
    }
    return { visible: out[0], hidden: out[1] };
  }

  /** Absorbs every line that overlaps a longer collinear one. */
  private mergeLines(lines: Line[]): Line[] {
    const index = new LineIndex(this.extent, this.tol);
    const kept: Line[] = [];
    for (const first of lines.slice().sort((a, b) => b.len - a.len)) {
      let l = first;
      for (;;) {
        let hit: Line | undefined;
        index.query(l, (o) => {
          const s = hit ? null : overlap(o, l, this.tol);
          if (s && s[1] - s[0] > this.tol) hit = o;
        });
        if (!hit) {
          index.add(l);
          kept.push(l);
          break;
        }
        const o = hit;
        const t0 = (l.x - o.x) * o.dx + (l.y - o.y) * o.dy, t1 = t0 + l.len * (l.dx * o.dx + l.dy * o.dy);
        const lo = Math.min(0, t0, t1), hi = Math.max(o.len, t0, t1);
        if (lo >= -this.tol && hi <= o.len + this.tol) break; // already drawn
        o.dead = true;
        l = { ...o, dead: false, x: o.x + o.dx * lo, y: o.y + o.dy * lo, len: hi - lo };
      }
    }
    return kept.filter((l) => !l.dead);
  }
}

/** Where `o` lies on `l`, as a span of l's length, when the shorter one sits on the longer one's line. */
function overlap(l: Line, o: Line, tol: number): Span | null {
  const [long, short] = l.len >= o.len ? [l, o] : [o, l];
  const off = (x: number, y: number) => Math.abs((x - long.x) * long.dy - (y - long.y) * long.dx);
  if (off(short.x, short.y) > tol || off(short.x + short.dx * short.len, short.y + short.dy * short.len) > tol) return null;
  const a = (o.x - l.x) * l.dx + (o.y - l.y) * l.dy, b = a + o.len * (o.dx * l.dx + o.dy * l.dy);
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(l.len, Math.max(a, b));
  return hi > lo ? [lo, hi] : null;
}

/** Finds lines near a line and of about its direction. */
class LineIndex {
  private readonly cell: number;
  private readonly at = new Map<number, Line[]>();
  constructor(extent: number, private readonly tol: number) {
    this.cell = Math.max(extent / 256, tol * 64);
  }
  private static bin(l: Line): number {
    const a = Math.atan2(l.dy, l.dx);
    return Math.round(((a < 0 ? a + Math.PI : a) / Math.PI) * ANGLE_BINS) % ANGLE_BINS;
  }
  private cells(l: Line, fn: (key: number) => void): void {
    const m = this.tol * 2, c = this.cell;
    const xa = Math.min(l.x, l.x + l.dx * l.len), xb = Math.max(l.x, l.x + l.dx * l.len);
    const ya = Math.min(l.y, l.y + l.dy * l.len), yb = Math.max(l.y, l.y + l.dy * l.len);
    for (let x = Math.floor((xa - m) / c); x <= Math.floor((xb + m) / c); x++) {
      let y0 = ya, y1 = yb;
      if (Math.abs(l.dx) > 1e-9) {
        const p = l.y + ((Math.max(xa, x * c - m) - l.x) / l.dx) * l.dy, q = l.y + ((Math.min(xb, (x + 1) * c + m) - l.x) / l.dx) * l.dy;
        y0 = Math.max(ya, Math.min(p, q));
        y1 = Math.min(yb, Math.max(p, q));
      }
      for (let y = Math.floor((y0 - m) / c); y <= Math.floor((y1 + m) / c); y++) fn(((x + 4096) * 65536 + y + 4096) * ANGLE_BINS);
    }
  }
  add(l: Line): void {
    const bin = LineIndex.bin(l);
    this.cells(l, (k) => {
      const list = this.at.get(k + bin);
      if (list) list.push(l);
      else this.at.set(k + bin, [l]);
    });
  }
  query(l: Line, fn: (o: Line) => void): void {
    const bin = LineIndex.bin(l);
    const seen = new Set<Line>();
    this.cells(l, (k) => {
      for (let d = -1; d <= 1; d++) {
        for (const o of this.at.get(k + ((bin + d + ANGLE_BINS) % ANGLE_BINS)) ?? []) {
          if (o.dead || seen.has(o)) continue;
          seen.add(o);
          fn(o);
        }
      }
    });
  }
}

function put<T>(map: Map<string, T[]>, x: number, y: number, q: number, v: T): void {
  const k = `${Math.round(x / q)},${Math.round(y / q)}`;
  const list = map.get(k);
  if (list) list.push(v);
  else map.set(k, [v]);
}

function near<T>(map: Map<string, T[]>, x: number, y: number, q: number, fn: (v: T) => void): void {
  const i = Math.round(x / q), j = Math.round(y / q);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) map.get(`${i + a},${j + b}`)?.forEach(fn);
}

/** The part of a polyline between two vertex numbers, without repeated points. */
function stretch(pts: Point[], a: number, b: number, tol: number): Point[] {
  const at = (s: number): Point => {
    const i = Math.min(pts.length - 2, Math.max(0, Math.floor(s))), f = s - i;
    return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * f, y: pts[i].y + (pts[i + 1].y - pts[i].y) * f };
  };
  const all = [at(a), ...pts.slice(Math.floor(a) + 1, Math.ceil(b)), at(b)];
  return all.filter((p, i) => i === 0 || Math.hypot(p.x - all[i - 1].x, p.y - all[i - 1].y) > tol);
}
