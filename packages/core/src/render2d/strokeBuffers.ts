import type { HatchEntity } from "../entities";
import type { Point } from "../geometry";
import { hatchFillForDisplay } from "../hatch/fillLines";
import { kindBounds } from "../kinds/registry";
import { builtinLinetype, effectiveLtscale, screenDashPattern } from "../linetypes";
import type { Bounds } from "../dxf";
import { alignLists } from "./alignLists";
import type { DisplayList } from "./displayList";
import { hatchStrokes, MAX_HATCH_STROKES, writeHatch, type HatchStrokes } from "./hatchStrokes";
import { cellsFor, Stager } from "./strokeStages";
import { MAX_STYLES, maxRadius, Writer, writeStroke, type StrokeGeometry } from "./strokeWriter";
import type { View } from "./view";

/**
 * The bulk of a drawing as flat buffers for a GPU stroke layer (README roadmap, rendering scale-up): pure data, no
 * WebGPU here. One instance is one straight segment, one arc of up to 60 degrees or one box of a filled area, in paint
 * order, so instanced draws keep what paints over what.
 *
 * What the GPU cannot draw (text, images, gradients...) the 2D canvas does, so a frame is painted in stages: the GPU's
 * strokes of stage 0, the canvas's entities of stage 0, the GPU's of stage 1 over those, and so on. Outlines over an
 * image are in stage 1. A drawing that would need more than MAX_STAGES (strokeStages.ts) leaves the strokes on top to the
 * canvas, and one with too little left for the GPU has no buffers at all.
 *
 * Positions are 32-bit integers around the drawing's middle. The shader subtracts the view's integer centre exactly
 * and only then goes to floats, so a drawing far from the origin does not shake.
 *
 * The instances are kept in blocks of a few hundred consecutive entities. After an edit {@link updateStrokeBuffers}
 * compares the new display list with the last one and writes only the blocks something changed in; the stages are
 * worked out again for everything, because one entity can move any later one to another stage, and that is cheap.
 */

/** Floats per style in {@link dashTable}: period, element count, then the running ends of dashes and gaps. */
export const DASH_WORDS = 16;
const MAX_DASHES = DASH_WORDS - 2;

/** Fewer GPU strokes than this and the canvas is as fast. */
export const GPU_MIN_ENTITIES = 3000;
/** Strokes per block, about: what one edit writes again. */
const BLOCK = 512;
const UNITS = 2 ** 29;
/** How far past "the whole drawing fits a 1600 px window" tessellated curves stay smooth; closer in, the canvas draws. */
const CURVE_ZOOM = 16;

/** What all blocks share. It stays the same through edits until the drawing outgrows it (or shrinks to a corner of it). */
export interface StrokeFrame {
  minX: number;
  minY: number;
  extent: number;
  /** Of the grid the stages are worked out on. */
  cells: number;
  /** World position = origin + integer * unit. */
  origin: Point;
  unit: number;
  curveScale: number;
  /** Chord tolerance of tessellated curves, world units. */
  tol: number;
  /** Only ever grows, so a style's number holds. */
  styles: { linetype: string; ltscale: number }[];
  styleIds: Map<string, Map<number, number>>;
  /** Per linetype name in use: whether it was solid, dashed or beyond the GPU. A redefined linetype can change that. */
  linetypes: Map<string, LinetypeClass>;
}
type LinetypeClass = "solid" | "dashed" | "canvas";

/** Display-list entries `start` to `end` and their instances. */
export interface StrokeBlock {
  geo: StrokeGeometry;
  start: number;
  end: number;
  weight: number;
  /** Another object once a colour in the block may have changed. */
  look: object;
}

export interface StrokeBuffers extends Pick<StrokeFrame, "origin" | "unit" | "styles"> {
  list: DisplayList;
  frame: StrokeFrame;
  blocks: StrokeBlock[];
  /** Instances, and the entries in {@link StrokeGeometry.edges}, of all blocks. */
  count: number;
  edgeCount: number;
  /** Zoomed in further than this (CSS pixels per world unit) the buffers are too coarse: draw on the canvas. */
  maxScale: number;
  /** Per stage, the display-list indices the canvas paints over the GPU's strokes before the next stage, in paint order. */
  stages: { canvas: number[] }[];
  /** Per display-list index: its stage. */
  stageOf: Uint8Array;
  /** Per display-list index: 1 = the GPU draws it; and 1 = it could, whether or not the order allows it. */
  onGpu: Uint8Array;
  able: Uint8Array;
  /** Per display-list index that the canvas draws: the box its stage was worked out for. */
  boxes: (Bounds | null | undefined)[];
  /** Pattern hatches the GPU draws, for telling the user when one shows as a tint. */
  patterns: { index: number; minSpacing: number; truncated: boolean }[];
}

