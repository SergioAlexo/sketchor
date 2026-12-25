import type { Bounds } from "../dxf";
import type { Entity } from "../entities";
import { bulgeToArc } from "../geometry";
import { kindBounds, kindTessellate } from "../kinds/registry";
import { builtinLinetype, screenDashPattern } from "../linetypes";
import type { View } from "./view";

/**
 * Batched stroking of plain geometry. One `stroke()` per entity is what a big drawing spends its time on, so
 * entities that look the same (colour, width, dashes, alpha) share a path. Paint order is kept: see {@link StrokeBatcher}.
 */

/** The kinds that are one stroke in one style and nothing else (no text, no fill of their own, no nested parts). */
export function isPlainStroke(e: Entity): boolean {
  switch (e.type) {
    case "line":
      return !e.infinite;
    case "circle":
    case "arc":
    case "polyline":
    case "ellipse":
    case "spline":
      return true;
    default:
      return false;
  }
}

/**
 * Adds one entity's outline to the current path in screen pixels. `first` = the path is still empty: a circle or arc
 * then goes in without a `moveTo`, because Chromium has a much faster way to stroke a path that is just one arc.
 */
export function traceStroke(ctx: CanvasRenderingContext2D | Path2D, view: View, e: Entity, first = true): void {
  const s = view.scale, ox = view.ox, oy = view.oy;
  switch (e.type) {
    case "line":
      ctx.moveTo(e.a.x * s + ox, oy - e.a.y * s);
      ctx.lineTo(e.b.x * s + ox, oy - e.b.y * s);
      return;
    case "circle": {
      const x = e.center.x * s + ox, y = oy - e.center.y * s, r = e.radius * s;
      if (!first) ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
      return;
    }
    case "arc": {
      // World angles increase CCW in a Y-up plane; screen Y is flipped, so angles negate and the canvas's own
      // "counterclockwise" flag then matches our ccw.
      const x = e.center.x * s + ox, y = oy - e.center.y * s, r = e.radius * s;
      if (!first) ctx.moveTo(x + r * Math.cos(e.startAngle), y - r * Math.sin(e.startAngle));
      ctx.arc(x, y, r, -e.startAngle, -e.endAngle, e.ccw);
      return;
    }
    case "polyline": {
      const pts = e.points, n = pts.length;
      if (n < 2) return;
      ctx.moveTo(pts[0].x * s + ox, oy - pts[0].y * s);
      const last = e.closed ? n : n - 1;
      for (let i = 0; i < last; i++) {
        const b = pts[(i + 1) % n];
        const bulge = e.bulges?.[i] ?? 0;
        const arc = bulge ? bulgeToArc(pts[i], b, bulge) : null;
        if (arc) ctx.arc(arc.center.x * s + ox, oy - arc.center.y * s, arc.radius * s, -arc.startAngle, -arc.endAngle, arc.ccw);
        else ctx.lineTo(b.x * s + ox, oy - b.y * s);
      }
      if (e.closed) ctx.closePath();
      return;
    }
    default:
      // To a tenth of a pixel (half a pixel shows as corners on a big ellipse).
      for (const run of kindTessellate(e, 0.1 / s)) {
        for (let i = 0; i < run.length; i++) {
          if (i === 0) ctx.moveTo(run[i].x * s + ox, oy - run[i].y * s);
          else ctx.lineTo(run[i].x * s + ox, oy - run[i].y * s);
        }
      }
  }
}

const boundsCache = new WeakMap<Entity, Bounds>();

/**
 * A plain stroke's bounds, remembered per entity object: they depend on nothing but the entity (which is replaced,
 * never changed), and working out an arc's or a spline's extremes for every entity of a big drawing on every frame
 * took longer than drawing what is on screen.
 */
export function plainStrokeBounds(e: Entity): Bounds | null {
  const hit = boundsCache.get(e);
  if (hit) return hit;
  const b = kindBounds(e);
  if (b) boundsCache.set(e, b);
  return b;
}

