/**
 * E-01/E-05: the 2D half of `<sketchor-view>` — a DXF/SVG/EPS/PDF drawing
 * drawn by core's shared Canvas 2D renderer (`render2d`, the same code as
 * the app's viewport), with the embed's motion on top. Its own lazy chunk:
 * a page showing only drawings never downloads three.js.
 *
 * The idle look is the fitted drawing. Play eases in a slow "float" drift
 * and a lean toward the pointer; `motion="draw"` first draws every line along
 * its length, in the drawing's own order. While floating, the drawing is a bitmap
 * redrawn under a transform each frame, so a big file costs one render, not
 * one per frame (one bitmap per depth when its layers part: `parallaxPlanes`). Full view draws the vectors live and adds pan (drag), zoom
 * (wheel, at the cursor), fit (double-click), point-to-point measuring with
 * object snap (click, click) and layer toggles (E-06).
 *
 * What is drawn is a list of passes (core `render2d/sheet.ts`): model space is
 * one, a paper-space sheet (E-02 `layout`) one per viewport plus the paper.
 */
import { SketchDocument } from "../../core/src/document";
import { withBlocks } from "../../core/src/blocks/context";
import { withDimHost } from "../../core/src/dimensions/context";
import type { Bounds } from "../../core/src/dxf";
import { inDrawOrder } from "../../core/src/drawOrder";
import { layerOf, type Entity } from "../../core/src/entities";
import type { Point } from "../../core/src/geometry";
import { SHEET_SET_KEY } from "../../core/src/layouts/fields";
import { LAYOUTS_TABLE, paperSizeMm } from "../../core/src/layouts/types";
import { modelToPaper, pointInViewport } from "../../core/src/layouts/viewport";
import {
  drawEntityTraced,
  drawPasses,
  entitiesBounds,
  fitToBounds,
  passOptions,
  screenToWorld,
  sheetPasses,
  withPass,
  worldToScreen,
  zoomAt,
  type DrawEntitiesOptions,
  type DrawEnv,
  type ScenePass,
  type View,
} from "../../core/src/render2d/index";
import { buildSnapIndex, FIRST_POINT_PROMPT, measurePoints, nearestSnap, type Snap, type SnapIndex } from "./measure2d";
import { atRest, spring, stepSpring, type Spring } from "./motion";
import { floatPose, parallaxPlanes, planeShift, tiltTransform, traceProgress, traceWindow } from "./motion2d";
import type { Drawing2D } from "./parse2d";
import type { Measurement } from "./three/measure";

// The element reads the layer list through this chunk, so the entry script stays free of core code.
export { layerList } from "./measure2d";

export type Motion2D = "float" | "draw" | "none";

export interface Stage2DOptions {
  /** CSS colour, or null for a transparent canvas over the host page. */
  background: string | null;
  /** Default entity colour (theme `canvas.entity`): white on dark, black on light, as ACI 7 is. */
  ink: string;
  /** Measure line, picked points and snap markers. */
  accent: string;
  reducedMotion: boolean;
  motion: Motion2D;
  /** E-02 `fit-padding`: margin around the fitted drawing, a fraction of the smaller side (default 0.08). */
  fitPadding?: number;
}

/** Fraction of the canvas kept clear around the fitted drawing. */
const FIT_PADDING = 0.08;
/** Stroke width in CSS px, as the app draws. */
const LINE_WIDTH = 1.5;
/** Past this many entities "draw" is skipped (tracing thousands of lines every frame would stutter). */
const DRAW_MAX_ENTITIES = 20_000;
/** A press that moves less than this (CSS px) is a click — a measure pick — rather than a pan. */
const CLICK_SLOP = 4;
/** How close (CSS px) the pointer has to be to a snap point to take it. */
const SNAP_PX = 10;
/** A second click this soon and this close to the first is a double-click (fit), not a second point. */
const DOUBLE_MS = 400;
const DOUBLE_PX = 6;

export class Stage2D {
  readonly kind = "2d" as const;
  /** E-06: the full-view readout changed (null = nothing measured). */
  onMeasure: ((m: Measurement | null) => void) | null = null;