export interface StrokeOptions {
  /** Fewer strokes than this are left to the canvas. */
  minEntities?: number;
  /** Layers drawn see-through (locked ones). */
  faded?: ReadonlySet<string>;
  /** Build in this frame instead of one of the drawing's own (tests: an update against a fresh build). */
  frame?: StrokeFrame;
  /** Filled with the hatches whose pattern a worker is still making; update again once it has. */
  waiting?: HatchEntity[];
}

/** Null when the drawing is better off on the canvas: too few plain strokes, or too much of it interleaved with things only the canvas draws. */
export function buildStrokeBuffers(list: DisplayList, opts: StrokeOptions = {}): StrokeBuffers | null {
  return build(list, null, opts);
}

/** The same as {@link buildStrokeBuffers} for a list that came from `prev`'s by an edit, sharing every block the edit left alone. */
export function updateStrokeBuffers(prev: StrokeBuffers, list: DisplayList, opts: StrokeOptions = {}): StrokeBuffers | null {
  return build(list, prev, opts);
}

/** Whether a pattern that was being made when the buffers were built has arrived. */
export const patternArrived = (waiting: readonly HatchEntity[]): boolean => waiting.some((h) => !("pending" in hatchFillForDisplay(h)));

function build(list: DisplayList, prev: StrokeBuffers | null, opts: StrokeOptions): StrokeBuffers | null {
  const min = opts.minEntities ?? GPU_MIN_ENTITIES;
  const { shown, strokes, bounds } = list;
  const n = shown.length;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const x0 = bounds[i * 4], y0 = bounds[i * 4 + 1], x1 = bounds[i * 4 + 2], y1 = bounds[i * 4 + 3];
    // Not a number (or without end) minus itself is not zero.
    const sum = x0 + y0 + x1 + y1;
    if (sum - sum !== 0 || !(strokes[i] || shown[i].type === "hatch")) continue;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x1 > maxX) maxX = x1;
    if (y1 > maxY) maxY = y1;
  }
  const extent = Math.max(maxX - minX, maxY - minY);
  if (!(extent > 0) || !Number.isFinite(extent)) return null;

  let frame = opts.frame ?? prev?.frame ?? null;
  if (frame && !opts.frame) {
    // Half a drawing's width of room around it; the integers have more, the grid of the stages only gets coarser there.
    const { minX: x, minY: y, extent: e } = frame;
    const fits = minX >= x - e / 2 && minY >= y - e / 2 && maxX <= x + e * 1.5 && maxY <= y + e * 1.5 && extent > e / 4;
    if (!fits || [...frame.linetypes].some(([name, was]) => linetypeClass(name) !== was)) frame = null;
  }
  const own = frame ?? newFrame(minX, minY, maxX, maxY, extent, n);
  const base = frame && prev ? { prev, from: alignLists(prev.list.shown, shown) } : null;
  const plan = stagesOf(list, own, opts, base);
  // Styles are never taken out of a frame, so one that is full may be full of old ones.
  if (plan === "full" && frame && !opts.frame) return build(list, null, opts);
  if (plan === "full" || plan.weight < min || plan.entities < n * 0.5) return null;
  const blocks = blocksOf(list, own, plan, base);
  const sum = (f: (g: StrokeGeometry) => number) => blocks.reduce((m, b) => m + f(b.geo), 0);
  return {
    list,
    frame: own,
    origin: own.origin,
    unit: own.unit,
    styles: own.styles,
    blocks,
    count: sum((g) => g.count),
    edgeCount: sum((g) => g.edges.length / 4),
    // A tenth of a pixel from rounding.
    maxScale: blocks.reduce((m, b) => Math.min(m, b.geo.maxScale), 0.1 / own.unit),
    stages: plan.canvas.map((canvas) => ({ canvas })),
    stageOf: plan.stageOf,
    onGpu: plan.onGpu,
    able: plan.able,
    boxes: plan.boxes,
    patterns: plan.patterns,
  };
}

