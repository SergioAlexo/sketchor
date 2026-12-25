import type { Entity } from "../entities";
import { bulgeToArc, type Point } from "../geometry";
import { kindBounds, kindTessellate } from "../kinds/registry";
import { builtinLinetype, effectiveLtscale, screenDashPattern } from "../linetypes";
import type { Bounds } from "../dxf";
import type { DisplayList } from "./displayList";
import { PaintGrid } from "./paintGrid";
import type { View } from "./view";

/**
 * The bulk strokes of a drawing as flat buffers for a GPU stroke layer (README roadmap, rendering scale-up): pure
 * data, no WebGPU here. One instance is one straight segment or one arc of up to 60 degrees, in paint order, so a
 * single instanced draw keeps what paints over what.
 *
 * What the GPU cannot draw (text, hatches, images...) the 2D canvas does, so a frame is painted in stages: the GPU's
 * strokes of stage 0, the canvas's entities of stage 0, the GPU's of stage 1 over those, and so on
 * ({@link StrokeStage}). Outlines over a hatch are in stage 1. A drawing that would need more than {@link MAX_STAGES}
 * leaves the strokes on top to the canvas, and one with too little left for the GPU has no buffers at all.
 *
 * Positions are 32-bit integers around the drawing's middle. The shader subtracts the view's integer centre exactly
 * and only then goes to floats, so a drawing far from the origin does not shake.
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
/** Floats per style in {@link dashTable}: period, element count, then the running ends of dashes and gaps. */
export const DASH_WORDS = 16;
const MAX_DASHES = DASH_WORDS - 2;

/** Fewer GPU strokes than this and the canvas is as fast. */
export const GPU_MIN_ENTITIES = 3000;
/** Every stage costs a pass and a copy of the whole canvas. */
export const MAX_STAGES = 4;
const CHUNK = 2048;
/** Cells along the longer side of the drawing for telling what may touch what. */
const CELLS = 1024;
const UNITS = 2 ** 29;
/** How far past "the whole drawing fits a 1600 px window" tessellated curves stay smooth; closer in, the canvas draws. */
const CURVE_ZOOM = 16;

export interface StrokeChunk {
  first: number;
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** What the GPU paints, then what the canvas paints over it before the next stage. */
export interface StrokeStage {
  chunks: StrokeChunk[];
  /** Display-list indices, in paint order. */
  canvas: number[];
}

export interface StrokeBuffers {
  /** {@link STROKE_WORDS} words per instance. */
  data: Uint32Array<ArrayBuffer>;
  count: number;
  /** Per instance: the display-list index of its entity, and which of the entity's strokes it belongs to. */
  entity: Uint32Array;
  part: Uint32Array;
  /** World position = origin + integer * unit. */
  origin: Point;
  unit: number;
  /** Zoomed in further than this (CSS pixels per world unit) the buffers are too coarse: draw on the canvas. */
  maxScale: number;
  styles: { linetype: string; ltscale: number }[];
  stages: StrokeStage[];
  /** Per display-list index: its stage. */
  stageOf: Uint8Array;
}

/** Decides the stage of each entity, in paint order: never before the stage of anything earlier that it may touch. */
class Stager {
  /** 1 + stage, by who painted. */
  private readonly gpu = new PaintGrid(CELLS, CELLS);
  private readonly canvas = new PaintGrid(CELLS, CELLS);
  private readonly k: number;
  constructor(private readonly minX: number, private readonly minY: number, private readonly size: number) {
    this.k = CELLS / size;
  }

