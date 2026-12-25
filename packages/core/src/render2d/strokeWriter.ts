import type { Bounds } from "../dxf";
import type { Entity } from "../entities";
import { bulgeToArc, type Point } from "../geometry";
import { kindTessellate } from "../kinds/registry";

/**
 * Turns strokes into the instances of the GPU stroke layer (see strokeBuffers.ts): a straight segment or an arc of up
 * to 60 degrees each, plus the few extra shapes hatches need (hatchStrokes.ts).
 */

/** 32-bit words per instance; the layout is documented at {@link Writer} and repeated in the shader. */
export const STROKE_WORDS = 9;
export const FLAG_ARC = 1;
/** The end is shared with a neighbour (no butt end to antialias there). */
export const FLAG_JOIN_A = 2;
export const FLAG_JOIN_B = 4;
/** First instance of its entity: the one that draws the speck when the whole entity is under SPECK_PX (cull.ts). */
export const FLAG_FIRST = 8;
/** An arc whose path runs clockwise (its dashes count from the far end). */
export const FLAG_CLOCKWISE = 16;
/** A joined end of an arc: rounded, because its neighbour is not a smooth continuation. */
export const FLAG_ROUND = 32;
/** With {@link FLAG_ROUND}: this end is a cut inside the arc after all, not the round one. */
export const FLAG_INNER_A = 64;
export const FLAG_INNER_B = 128;
export const STYLE_SHIFT = 8;
export const MAX_STYLES = 256;
/** A line of a hatch pattern: thinner, always solid, and gone (word 4 = the smallest gap, world units) once the pattern is drawn as a tint. */
export const FLAG_PATTERN = 1 << 16;
/** A filled area: positions are the corners of a box, word 6 is where its record is in {@link StrokeGeometry.edges}. */
export const FLAG_AREA = 1 << 17;
/** A dot of a hatch pattern at a; word 4 as for a pattern line. */
export const FLAG_DOT = 1 << 18;
/** The lower / upper side of an area's box is the shape's own, not a cut to the next box. */
export const FLAG_AREA_BOTTOM = 1 << 19;
export const FLAG_AREA_TOP = 1 << 20;
/** A pattern whose lines come closer than this many CSS pixels is drawn as a tint (as `drawHatchEntity` does). */
export const TINT_BELOW_PX = 2.5;

/** Instances per culled piece. */
const CHUNK = 2048;

/** Instances that follow each other in one stage, with the box they are in. */
export interface StrokeChunk extends Bounds {
  /** Within the block's geometry. */
  first: number;
  count: number;
  stage: number;
  /** Below this zoom (CSS pixels per world unit) nothing in it shows. */
  minScale: number;
}

/** The instances of some consecutive entities, stage by stage and in paint order inside a stage. Never changed once made. */
export interface StrokeGeometry {
  /** {@link STROKE_WORDS} words per instance. */
  data: Uint32Array<ArrayBuffer>;
  count: number;
  /** Per instance: its entity, counted from the block's first, and which of the entity's strokes it belongs to. */
  entity: Uint32Array;
  part: Uint32Array;
  chunks: StrokeChunk[];
  /** Records of filled areas, four words per entry; word 6 of an area instance counts from this block's first. */
  edges: Int32Array<ArrayBuffer>;
  /** The instances with {@link FLAG_AREA}. */
  areas: number[];
  /** Zoomed in further than this the geometry is too coarse. */
  maxScale: number;
}

/**
 * Words: 0-1 position a (or arc centre), 2-3 position b (or the arc's start and end angle, floats, counterclockwise),
 * 4 tangent of half the turn at a (or the radius), 5 the same at b, 6 path length before the instance,
 * 7 flags and style, 8 the entity's size. 2-6 of an arc and 4-6, 8 are floats, the rest integers.
 * Hatch shapes: see the flags above.
 */
export class Writer {
  private data = new Uint32Array(STROKE_WORDS * 4096);
  private f = new Float32Array(this.data.buffer);
  private i = new Int32Array(this.data.buffer);
  private entity: number[] = [];
  private part: number[] = [];
  private chunks: StrokeChunk[] = [];
  private areas: number[] = [];
  readonly edges: number[] = [];
  count = 0;
  owner = 0;
  ownerPart = 0;
  size = 0;
  style = 0;
  first = true;
  stage = 0;
  /** Where the next instances are, and the zoom below which they do not show. */
  box: Bounds = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  minScale = 0;
  maxScale = Infinity;
  private fresh = true;

  constructor(private readonly origin: Point, private readonly unit: number) {}