function newFrame(minX: number, minY: number, maxX: number, maxY: number, extent: number, entities: number): StrokeFrame {
  const curveScale = (CURVE_ZOOM * 1600) / extent;
  // Arc centres may lie up to a radius outside, hence 4 times the half extent.
  return { minX, minY, extent, cells: cellsFor(entities), origin: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 }, unit: (extent * 2) / UNITS, curveScale, tol: 0.1 / curveScale, styles: [], styleIds: new Map(), linetypes: new Map() };
}

function linetypeClass(name: string): LinetypeClass {
  const n = builtinLinetype(name).pattern.length;
  return n === 0 ? "solid" : n > MAX_DASHES / 2 ? "canvas" : "dashed";
}

/** The number of a linetype at a scale, -1 for one the canvas has to draw, "full" when there are no numbers left. */
function styleOf(f: StrokeFrame, linetype: string, ltscale: number): number | "full" {
  let kind = f.linetypes.get(linetype);
  if (kind === undefined) f.linetypes.set(linetype, (kind = linetypeClass(linetype)));
  if (kind === "canvas") return -1;
  const name = kind === "solid" ? "" : linetype;
  const scale = kind === "solid" ? 1 : ltscale;
  let ids = f.styleIds.get(name);
  if (!ids) f.styleIds.set(name, (ids = new Map()));
  let id = ids.get(scale);
  if (id === undefined) {
    if (f.styles.length >= MAX_STYLES) return "full";
    ids.set(scale, (id = f.styles.length));
    f.styles.push({ linetype, ltscale });
  }
  return id;
}

/** Who draws each entity, and when. */
interface Plan {
  stageOf: Uint8Array;
  onGpu: Uint8Array;
  able: Uint8Array;
  boxes: (Bounds | null | undefined)[];
  canvas: number[][];
  hatches: Map<number, HatchStrokes>;
  patterns: StrokeBuffers["patterns"];
  /** Entities on the GPU, and the strokes they stand for. */
  entities: number;
  weight: number;
}

/** The buffers to update, and where in their list each entity of the new one was ({@link alignLists}). */
interface Base {
  prev: StrokeBuffers;
  from: Int32Array;
}