/** How a stroke looks. Two entities with equal styles may share a path. */
export interface StrokeStyle {
  color: string;
  lineWidth: number;
  linetype: string | undefined;
  /** The entity's effective linetype scale (LTSCALE times its own). */
  ltscale: number;
  alpha: number;
}

/** Paths longer than this many entities get slower to rasterise again, shorter ones waste stroke calls (measured: apps/web/bench-render.html). */
const MAX_BATCH = 128;
/** A path of fewer entities than this is slower than stroking them one by one, where a lone line or arc takes a shortcut. */
const MIN_BATCH = 8;
/** Sides of the cells used to tell whether two things on screen can touch: small ones for small things, or a zoomed-out drawing has hundreds of entities per cell. */
const FINE_PX = 8;
const COARSE = 8;
/** An entity over more fine cells than this is tracked in the coarse ones. */
const BIG_CELLS = 64;

interface Batch {
  style: StrokeStyle;
  entities: Entity[];
}

/**
 * Collects a frame back to front and draws it with as few strokes as paint order allows.
 *
 * An entity joins the open batch of its style unless something it might touch on screen was put in a later batch;
 * then it starts a new one. "Might touch" is decided on a grid of the canvas: each cell remembers the last
 * step drawn into it. So wherever two things overlap, the one that comes later in the drawing still ends up on top,
 * while thousands of entities of alternating colours that lie side by side become a handful of strokes.
 */
export class StrokeBatcher {
  private readonly steps: (Batch | (() => void))[] = [];
  private readonly styles = new Map<string, number>();
  private readonly open: number[] = [];
  private readonly openStyle: StrokeStyle[] = [];
  private lastStyle: StrokeStyle | null = null;
  private lastStyleId = -1;
  private readonly cols: number;
  private readonly rows: number;
  private readonly coarseCols: number;
  /** Per fine cell: 1 + index of the last step that put something small there. */
  private readonly fine: Int32Array;
  /** Per coarse cell: 1 + index of the last step that put something big there, and that put anything there. */
  private readonly big: Int32Array;
  private readonly any: Int32Array;
  /** 1 + index of the last step that may have painted anywhere (bounds unknown). */
  private barrier = 0;

  constructor(
    private readonly ctx: CanvasRenderingContext2D,
    private readonly view: View,
    width: number,
    height: number,
  ) {
    this.cols = Math.max(1, Math.ceil(width / FINE_PX));
    this.rows = Math.max(1, Math.ceil(height / FINE_PX));
    this.coarseCols = Math.ceil(this.cols / COARSE);
    this.fine = new Int32Array(this.cols * this.rows);
    this.big = new Int32Array(this.coarseCols * Math.ceil(this.rows / COARSE));
    this.any = new Int32Array(this.big.length);
  }

  /** A plain stroke ({@link isPlainStroke}); numbers are its world bounds. */
  stroke(e: Entity, minX: number, minY: number, maxX: number, maxY: number, style: StrokeStyle): void {
    const id = this.styleId(style);
    const pad = style.lineWidth + 1;
    const need = this.touch(minX, minY, maxX, maxY, pad, 0);
    let at = this.open[id];
    if (at === undefined || at + 1 < need || (this.steps[at] as Batch).entities.length >= MAX_BATCH) {
      at = this.steps.length;
      this.steps.push({ style: this.openStyle[id], entities: [] });
      this.open[id] = at;
    }
    (this.steps[at] as Batch).entities.push(e);
    this.touch(minX, minY, maxX, maxY, pad, at + 1);
  }

  /** Anything else, drawn by `draw` in its turn. Without bounds it separates everything before it from everything after. */
  other(bounds: Bounds | null, draw: () => void): void {
    this.steps.push(draw);
    const at = this.steps.length;
    if (!bounds) {
      this.barrier = at;
      return;
    }
    // Text widths are estimates and points, arrowheads and handles have a fixed screen size: leave room for both.
    const slack = 10 + 0.2 * Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * this.view.scale;
    this.touch(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY, slack, at);
  }