  private ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private drawing: Drawing2D | null = null;
  /** E-02: the sheet shown (null = model space) and what it, or the model, is drawn from. */
  private layout: string | null = null;
  private passes: ScenePass[] = [];
  /** The sheet's paper in mm, or null in model space. */
  private paper: { w: number; h: number } | null = null;
  private host = new SketchDocument();
  private env: DrawEnv;
  private images = new Map<string, HTMLImageElement | null>();

  /** The fitted view, and in full view the user's pan/zoom on top of it. */
  private fitted: View = { scale: 1, ox: 0, oy: 0 };
  private userView: View | null = null;
  /** The fitted drawing as a bitmap at device resolution; null = redraw it. */
  private bitmap: HTMLCanvasElement | null = null;
  /** The same by depth, back to front, for the parallax; one entry when the drawing has only one depth. */
  private planes: HTMLCanvasElement[] | null = null;
  /** Full view: the drawing as last rendered, so moving the pointer only repaints the measure overlay. */
  private live: { canvas: HTMLCanvasElement; view: View } | null = null;
  /** "draw": what the pen has to do, and the lines it has finished as a bitmap. */
  private trace: { items: { pass: ScenePass; entity: Entity }[]; canvas: HTMLCanvasElement; done: number } | null = null;
  /** Layers the full view has switched off. */
  private hidden: ReadonlySet<string> = new Set();
  /** Built on the first pointer move in full view. */
  private snaps: SnapIndex | null = null;
  /** Measure: no point, the first, or both. */
  private picks: Point[] = [];
  private hover: { world: Point; snap: Snap | null } | null = null;
  private lastClick: { t: number; x: number; y: number; before: Point[] } | null = null;

  private intensity: Spring = spring(0, 36);
  /** How much of the parallax is on: it eases in once "draw" has finished, which paints everything at one depth. */
  private parallax: Spring = spring(0, 12);
  private tiltX: Spring = spring(0, 30);
  private tiltY: Spring = spring(0, 30);
  private playing = false;
  private interactive = false;
  private visible = true;
  private raf = 0;
  private last = 0;
  private clock = 0;
  /** Seconds into "draw", or null when the drawing is shown whole. */
  private drawT: number | null = null;
  private drawn = false;
  private dirty = true;
  private drag: { x: number; y: number; view: View; moved: boolean } | null = null;