function stagesOf(list: DisplayList, f: StrokeFrame, opts: StrokeOptions, base: Base | null): Plan | "full" {
  const { shown, strokes, bounds } = list;
  const n = shown.length;
  const able = new Uint8Array(n);
  const plan: Plan = { stageOf: new Uint8Array(n), onGpu: able, able, boxes: [], canvas: [], hatches: new Map(), patterns: [], entities: 0, weight: 0 };
  let hatched = 0;
  const old = base?.prev.list;
  for (let i = 0; i < n; i++) {
    const e = shown[i];
    const parts = strokes[i];
    const j = base ? base.from[i] : -1;
    if (old && j >= 0 && parts?.length === 1 && parts[0] === e && list.linetype[i] === old.linetype[j] && list.ltscale[i] === old.ltscale[j]) {
      if (base!.prev.able[j] === 0) continue;
      able[i] = 1;
      plan.entities++;
      plan.weight++;
      continue;
    }
    if (!parts && e.type !== "hatch") continue;
    if (!Number.isFinite(bounds[i * 4] + bounds[i * 4 + 1] + bounds[i * 4 + 2] + bounds[i * 4 + 3])) continue;
    let weight = 1;
    if (parts) {
      let fits = true;
      for (const p of parts) {
        const style = styleOf(f, p === e ? list.linetype[i] : (p.linetype ?? list.linetype[i]), p === e ? list.ltscale[i] : effectiveLtscale(list.drawingLtscale, p));
        if (style === "full") return "full";
        // An arc bigger than the whole drawing is left to the canvas: its radius would eat the precision of everything else.
        if (style < 0 || maxRadius(p, f.tol) > f.extent) fits = false;
      }
      if (!fits) continue;
    } else {
      if (hatched >= MAX_HATCH_STROKES) continue;
      const h = e as HatchEntity;
      const s = hatchStrokes(h, f.tol, f.curveScale, opts.faded?.has(list.layer[i]) ?? false);
      if (s === "pending") opts.waiting?.push(h);
      if (!s || s === "pending" || hatched + s.weight > MAX_HATCH_STROKES) continue;
      hatched += weight = s.weight;
      plan.hatches.set(i, s);
      if (s.fill) plan.patterns.push({ index: i, minSpacing: s.fill.minSpacing, truncated: s.fill.truncated });
    }
    able[i] = 1;
    plan.entities++;
    plan.weight += weight;
  }
  plan.canvas.push([]);
  // Nothing for the canvas needs no stages.
  if (plan.entities === n) return plan;
  plan.onGpu = able.slice();
  // Up to the first change everything is where it was. What the canvas draws is asked again: a dimension can move with what it measures.
  let same = !!base;
  const stager = new Stager(f.minX, f.minY, f.extent, f.cells);
  for (let i = 0; i < n; i++) {
    const e = shown[i];
    let stage = -1;
    if (able[i]) {
      const x0 = bounds[i * 4], y0 = bounds[i * 4 + 1], x1 = bounds[i * 4 + 2], y1 = bounds[i * 4 + 3];
      same &&= base!.from[i] === i && base!.prev.able[i] === 1 && x0 === old!.bounds[i * 4] && y0 === old!.bounds[i * 4 + 1] && x1 === old!.bounds[i * 4 + 2] && y1 === old!.bounds[i * 4 + 3];
      if (!same) stage = stager.stroke(x0, y0, x1, y1);
      else if (base!.prev.onGpu[i]) stager.known(x0, y0, x1, y1, (stage = base!.prev.stageOf[i]));
      if (stage < 0) {
        plan.onGpu[i] = 0;
        plan.entities--;
        plan.weight -= plan.hatches.get(i)?.weight ?? 1;
        plan.hatches.delete(i);
      }
    }
    if (stage < 0) {
      if (e.type === "line" && e.infinite) {
        stage = stager.other(stager.along(e.a, e.b));
        same &&= base!.from[i] === i;
      } else {
        const b = kindBounds(e);
        // Text widths are estimates, and points and arrowheads have a size of their own on screen.
        const slack = b && !strokes[i] && e.type !== "hatch" ? 0.2 * Math.max(b.maxX - b.minX, b.maxY - b.minY) + f.extent / 200 : 0;
        const known = b && Number.isFinite(b.minX + b.minY + b.maxX + b.maxY);
        const box = known ? { minX: b.minX - slack, minY: b.minY - slack, maxX: b.maxX + slack, maxY: b.maxY + slack } : null;
        stage = stager.other(box && [box]);
        plan.boxes[i] = box;
        same &&= base!.from[i] === i && base!.prev.onGpu[i] === 0 && sameBox(box, base!.prev.boxes[i]);
      }
    }
    while (plan.canvas.length <= stage) plan.canvas.push([]);
    if (!plan.onGpu[i]) plan.canvas[stage].push(i);
    plan.stageOf[i] = stage;
  }
  plan.patterns = plan.patterns.filter((p) => plan.hatches.has(p.index));
  return plan;
}

function sameBox(a: Bounds | null, b: Bounds | null | undefined): boolean {
  if (!a || !b) return a === b;
  return a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
}

function sameParts(a: DisplayList["strokes"][number], b: DisplayList["strokes"][number]): boolean {
  if (a === b) return true;
  return !!a && !!b && a.length === b.length && a.every((e, k) => e === b[k]);
}