  private cells(b: Bounds): [number, number, number, number] {
    // Half a cell of margin: line width, and strokes that meet exactly at a cell's edge.
    return [(b.minX - this.minX) * this.k - 0.5, (b.minY - this.minY) * this.k - 0.5, (b.maxX - this.minX) * this.k + 0.5, (b.maxY - this.minY) * this.k + 0.5];
  }
  /** The GPU stage for a stroke, or -1 when it has to go to the canvas. */
  stroke(b: Bounds): number {
    const c = this.cells(b);
    const stage = Math.max(this.canvas.last(...c), this.gpu.last(...c) - 1, 0);
    if (stage >= MAX_STAGES) return -1;
    this.gpu.mark(...c, stage + 1);
    return stage;
  }
  /** The canvas stage for anything else; null bounds = it may be anywhere. */
  other(boxes: readonly Bounds[] | null): number {
    let stage = 0;
    if (!boxes) {
      stage = Math.max(this.gpu.lastAnywhere(), this.canvas.lastAnywhere(), 1) - 1;
      this.canvas.markAll(stage + 1);
      return stage;
    }
    for (const b of boxes) stage = Math.max(stage, this.gpu.last(...this.cells(b)) - 1, this.canvas.last(...this.cells(b)) - 1);
    for (const b of boxes) this.canvas.mark(...this.cells(b), stage + 1);
    return stage;
  }
  /** An infinite construction line: boxes along the part of it that crosses the drawing. */
  along(a: Point, b: Point): Bounds[] | null {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (!(Math.hypot(dx, dy) > 0) || !Number.isFinite(dx + dy)) return null;
    const steps = CELLS / 8;
    const step = this.size / steps;
    const steep = Math.abs(dy) > Math.abs(dx);
    const at = (v: number) => (steep ? a.x + ((v - a.y) / dy) * dx : a.y + ((v - a.x) / dx) * dy);
    const out: Bounds[] = [];
    for (let i = 0; i < steps; i++) {
      const v0 = (steep ? this.minY : this.minX) + i * step;
      const u0 = at(v0), u1 = at(v0 + step);
      const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
      out.push(steep ? { minX: lo, maxX: hi, minY: v0, maxY: v0 + step } : { minX: v0, maxX: v0 + step, minY: lo, maxY: hi });
    }
    return out;
  }
}

/**
 * Words: 0-1 position a (or arc centre), 2-3 position b (or the arc's start and end angle, floats, counterclockwise),
 * 4 tangent of half the turn at a (or the radius), 5 the same at b, 6 path length before the instance,
 * 7 flags and style, 8 the entity's size. 2-6 of an arc and 4-6, 8 are floats, the rest integers.
 */
class Writer {
  data = new Uint32Array(STROKE_WORDS * 4096);
  private f = new Float32Array(this.data.buffer);
  private i = new Int32Array(this.data.buffer);
  entity: number[] = [];
  part: number[] = [];
  count = 0;
  owner = 0;
  ownerPart = 0;
  size = 0;
  style = 0;
  first = true;

  constructor(private readonly origin: Point, private readonly unit: number) {}