  /** What was written since the last call. */
  take(): StrokeGeometry {
    const out: StrokeGeometry = {
      data: this.data.slice(0, this.count * STROKE_WORDS),
      count: this.count,
      entity: Uint32Array.from(this.entity),
      part: Uint32Array.from(this.part),
      chunks: this.chunks,
      edges: Int32Array.from(this.edges),
      areas: this.areas,
      maxScale: this.maxScale,
    };
    this.entity.length = this.part.length = this.edges.length = this.count = 0;
    this.chunks = [];
    this.areas = [];
    this.maxScale = Infinity;
    this.fresh = true;
    return out;
  }

  /** The next instance starts a new chunk. */
  cut(): void {
    this.fresh = true;
  }

  private next(flags: number, dist: number): number {
    const o = this.count * STROKE_WORDS;
    if (o + STROKE_WORDS > this.data.length) {
      const grown = new Uint32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
      this.f = new Float32Array(grown.buffer);
      this.i = new Int32Array(grown.buffer);
    }
    const b = this.box;
    let c = this.chunks[this.chunks.length - 1];
    if (this.fresh || c.count >= CHUNK || c.stage !== this.stage) {
      this.chunks.push((c = { stage: this.stage, first: this.count, count: 0, minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY, minScale: this.minScale }));
      this.fresh = false;
    }
    c.count++;
    if (b.minX < c.minX) c.minX = b.minX;
    if (b.minY < c.minY) c.minY = b.minY;
    if (b.maxX > c.maxX) c.maxX = b.maxX;
    if (b.maxY > c.maxY) c.maxY = b.maxY;
    if (this.minScale < c.minScale) c.minScale = this.minScale;
    this.count++;
    this.entity.push(this.owner);
    this.part.push(this.ownerPart);
    this.f[o + 6] = dist;
    this.data[o + 7] = flags | (this.first ? FLAG_FIRST : 0) | (this.style << STYLE_SHIFT);
    this.f[o + 8] = this.size;
    this.first = false;
    return o;
  }
  /** A world position in the buffers' integers. */
  toUnits(p: Point): [number, number] {
    return [Math.round((p.x - this.origin.x) / this.unit), Math.round((p.y - this.origin.y) / this.unit)];
  }
  private put(o: number, p: Point): void {
    this.i[o] = Math.round((p.x - this.origin.x) / this.unit);
    this.i[o + 1] = Math.round((p.y - this.origin.y) / this.unit);
  }
  segment(a: Point, b: Point, flags: number, tanA: number, tanB: number, dist: number): void {
    if (!Number.isFinite(a.x + a.y + b.x + b.y)) return;
    const o = this.next(flags, dist);
    this.put(o, a);
    this.put(o + 2, b);
    this.f[o + 4] = tanA;
    this.f[o + 5] = tanB;
  }
  /** A filled box in the buffers' integers, its record at `record` in {@link edges}. */
  area(minX: number, minY: number, maxX: number, maxY: number, flags: number, record: number): void {
    this.areas.push(this.count);
    const o = this.next(FLAG_AREA | flags, record);
    this.i[o] = minX;
    this.i[o + 1] = minY;
    this.i[o + 2] = maxX;
    this.i[o + 3] = maxY;
    this.f[o + 4] = this.f[o + 5] = 0;
  }
  /** From `start` through `sweep` (signed, radians); `flags` name the path's ends, not the angles'. */
  arc(center: Point, radius: number, start: number, sweep: number, flags: number, dist: number): void {
    if (!Number.isFinite(center.x + center.y + radius + start + sweep)) return;
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 3) - 1e-9));
    const cw = sweep < 0;
    const angle = (k: number) => start + (sweep * k) / n;
    for (let k = 0; k < n; k++) {
      const joinStart = k > 0 ? FLAG_JOIN_A : flags & FLAG_JOIN_A;
      const joinEnd = k < n - 1 ? FLAG_JOIN_B : flags & FLAG_JOIN_B;
      // Only the path's own ends are round; between two pieces of one arc the cut is exact.
      const round = (k === 0 && joinStart) || (k === n - 1 && joinEnd) ? flags & FLAG_ROUND : 0;
      const inner = round && n > 1 ? (k === 0 ? FLAG_INNER_B : k === n - 1 ? FLAG_INNER_A : 0) : 0;
      const o = this.next(FLAG_ARC | joinStart | joinEnd | round | inner | (cw ? FLAG_CLOCKWISE : 0), dist + (Math.abs(sweep) * radius * k) / n);
      this.put(o, center);
      this.f[o + 2] = angle(k);
      this.f[o + 3] = angle(k + 1);
      this.f[o + 4] = radius;
      this.f[o + 5] = 0;
    }
  }
}

const TAU = Math.PI * 2;
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