function blocksOf(list: DisplayList, f: StrokeFrame, plan: Plan, base: Base | null): StrokeBlock[] {
  const n = list.shown.length;
  const out: StrokeBlock[] = [];
  const writer = new Writer(f.origin, f.unit);
  const weightOf = (i: number) => plan.hatches.get(i)?.weight ?? list.strokes[i]?.length ?? 1;

  /** Writes entries `from` to `to` as new blocks, with the block before them when that would leave crumbs. */
  const write = (from: number, to: number): void => {
    if (from === to) return;
    const last = out[out.length - 1];
    if (last && last.weight < BLOCK * 1.5) {
      let own = 0;
      for (let i = from; i < to && own < BLOCK / 2; i++) own += weightOf(i);
      if (own < BLOCK / 2) from = out.pop()!.start;
    }
    let start = from, weight = 0;
    for (let i = from; i <= to; i++) {
      const w = i < to ? weightOf(i) : 0;
      if (i > start && (i === to || weight + w > BLOCK)) {
        out.push({ geo: writeBlock(writer, list, f, plan, start, i), start, end: i, weight, look: {} });
        start = i;
        weight = 0;
      }
      weight += w;
    }
  };
  if (!base) {
    write(0, n);
    return out;
  }

  const { prev, from } = base;
  const old = prev.list;
  const sameScale = old.drawingLtscale === list.drawingLtscale;
  const kept = (i: number, j: number): boolean =>
    from[i] === j &&
    plan.onGpu[i] === prev.onGpu[j] &&
    plan.stageOf[i] === prev.stageOf[j] &&
    list.linetype[i] === old.linetype[j] &&
    list.ltscale[i] === old.ltscale[j] &&
    (list.shown[i].type !== "insert" || (sameScale && sameParts(list.strokes[i], old.strokes[j])));
  let dirty = 0;
  let b = 0;
  for (let i = 0; i < n; ) {
    const j = from[i];
    while (j >= 0 && b < prev.blocks.length && prev.blocks[b].start < j) b++;
    const block = j >= 0 ? prev.blocks[b] : undefined;
    if (block?.start !== j || i + block.end - j > n) {
      i++;
      continue;
    }
    const size = block.end - j;
    let same = 0, colored = true;
    for (; same < size && kept(i + same, j + same); same++) if (list.color[i + same] !== old.color[j + same]) colored = false;
    if (same < size) {
      i += same + 1;
      continue;
    }
    write(dirty, i);
    out.push({ ...block, start: i, end: i + size, look: colored ? block.look : {} });
    dirty = i += size;
  }
  write(dirty, n);
  return out;
}

function writeBlock(w: Writer, list: DisplayList, f: StrokeFrame, plan: Plan, start: number, end: number): StrokeGeometry {
  const { bounds } = list;
  for (let stage = 0; stage < plan.canvas.length; stage++) {
    w.stage = stage;
    for (let i = start; i < end; i++) {
      if (!plan.onGpu[i] || plan.stageOf[i] !== stage) continue;
      const e = list.shown[i];
      const box: Bounds = { minX: bounds[i * 4], minY: bounds[i * 4 + 1], maxX: bounds[i * 4 + 2], maxY: bounds[i * 4 + 3] };
      w.box = box;
      w.owner = i - start;
      w.size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
      w.first = true;
      const hatch = plan.hatches.get(i);
      if (hatch) {
        w.style = 0;
        writeHatch(w, e as HatchEntity, hatch, box);
        continue;
      }
      const before = w.count;
      list.strokes[i]!.forEach((p, k) => {
        w.ownerPart = k;
        w.style = styleOf(f, p === e ? list.linetype[i] : (p.linetype ?? list.linetype[i]), p === e ? list.ltscale[i] : effectiveLtscale(list.drawingLtscale, p)) as number;
        writeStroke(w, p, f.tol);
        // A 32-bit float's worth of arc radius, a tenth of a pixel of chord.
        const r = maxRadius(p, f.tol);
        if (r > 0) w.maxScale = Math.min(w.maxScale, 2e4 / r);
        if (p.type === "ellipse" || p.type === "spline") w.maxScale = Math.min(w.maxScale, f.curveScale);
      });
      // Something without length still shows as a speck.
      if (w.count === before) w.segment({ x: box.minX, y: box.minY }, { x: box.minX, y: box.minY }, 0, 0, 0, 0);
    }
  }
  return w.take();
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


/** A CSS hex colour and an alpha as RGBA8 in memory order (little endian), or null for other colour syntax. */
export function packHexColor(css: string, alpha = 1): number | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(css);
  if (!m) return null;
  const h = m[1].length < 6 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const v = (k: number) => parseInt(h.slice(k, k + 2), 16);
  const a = Math.round((h.length === 8 ? v(6) : 255) * alpha);
  return (v(0) | (v(2) << 8) | (v(4) << 16) | (a << 24)) >>> 0;
}