  /** Draws everything collected. */
  flush(): void {
    const { ctx, view } = this;
    const alpha = ctx.globalAlpha;
    for (const step of this.steps) {
      if (typeof step === "function") {
        ctx.globalAlpha = alpha;
        step();
        continue;
      }
      const { style, entities } = step;
      ctx.globalAlpha = alpha * style.alpha;
      ctx.strokeStyle = style.color;
      ctx.lineWidth = style.lineWidth;
      const dash = screenDashPattern(builtinLinetype(style.linetype).pattern, style.ltscale, view.scale);
      ctx.setLineDash(dash);
      const alone = entities.length < MIN_BATCH;
      if (!alone) ctx.beginPath();
      for (let i = 0; i < entities.length; i++) {
        if (alone) ctx.beginPath();
        traceStroke(ctx, view, entities[i], alone || i === 0);
        if (alone) ctx.stroke();
      }
      if (!alone) ctx.stroke();
      if (dash.length > 0) ctx.setLineDash([]);
    }
    ctx.globalAlpha = alpha;
    this.steps.length = 0;
  }

  private styleId(s: StrokeStyle): number {
    const l = this.lastStyle;
    if (l && (l === s || (l.color === s.color && l.lineWidth === s.lineWidth && l.linetype === s.linetype && l.ltscale === s.ltscale && l.alpha === s.alpha))) return this.lastStyleId;
    const key = `${s.color}|${s.lineWidth}|${s.linetype ?? ""}|${s.ltscale}|${s.alpha}`;
    let id = this.styles.get(key);
    if (id === undefined) {
      id = this.openStyle.length;
      this.styles.set(key, id);
      this.openStyle.push({ ...s });
    }
    this.lastStyle = this.openStyle[id];
    return (this.lastStyleId = id);
  }

  /** The latest step in the cells of a world box (`mark` 0), or marks them all as painted by step `mark` - 1. */
  private touch(minX: number, minY: number, maxX: number, maxY: number, padPx: number, mark: number): number {
    const { scale, ox, oy } = this.view;
    // Off the canvas counts as its edge cells: nothing there shows, but the clamped index must stay valid.
    const c0 = clamp(Math.floor((minX * scale + ox - padPx) / FINE_PX), this.cols - 1);
    const c1 = clamp(Math.floor((maxX * scale + ox + padPx) / FINE_PX), this.cols - 1);
    const r0 = clamp(Math.floor((oy - maxY * scale - padPx) / FINE_PX), this.rows - 1);
    const r1 = clamp(Math.floor((oy - minY * scale + padPx) / FINE_PX), this.rows - 1);
    const k0 = Math.floor(c0 / COARSE), k1 = Math.floor(c1 / COARSE);
    const q0 = Math.floor(r0 / COARSE), q1 = Math.floor(r1 / COARSE);
    const isBig = (c1 - c0 + 1) * (r1 - r0 + 1) > BIG_CELLS;
    let last = this.barrier;
    for (let r = q0; r <= q1; r++) {
      for (let i = r * this.coarseCols + k0; i <= r * this.coarseCols + k1; i++) {
        if (mark > 0) {
          this.any[i] = mark;
          if (isBig) this.big[i] = mark;
        } else {
          const v = isBig ? this.any[i] : this.big[i];
          if (v > last) last = v;
        }
      }
    }
    if (isBig) return last;
    for (let r = r0; r <= r1; r++) {
      for (let i = r * this.cols + c0; i <= r * this.cols + c1; i++) {
        if (mark > 0) this.fine[i] = mark;
        else if (this.fine[i] > last) last = this.fine[i];
      }
    }
    return last;
  }
}

const clamp = (v: number, max: number) => (v < 0 ? 0 : v > max ? max : v);