/** Tangent of half the turn from direction `u` to `v` (unit vectors), or null for a turn too sharp to mitre. */
function halfTan(ux: number, uy: number, vx: number, vy: number): number | null {
  const cos = ux * vx + uy * vy;
  // A canvas mitres up to 10 line widths; past ~115 degrees a round end is as good at a 1.5 px line.
  return cos < -0.42 ? null : (ux * vy - uy * vx) / (1 + cos);
}

/** A run of straight segments; corners are mitred so neighbours meet without overlapping (or gapping). */
function writeRun(w: Writer, run: readonly Point[], closed: boolean): void {
  const pts: Point[] = [];
  for (const p of run) if (pts.length === 0 || !same(pts[pts.length - 1], p)) pts.push(p);
  if (closed && pts.length > 1 && same(pts[0], pts[pts.length - 1])) pts.pop();
  if (pts.length < 2) return;
  const n = pts.length;
  const segments = closed && n > 2 ? n : n - 1;
  const loop = segments === n;
  const dir = Array.from({ length: segments }, (_, k) => {
    const a = pts[k], b = pts[(k + 1) % n];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l, l };
  });
  let dist = 0;
  for (let k = 0; k < segments; k++) {
    const prev = k > 0 ? dir[k - 1] : loop ? dir[segments - 1] : null;
    const next = k < segments - 1 ? dir[k + 1] : loop ? dir[0] : null;
    const ta = prev ? halfTan(prev.x, prev.y, dir[k].x, dir[k].y) : 0;
    const tb = next ? halfTan(dir[k].x, dir[k].y, next.x, next.y) : 0;
    // NaN tells the shader to round that end.
    w.segment(pts[k], pts[(k + 1) % n], (prev ? FLAG_JOIN_A : 0) | (next ? FLAG_JOIN_B : 0), ta ?? NaN, tb ?? NaN, dist);
    dist += dir[k].l;
  }
}

/** The arc of a bulged segment, or null where it is straight to within `tol` (a nearly flat bulge has a radius of kilometres). */
function arcOf(a: Point, b: Point, bulge: number, tol: number): ReturnType<typeof bulgeToArc> {
  return (Math.abs(bulge) * Math.hypot(b.x - a.x, b.y - a.y)) / 2 < tol ? null : bulgeToArc(a, b, bulge);
}

export function writeStroke(w: Writer, e: Entity, tol: number): void {
  switch (e.type) {
    case "line":
      if (!same(e.a, e.b)) w.segment(e.a, e.b, 0, 0, 0, 0);
      return;
    case "circle":
      // The canvas starts at three o'clock and goes clockwise on screen; dashes have to agree.
      w.arc(e.center, e.radius, 0, -TAU, FLAG_JOIN_A | FLAG_JOIN_B, 0);
      return;
    case "arc": {
      let sweep = e.ccw ? e.endAngle - e.startAngle : e.startAngle - e.endAngle;
      if (sweep >= TAU) sweep = TAU;
      else sweep = ((sweep % TAU) + TAU) % TAU;
      if (sweep > 0) w.arc(e.center, e.radius, e.startAngle % TAU, e.ccw ? sweep : -sweep, 0, 0);
      return;
    }
    case "polyline": {
      if (!e.bulges?.some((b) => b)) {
        writeRun(w, e.points, !!e.closed);
        return;
      }
      const n = e.points.length;
      const last = e.closed ? n : n - 1;
      let dist = 0;
      for (let k = 0; k < last; k++) {
        const a = e.points[k], b = e.points[(k + 1) % n];
        const flags = (k > 0 || e.closed ? FLAG_JOIN_A : 0) | (k < last - 1 || e.closed ? FLAG_JOIN_B : 0);
        const arc = arcOf(a, b, e.bulges[k] ?? 0, tol);
        if (arc) {
          const sweep = 4 * Math.atan(e.bulges[k]!);
          w.arc(arc.center, arc.radius, arc.startAngle, sweep, flags | FLAG_ROUND, dist);
          dist += Math.abs(sweep) * arc.radius;
        } else if (!same(a, b)) {
          w.segment(a, b, flags, NaN, NaN, dist);
          dist += Math.hypot(b.x - a.x, b.y - a.y);
        }
      }
      return;
    }
    default:
      for (const run of kindTessellate(e, tol)) writeRun(w, run, run.length > 3 && same(run[0], run[run.length - 1]));
  }
}

export function maxRadius(e: Entity, tol: number): number {
  if (e.type === "circle" || e.type === "arc") return e.radius;
  if (e.type !== "polyline" || !e.bulges) return 0;
  return e.points.reduce((m, a, k) => Math.max(m, arcOf(a, e.points[(k + 1) % e.points.length], e.bulges![k] ?? 0, tol)?.radius ?? 0), 0);
}