  private next(flags: number, dist: number): number {
    const o = this.count * STROKE_WORDS;
    if (o + STROKE_WORDS > this.data.length) {
      const grown = new Uint32Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
      this.f = new Float32Array(grown.buffer);
      this.i = new Int32Array(grown.buffer);
    }
    this.count++;
    this.entity.push(this.owner);
    this.part.push(this.ownerPart);
    this.f[o + 6] = dist;
    this.data[o + 7] = flags | (this.first ? FLAG_FIRST : 0) | (this.style << STYLE_SHIFT);
    this.f[o + 8] = this.size;
    this.first = false;
    return o;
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

function writeStroke(w: Writer, e: Entity, tol: number): void {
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

function maxRadius(e: Entity, tol: number): number {
  if (e.type === "circle" || e.type === "arc") return e.radius;
  if (e.type !== "polyline" || !e.bulges) return 0;
  return e.points.reduce((m, a, k) => Math.max(m, arcOf(a, e.points[(k + 1) % e.points.length], e.bulges![k] ?? 0, tol)?.radius ?? 0), 0);
}

/** Null when the drawing is better off on the canvas: too few plain strokes, or too much of it interleaved with things only the canvas draws. */
export function buildStrokeBuffers(list: DisplayList, minEntities = GPU_MIN_ENTITIES): StrokeBuffers | null {
  return build(list, minEntities, false);
}

/** `staged` = there is something the canvas must draw even though every entity is a stroke (too many linetypes, a giant arc). */
function build(list: DisplayList, minEntities: number, staged: boolean): StrokeBuffers | null {
  const n = list.shown.length;
  const { bounds } = list;
  let plain = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    if (!list.strokes[i] || !Number.isFinite(bounds[i * 4] + bounds[i * 4 + 1] + bounds[i * 4 + 2] + bounds[i * 4 + 3])) continue;
    plain++;
    minX = Math.min(minX, bounds[i * 4]);
    minY = Math.min(minY, bounds[i * 4 + 1]);
    maxX = Math.max(maxX, bounds[i * 4 + 2]);
    maxY = Math.max(maxY, bounds[i * 4 + 3]);
  }
  const extent = Math.max(maxX - minX, maxY - minY);
  if (plain < minEntities || !(extent > 0) || !Number.isFinite(extent)) return null;

  const origin = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  // Arc centres may lie up to a radius outside, hence 4 times the half extent.
  const unit = (extent * 2) / UNITS;
  const curveScale = (CURVE_ZOOM * 1600) / extent;
  const tol = 0.1 / curveScale;
  // Nothing but strokes needs no stages; the grids are only made when something else turns up.
  const stager = !staged && list.strokes.every((x) => x) ? null : new Stager(minX, minY, extent);
  const writers: Writer[] = [];
  const canvas: number[][] = [];
  const stageOf = new Uint8Array(n);
  const styles: { linetype: string; ltscale: number }[] = [];
  const styleIds = new Map<string, number>();
  let radius = 0;
  let curves = false;
  let onGpu = 0;

  const styleOf = (linetype: string, ltscale: number): number => {
    const solid = builtinLinetype(linetype).pattern.length === 0;
    const key = solid ? "" : `${linetype}|${ltscale}`;
    let id = styleIds.get(key);
    if (id === undefined) {
      if (styles.length >= MAX_STYLES || builtinLinetype(linetype).pattern.length > MAX_DASHES / 2) return -1;
      id = styles.length;
      styles.push({ linetype, ltscale });
      styleIds.set(key, id);
    }
    return id;
  };

  for (let i = 0; i < n; i++) {
    const e = list.shown[i];
    const parts = list.strokes[i];
    const x0 = bounds[i * 4], y0 = bounds[i * 4 + 1], x1 = bounds[i * 4 + 2], y1 = bounds[i * 4 + 3];
    const linetypes = parts?.map((p) => styleOf(p === e ? list.linetype[i] : (p.linetype ?? list.linetype[i]), effectiveLtscale(list.drawingLtscale, p)));
    // An arc bigger than the whole drawing is left to the canvas: its radius would eat the precision of everything else.
    const radii = parts?.map((p) => maxRadius(p, tol));
    const able = !!parts && !!linetypes && !linetypes.includes(-1) && Number.isFinite(x0 + y0 + x1 + y1) && radii!.every((r) => r <= extent);
    if (!able && !stager) return build(list, minEntities, true);
    let stage = !able ? -1 : stager ? stager.stroke({ minX: x0, minY: y0, maxX: x1, maxY: y1 }) : 0;
    if (stage < 0) {
      if (e.type === "line" && e.infinite) stage = stager!.other(stager!.along(e.a, e.b));
      else {
        const b = kindBounds(e);
        // Text widths are estimates, and points and arrowheads have a size of their own on screen.
        const slack = b && !parts ? 0.2 * Math.max(b.maxX - b.minX, b.maxY - b.minY) + extent / 200 : 0;
        const known = b && Number.isFinite(b.minX + b.minY + b.maxX + b.maxY);
        stage = stager!.other(known ? [{ minX: b.minX - slack, minY: b.minY - slack, maxX: b.maxX + slack, maxY: b.maxY + slack }] : null);
      }
      stageOf[i] = stage;
      (canvas[stage] ??= []).push(i);
      continue;
    }
    onGpu++;
    stageOf[i] = stage;
    const w = (writers[stage] ??= new Writer(origin, unit));
    w.owner = i;
    w.size = Math.max(x1 - x0, y1 - y0);
    w.first = true;
    const before = w.count;
    parts!.forEach((p, k) => {
      w.ownerPart = k;
      w.style = linetypes![k];
      writeStroke(w, p, tol);
      radius = Math.max(radius, radii![k]);
      if (p.type === "ellipse" || p.type === "spline") curves = true;
    });
    // Something without length still shows as a speck.
    if (w.count === before) w.segment({ x: x0, y: y0 }, { x: x0, y: y0 }, 0, 0, 0, 0);
  }
  if (onGpu < minEntities || onGpu < n * 0.5) return null;

  const stageCount = Math.max(writers.length, canvas.length);
  const count = writers.reduce((m, w) => m + w.count, 0);
  const data = new Uint32Array(count * STROKE_WORDS);
  const entity = new Uint32Array(count);
  const part = new Uint32Array(count);
  const stages: StrokeStage[] = [];
  let from = 0;
  for (let s = 0; s < stageCount; s++) {
    const w: Writer | undefined = writers[s];
    const chunks: StrokeChunk[] = [];
    if (w) {
      data.set(w.data.subarray(0, w.count * STROKE_WORDS), from * STROKE_WORDS);
      entity.set(w.entity, from);
      part.set(w.part, from);
      for (let first = from; first < from + w.count; first += CHUNK) chunks.push(chunkOf(first, Math.min(CHUNK, from + w.count - first), entity, bounds));
      from += w.count;
    }
    stages.push({ chunks, canvas: canvas[s] ?? [] });
  }
  return {
    data,
    count,
    entity,
    part,
    origin,
    unit,
    // A tenth of a pixel from rounding, a 32-bit float's worth of arc radius, a tenth of a pixel of chord.
    maxScale: Math.min(0.1 / unit, radius > 0 ? 2e4 / radius : Infinity, curves ? curveScale : Infinity),
    styles,
    stages,
    stageOf,
  };
}

function chunkOf(first: number, count: number, entity: Uint32Array, bounds: Float64Array): StrokeChunk {
  const c: StrokeChunk = { first, count, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let k = first; k < first + count; k++) {
    const o = entity[k] * 4;
    if (bounds[o] < c.minX) c.minX = bounds[o];
    if (bounds[o + 1] < c.minY) c.minY = bounds[o + 1];
    if (bounds[o + 2] > c.maxX) c.maxX = bounds[o + 2];
    if (bounds[o + 3] > c.maxY) c.maxY = bounds[o + 3];
  }
  return c;
}

/** The dash patterns at this zoom, {@link DASH_WORDS} floats per style, in pixels: period (0 = solid), element count, running ends. */
export function dashTable(styles: StrokeBuffers["styles"], scale: number, pixelRatio = 1): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(1, styles.length) * DASH_WORDS);
  styles.forEach((s, k) => {
    let dash = screenDashPattern(builtinLinetype(s.linetype).pattern, s.ltscale, scale);
    // As setLineDash does with an odd count.
    if (dash.length % 2 === 1) dash = [...dash, ...dash];
    if (dash.length === 0 || dash.length > MAX_DASHES) return;
    let end = 0;
    dash.forEach((d, i) => (out[k * DASH_WORDS + 2 + i] = end += d * pixelRatio));
    out[k * DASH_WORDS] = end;
    out[k * DASH_WORDS + 1] = dash.length;
  });
  return out;
}

export interface GpuCamera {
  /** The integer position (see {@link StrokeBuffers.origin}) next to the middle of the canvas, and the pixel it is at. */
  cx: number;
  cy: number;
  px: number;
  py: number;
  /** Pixels per integer unit. */
  perUnit: number;
  /** Pixels per world unit. */
  perWorld: number;
}

/** The view for the shader. All the big numbers cancel here in doubles; what is left is small. */
export function gpuCamera(b: Pick<StrokeBuffers, "origin" | "unit">, view: View, width: number, height: number, pixelRatio = 1): GpuCamera {
  const near = (v: number) => Math.max(-UNITS, Math.min(UNITS, Math.round(v / b.unit)));
  const cx = near((width / 2 - view.ox) / view.scale - b.origin.x);
  const cy = near((view.oy - height / 2) / view.scale - b.origin.y);
  return {
    cx,
    cy,
    px: ((b.origin.x + cx * b.unit) * view.scale + view.ox) * pixelRatio,
    py: (view.oy - (b.origin.y + cy * b.unit) * view.scale) * pixelRatio,
    perUnit: b.unit * view.scale * pixelRatio,
    perWorld: view.scale * pixelRatio,
  };
}

/** The runs of instances to draw for a world rectangle: neighbouring visible chunks merged. */
export function visibleRuns(chunks: readonly StrokeChunk[], r: { minX: number; minY: number; maxX: number; maxY: number }): { first: number; count: number }[] {
  const out: { first: number; count: number }[] = [];
  for (const c of chunks) {
    if (c.maxX < r.minX || c.minX > r.maxX || c.maxY < r.minY || c.minY > r.maxY) continue;
    const last = out[out.length - 1];
    if (last && last.first + last.count === c.first) last.count += c.count;
    else out.push({ first: c.first, count: c.count });
  }
  return out;
}

/** A CSS hex colour and an alpha as RGBA8 in memory order (little endian), or null for other colour syntax. */
export function packHexColor(css: string, alpha = 1): number | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(css);
  if (!m) return null;
  const h = m[1].length < 6 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const v = (k: number) => parseInt(h.slice(k, k + 2), 16);
  const a = Math.round((h.length === 8 ? v(6) : 255) * alpha);
  return (v(0) | (v(2) << 8) | (v(4) << 16) | (a << 24)) >>> 0;
}