  constructor(private canvas: HTMLCanvasElement, private opts: Stage2DOptions) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("this browser cannot draw a 2D canvas");
    this.ctx = ctx;
    this.env = {
      ink: opts.ink,
      bg: opts.background ?? "#ffffff",
      textStyle: (name) => this.host.getRecord("textStyles", name),
      image: (url) => this.image(url),
    };
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onUp);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("dblclick", this.onDblClick);
  }

  /* ------------------------------- stage API ------------------------------- */

  setColors(background: string | null, ink?: string, accent?: string): void {
    this.opts = { ...this.opts, background, ink: ink ?? this.opts.ink, accent: accent ?? this.opts.accent };
    this.env = { ...this.env, ink: this.opts.ink, bg: background ?? "#ffffff" };
    this.invalidate();
    this.wake();
  }

  /** E-02: a new `fit-padding`; the fitted view moves, a user's pan/zoom in full view is kept. */
  setFitPadding(p: number): void {
    this.opts = { ...this.opts, fitPadding: p };
    this.refit();
    this.wake();
  }

  /** E-06: layers not drawn (and not snapped to). */
  setHiddenLayers(names: Iterable<string>): void {
    this.hidden = new Set(names);
    this.invalidate();
    if (this.hover) this.hover = this.hoverAt(worldToScreen(this.currentView(), this.hover.world));
    this.wake();
  }

  setDrawing(d: Drawing2D, layout: string | null = null): void {
    this.drawing = d;
    // Inserts and texts resolve their blocks / styles by name against a document (B-07, D-01).
    this.host = new SketchDocument();
    for (const s of d.textStyles) this.host._putRecord("textStyles", s);
    for (const s of d.dimStyles ?? []) this.host._putRecord("dimStyles", s);
    for (const b of d.blocks) this.host._putRecord("blocks", b);
    if (d.sheets) {
      // L-04: a title block's fields (sheet number, scale, project...) read the sheets, their viewports and the sheet set.
      for (const l of d.sheets.layouts) this.host._putRecord(LAYOUTS_TABLE, l);
      for (const p of d.sheets.params) this.host._putRecord("params", p);
      if (d.sheets.sheetSet) this.host._patchSettings({ [SHEET_SET_KEY]: d.sheets.sheetSet });
      for (const e of d.sheets.entities) if (e.type === "viewport") this.host._put(e);
    }
    this.hidden = new Set();
    this.setLayout(layout);
  }

  /** E-02: shows sheet `name`, or model space for null (or a sheet the drawing doesn't have). */
  setLayout(name: string | null): void {
    const d = this.drawing;
    if (!d) return;
    const record = name === null ? undefined : d.sheets?.layouts.find((l) => l.name === name);
    this.layout = record?.name ?? null;
    this.paper = record ? paperSizeMm(record.paper) : null;
    this.passes = record
      ? this.inDrawing(() => sheetPasses(record.name, d.entities, d.sheets!.entities, { annoAllVisible: d.sheets!.annoAllVisible }))
      : [{ entities: inDrawOrder(d.entities), viewport: null }];
    this.drawn = false;
    this.drawT = null;
    this.snaps = null;
    this.picks = [];
    this.lastClick = null;
    this.hover = null;
    this.fit();
  }

  /** The sheet on show, or null for model space. */
  currentLayout(): string | null {
    return this.layout;
  }

  /** Everything on show, each object once however many windows it is seen through (the layer list counts these). */
  shownEntities(): Entity[] {
    if (this.passes.length === 1) return this.passes[0].entities.slice();
    const model = new Map<string, Entity>();
    const paper: Entity[] = [];
    for (const p of this.passes) {
      if (p.viewport) for (const e of p.entities) model.set(e.id, e);
      else paper.push(...p.entities);
    }
    return [...model.values(), ...paper];
  }

  fit(): void {
    this.userView = null;
    this.refit();
    this.wake();
  }

  reset(): void {
    this.intensity.x = this.intensity.v = 0;
    this.parallax.x = this.parallax.v = 0;
    this.drawT = null;
    this.fit();
  }

  resize(width: number, height: number): void {
    if (width < 2 || height < 2) return;
    this.width = width;
    this.height = height;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    this.refit();
    // Setting the size clears the canvas; paint now, so an off-screen element (no frames running) isn't left blank.
    this.paint();
    this.wake();
  }

  setPlaying(on: boolean): void {
    this.playing = on;
    // As in 3D, reduced motion only stops autoplay (the element) and the pointer lean (setPointer); an explicit play still moves.
    this.intensity.target = on ? 1 : 0;
    // "draw" plays once, the first time the drawing is played.
    if (on && !this.drawn && this.opts.motion === "draw" && this.passes.reduce((n, p) => n + p.entities.length, 0) <= DRAW_MAX_ENTITIES) this.drawT = 0;
    this.drawn = this.drawn || on;
    this.wake();
  }

  setInteractive(full: boolean): void {
    this.interactive = full;
    this.drag = null;
    this.hover = null;
    if (!full) {
      this.userView = null;
      this.clearSelection();
    }
    this.wake();
  }

  /** Drops the measurement; false when there was none (the element then closes full view on Esc). */
  clearSelection(): boolean {
    if (this.picks.length === 0) return false;
    this.picks = [];
    this.lastClick = null;
    this.onMeasure?.(null);
    this.wake();
    return true;
  }

  /** The measured points, in drawing units (tests read them). */
  measuredPoints(): Point[] {
    return this.picks.map((p) => ({ ...p }));
  }

  /** Pointer position over the element, -1…1 each way; null when it leaves. */
  setPointer(p: { x: number; y: number } | null): void {
    if (this.opts.reducedMotion) return;
    this.tiltX.target = p ? p.x : 0;
    this.tiltY.target = p ? p.y : 0;
    this.wake();
  }

  setVisible(on: boolean): void {
    this.visible = on;
    if (on) this.wake();
  }

  /** A still frame, for the idle look before play. */
  renderOnce(): void {
    this.paint();
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("pointercancel", this.onUp);
    this.canvas.removeEventListener("pointerleave", this.onLeave);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.canvas.removeEventListener("dblclick", this.onDblClick);
    this.canvas.style.transform = "";
    this.invalidate();
    this.snaps = null;
    this.images.clear();
  }

  /** The view the drawing is shown in right now (tests and the demo page read it). */
  currentView(): View {
    return this.userView ?? this.fitted;
  }

  /* -------------------------------- drawing -------------------------------- */

  /** Runs `fn` with the drawing's blocks and styles in reach; without them an insert is a "missing block" marker and a dimension takes the default style. */
  private inDrawing<T>(fn: () => T): T {
    return withBlocks(this.host, () => withDimHost(this.host, fn));
  }

  /** What to frame: the drawing, or the sheet's paper (with what is drawn on it when that is somewhere else entirely). */
  private extent(): Bounds | null {
    const own = this.passes.find((p) => !p.viewport)?.entities ?? [];
    const bb = this.inDrawing(() => entitiesBounds(own));
    if (!this.paper) return bb;
    const { w, h } = this.paper;
    const sheet = { minX: 0, minY: 0, maxX: w, maxY: h };
    if (!bb) return sheet;
    const cx = (bb.minX + bb.maxX) / 2;
    const cy = (bb.minY + bb.maxY) / 2;
    if (cx >= 0 && cx <= w && cy >= 0 && cy <= h) return sheet;
    return { minX: Math.min(0, bb.minX), minY: Math.min(0, bb.minY), maxX: Math.max(w, bb.maxX), maxY: Math.max(h, bb.maxY) };
  }

  private refit(): void {
    const bb = this.extent();
    if (!bb || this.width < 2) return;
    this.fitted = fitToBounds(bb, this.width, this.height, (this.opts.fitPadding ?? FIT_PADDING) * 2);
    this.invalidate();
  }

  /** Forget every rendered bitmap (colours, layers, size or an image changed). */
  private invalidate(): void {
    this.bitmap = null;
    this.planes = null;
    this.live = null;
    this.trace = null;
  }

  private image(url: string): CanvasImageSource | null {
    if (this.images.has(url)) return this.images.get(url) ?? null;
    this.images.set(url, null);
    const img = new Image();
    img.onload = () => {
      this.images.set(url, img);
      this.invalidate();
      this.wake();
    };
    img.src = url;
    return null;
  }

  private drawOptions(): DrawEntitiesOptions {
    return { width: this.width, height: this.height, env: this.env, hiddenLayers: this.hidden, lineWidth: LINE_WIDTH };
  }

  /** The sheet of paper under a layout: a faint wash of the ink with an edge, so it reads on any theme and over a transparent page. */
  private drawPaper(ctx: CanvasRenderingContext2D, view: View): void {
    if (!this.paper) return;
    const a = worldToScreen(view, { x: 0, y: this.paper.h });
    const w = this.paper.w * view.scale;
    const h = this.paper.h * view.scale;
    ctx.save();
    ctx.fillStyle = ctx.strokeStyle = this.opts.ink;
    ctx.globalAlpha = 0.05;
    ctx.fillRect(a.x, a.y, w, h);
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 1;
    ctx.strokeRect(a.x, a.y, w, h);
    ctx.restore();
  }

  /** The drawing on show in `view`, onto `ctx` (already scaled to CSS pixels). */
  private drawInto(ctx: CanvasRenderingContext2D, view: View): void {
    this.drawPaper(ctx, view);
    this.inDrawing(() => drawPasses(ctx, this.passes, view, this.drawOptions()));
  }

  private blankCanvas(reuse?: HTMLCanvasElement): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const c = reuse && reuse.width === this.canvas.width && reuse.height === this.canvas.height ? reuse : document.createElement("canvas");
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const ctx = c.getContext("2d")!;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    return { canvas: c, ctx };
  }

  /** E-05: one frame of "draw" in the fitted view: finished lines from a bitmap, the ones under the pen traced to where they have got. `place` sets the float transform for a scale. */
  private paintTrace(ctx: CanvasRenderingContext2D, place: (scale: number) => void): void {
    if (!this.trace) {
      const items = this.passes.flatMap((pass) => pass.entities.filter((e) => !this.hidden.has(layerOf(e))).map((entity) => ({ pass, entity })));
      const { canvas, ctx: g } = this.blankCanvas();
      this.drawPaper(g, this.fitted);
      this.trace = { items, canvas, done: 0 };
    }
    const tr = this.trace;
    const now = traceWindow(this.drawT!, tr.items.length);
    const opts = this.drawOptions();
    const run = (g: CanvasRenderingContext2D, from: number, to: number, progress: (i: number) => number): void => {
      for (let i = from; i < to; ) {
        const pass = tr.items[i].pass;
        const o = passOptions(pass, opts);
        withPass(g, pass, this.fitted, opts, (v) => {
          for (; i < to && tr.items[i].pass === pass; i++) {
            const e = tr.items[i].entity;
            drawEntityTraced(g, v, e, (o.colorOf ? o.colorOf(e) : e.color) ?? this.env.ink, LINE_WIDTH, this.env, progress(i), o.linetypeOf ? o.linetypeOf(e) : e.linetype);
          }
        });
      }
    };
    this.inDrawing(() => {
      if (now.done > tr.done) {
        run(tr.canvas.getContext("2d")!, tr.done, now.done, () => 1);
        tr.done = now.done;
      }
      place(1);
      ctx.drawImage(tr.canvas, 0, 0);
      place(this.dpr);
      run(ctx, now.done, now.started, (i) => traceProgress(this.drawT!, i, tr.items.length));
    });
    if (now.done >= tr.items.length) {
      this.drawT = null;
      this.trace = null;
    }
  }

  /** The drawing in `view` on a transparent canvas the size of the stage, at device resolution. */
  private renderBitmap(view: View, reuse?: HTMLCanvasElement): HTMLCanvasElement {
    const { canvas, ctx } = this.blankCanvas(reuse);
    this.drawInto(ctx, view);
    return canvas;
  }

  private fittedBitmap(): HTMLCanvasElement {
    return (this.bitmap ??= this.renderBitmap(this.fitted));
  }

  /** E-05: the fitted drawing split into depths by layer. A sheet stays whole: its paper, border and windows are one thing. */
  private depthBitmaps(): HTMLCanvasElement[] {
    if (this.planes) return this.planes;
    const covers = (e: Entity) => !!e.fill || e.type === "hatch" || e.type === "image" || e.type === "insert" || e.type === "mtext";
    const pass = this.passes[0];
    const depth = this.layout === null && pass ? parallaxPlanes(pass.entities.filter((e) => !this.hidden.has(layerOf(e))).map((e) => ({ layer: layerOf(e), opaque: covers(e) }))) : new Map<string, number>();
    const count = Math.max(0, ...depth.values()) + 1;
    if (count === 1) return (this.planes = [this.fittedBitmap()]);
    return (this.planes = Array.from({ length: count }, (_, i) => {
      const { canvas, ctx } = this.blankCanvas();
      const entities = pass.entities.filter((e) => depth.get(layerOf(e)) === i);
      this.inDrawing(() => drawPasses(ctx, [{ ...pass, entities }], this.fitted, this.drawOptions()));
      return canvas;
    }));
  }

  private liveBitmap(): HTMLCanvasElement {
    const v = this.currentView();
    const l = this.live;
    if (l && l.view.scale === v.scale && l.view.ox === v.ox && l.view.oy === v.oy && l.canvas.width === this.canvas.width && l.canvas.height === this.canvas.height) return l.canvas;
    this.live = { canvas: this.renderBitmap(v, l?.canvas), view: { ...v } };
    return this.live.canvas;
  }

  private clear(): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.opts.background === null) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    else {
      ctx.fillStyle = this.opts.background;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  private paint(): void {
    if (!this.drawing || this.width < 2) return;
    const ctx = this.ctx;
    this.clear();
    if (this.interactive || this.userView) {
      // Full view: the vectors at the current pan/zoom (crisp at any zoom), the measure overlay on top.
      ctx.drawImage(this.liveBitmap(), 0, 0);
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      if (this.interactive) this.drawOverlay(ctx);
      this.canvas.style.transform = "";
      return;
    }
    const k = Math.max(0, this.intensity.x);
    const pose = floatPose(this.clock, k);
    const cx = this.width / 2;
    const cy = this.height / 2;
    // translate(centre + drift) · rotate · scale · translate(-centre), in device pixels.
    const cos = Math.cos(pose.rot) * pose.zoom;
    const sin = Math.sin(pose.rot) * pose.zoom;
    const tx = cx + pose.dx * this.width - (cos * cx - sin * cy);
    const ty = cy + pose.dy * this.height - (sin * cx + cos * cy);
    const d = this.dpr;
    const place = (scale: number): void => ctx.setTransform(cos * scale, sin * scale, -sin * scale, cos * scale, tx * d, ty * d);
    if (this.drawT !== null) this.paintTrace(ctx, place);
    else {
      place(1);
      const amount = k * Math.max(0, this.parallax.x);
      const planes = amount > 1e-3 ? this.depthBitmaps() : [this.fittedBitmap()];
      const side = Math.min(this.canvas.width, this.canvas.height);
      planes.forEach((plane, i) => {
        const s = planeShift(i, planes.length, pose, { x: this.tiltX.x, y: this.tiltY.x }, amount);
        ctx.drawImage(plane, s.x * side, s.y * side);
      });
    }
    this.canvas.style.transform = k > 1e-3 ? tiltTransform(this.tiltX.x * k, this.tiltY.x * k) : "";
  }

  /** The measure line (rubber band while the second point is pending), picked points and the snap marker under the pointer. */
  private drawOverlay(ctx: CanvasRenderingContext2D): void {
    const v = this.currentView();
    const S = (p: Point) => worldToScreen(v, p);
    const hoverPt = this.hover ? (this.hover.snap?.point ?? this.hover.world) : null;
    const a = this.picks[0];
    const b = this.picks[1] ?? (a ? hoverPt : null);
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = this.opts.accent;
    ctx.lineWidth = 1.5;
    ctx.lineCap = "round";
    if (a && b) {
      const sa = S(a);
      const sb = S(b);
      ctx.setLineDash(this.picks.length < 2 ? [6, 4] : []);
      ctx.beginPath();
      ctx.moveTo(sa.x, sa.y);
      ctx.lineTo(sb.x, sb.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const p of this.picks) {
      const s = S(p);
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    const snap = this.hover?.snap;
    if (snap) {
      const s = S(snap.point);
      const r = 6;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      // The app's object-snap glyphs: square end, triangle mid, circle centre, diamond quadrant, cross node.
      if (snap.kind === "endpoint") ctx.rect(s.x - r, s.y - r, r * 2, r * 2);
      else if (snap.kind === "midpoint") {
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x + r, s.y + r * 0.8);
        ctx.lineTo(s.x - r, s.y + r * 0.8);
        ctx.closePath();
      } else if (snap.kind === "center") ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      else if (snap.kind === "quadrant") {
        ctx.moveTo(s.x, s.y - r);
        ctx.lineTo(s.x + r, s.y);
        ctx.lineTo(s.x, s.y + r);
        ctx.lineTo(s.x - r, s.y);
        ctx.closePath();
      } else {
        ctx.moveTo(s.x - r, s.y - r);
        ctx.lineTo(s.x + r, s.y + r);
        ctx.moveTo(s.x + r, s.y - r);
        ctx.lineTo(s.x - r, s.y + r);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  /** What the pointer at canvas position `p` would pick: the nearest visible snap point within reach, else the bare point. */
  private hoverAt(p: Point): { world: Point; snap: Snap | null } {
    const v = this.currentView();
    this.snaps ??= this.inDrawing(() => {
      const own = this.passes.find((q) => !q.viewport)?.entities ?? [];
      const windows = this.passes.flatMap(({ entities, viewport: vp }) =>
        vp ? [{ entities, place: (m: Point) => { const q = modelToPaper(vp, m); return pointInViewport(vp, q) ? q : null; } }] : [],
      );
      return buildSnapIndex(own, windows);
    });
    return { world: screenToWorld(v, p), snap: nearestSnap(this.snaps, screenToWorld(v, p), SNAP_PX / v.scale, this.hidden) };
  }

  /** Two points seen through one window measure the model behind it, not millimetres of paper. */
  private measure(a: Point, b: Point): Measurement {
    let perUnit = 1;
    for (const { viewport: vp } of this.passes) if (vp && pointInViewport(vp, a) && pointInViewport(vp, b)) perUnit = 1 / vp.scale;
    return measurePoints(a, b, perUnit);
  }

  private emitMeasure(): void {
    const [a, b] = this.picks;
    const hoverPt = this.hover ? (this.hover.snap?.point ?? this.hover.world) : null;
    if (!a) this.onMeasure?.(null);
    else if (b) this.onMeasure?.(this.measure(a, b));
    else this.onMeasure?.(hoverPt ? this.measure(a, hoverPt) : FIRST_POINT_PROMPT);
  }

  /** A click in full view: the first point, the second, or (after two) a new first. */
  private pick(p: Point): void {
    const now = performance.now();
    const lc = this.lastClick;
    if (lc && now - lc.t < DOUBLE_MS && Math.hypot(p.x - lc.x, p.y - lc.y) < DOUBLE_PX) {
      // The second click of a double-click (which fits): take back the first click's point instead of measuring nothing.
      this.picks = lc.before;
      this.lastClick = null;
    } else {
      const h = this.hoverAt(p);
      const pt = h.snap?.point ?? h.world;
      this.lastClick = { t: now, x: p.x, y: p.y, before: this.picks };
      this.picks = this.picks.length === 1 ? [this.picks[0], pt] : [pt];
      this.hover = h;
    }
    this.emitMeasure();
    this.wake();
  }

  /* --------------------------------- loop ---------------------------------- */

  private wake(): void {
    this.dirty = true;
    if (this.raf || !this.visible) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(now: number): void {
    this.raf = 0;
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;
    this.parallax.target = this.playing && this.drawT === null && !this.opts.reducedMotion ? 1 : 0;
    stepSpring(this.intensity, dt);
    stepSpring(this.parallax, dt);
    stepSpring(this.tiltX, dt);
    stepSpring(this.tiltY, dt);
    const k = Math.max(0, this.intensity.x);
    // The drift's clock only runs while there is drift, so pausing glides to rest and play resumes from there.
    this.clock += dt * Math.min(1, k * 4);
    if (this.drawT !== null) this.drawT += dt;
    this.paint();
    this.dirty = false;
    const moving = !this.interactive && (k > 1e-3 || !atRest(this.intensity) || this.drawT !== null || !atRest(this.tiltX) || !atRest(this.tiltY));
    if (this.visible && (moving || this.dirty)) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /* ------------------------------ interaction ------------------------------ */

  private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent): void => {
    if (!this.interactive || e.button > 0) return;
    const p = this.local(e);
    this.drag = { x: p.x, y: p.y, view: this.currentView(), moved: false };
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* a synthetic or already-gone pointer: panning still works without capture */
    }
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.interactive) return;
    const p = this.local(e);
    const d = this.drag;
    if (d && (d.moved || Math.hypot(p.x - d.x, p.y - d.y) > CLICK_SLOP)) {
      d.moved = true;
      this.hover = null;
      this.userView = { scale: d.view.scale, ox: d.view.ox + p.x - d.x, oy: d.view.oy + p.y - d.y };
    } else if (!d && e.pointerType !== "touch") {
      this.hover = this.hoverAt(p);
      if (this.picks.length === 1) this.emitMeasure();
    } else return;
    this.wake();
  };

  private onUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (!d.moved && e.type === "pointerup") this.pick(this.local(e));
  };

  private onLeave = (): void => {
    if (!this.hover || this.drag) return;
    this.hover = null;
    if (this.picks.length === 1) this.emitMeasure();
    this.wake();
  };

  private onWheel = (e: WheelEvent): void => {
    // Inline previews leave the wheel to the page; only full view zooms.
    if (!this.interactive) return;
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
    const p = this.local(e);
    this.userView = zoomAt(this.currentView(), p, factor);
    if (this.hover) {
      this.hover = this.hoverAt(p);
      if (this.picks.length === 1) this.emitMeasure();
    }
    this.wake();
  };

  private onDblClick = (e: MouseEvent): void => {
    if (!this.interactive) return;
    e.preventDefault();
    this.fit();
  };

  /** World point under a canvas position (tests read it). */
  worldAt(x: number, y: number): { x: number; y: number } {
    return screenToWorld(this.currentView(), { x, y });
  }
}
