import { boundsOf, type ProfileEnd, drawEntity as drawEntityCore, drawFillHatch, type DrawEnv, type TableRecord } from "@sketchor/core";
import type { AnnotationView, Bounds, BoxSelectMode, CanvasTokens, ClosedRegion, Entity, EntityId, Point, Proposal, SketchDocument } from "@sketchor/core";
import {
  arcPointAt,
  arcSweep,
  DEFAULT_DARK,
  dist,
  gripsOf,
  layerOf,
  ownColor,
  resolveColor,
  resolveLinetype,
  displayListOf,
  type DisplayList,
  effectiveLtscale,
  isPlainStroke,
  plainStrokeBounds,
  SPECK_PX,
  StrokeBatcher,
  transformed,
  translated,
  inDrawOrder,
  virtualSharpExtensions,
  spaceOf,
  sketchIdOf,
  sketchSurface,
  surfaceOf,
  kindBounds,
  type HighlightMark,
  type LayoutRecord,
  type ViewportEntity,
  viewportOutline,
  viewportModelWindow,
  viewportShowsLayer,
  annotatedFor,
  annotationViewOf,
  shownIn,
  viewportAnnotationScale,
} from "@sketchor/core";
import { drawSheet, viewportScreenView } from "./sheetRender";
import type { MeasureResult } from "../state/store";
import { gridStep, turnCanvas, worldToScreen, type View } from "./view";
import { classifyForView, regionWorthDrawing, viewWorldRect, type WorldRect } from "./cull";
import type { Snap } from "./snapping";
import { useGpuDrawing } from "./gpu/gpuDrawing";
import { canvasStages, strokeColors, tintedOnGpu } from "./gpu/strokeColors";
import { getCachedImage } from "./imageCache";
import { beginHatchFrame, noteHatchTinted } from "./hatchRender";
import { span, withActiveDocument } from "@sketchor/core";
import { PROPOSAL_STYLE } from "../assistant/assistantUi";
import { t } from "../i18n";

/** A pending rigid transform (rotate about a pivot) previewed dashed over the real geometry. */
export interface TransformPreview {
  ids: ReadonlySet<EntityId>;
  pivot: Point;
  rotation: number;
}

export interface RenderUiState {
  /** MD-04c: the open sketch as a surface (`sketchSurface`); null or absent = the first one. */
  sketch?: string | null;
  /** MD-04d: the part shows through from under the canvas, so there is no background. */
  overPart?: boolean;
  /** L-02: the layout being shown (paper space), or null/absent for model space. */
  layout?: LayoutRecord | null;
  /** L-03 MSPACE: the sheet's own (fixed) view while `view` is the entered viewport's model view. */
  paperView?: View | null;
  /** L-03 MSPACE: the entered viewport as it is right now (its pan/zoom follows the live view before it is committed). */
  mspaceViewport?: ViewportEntity | null;
  selection: ReadonlySet<EntityId>;
  /** B-04 edit in place: the surrounding drawing in the edited block's local coordinates, drawn faded behind everything. */
  backdrop?: readonly Entity[] | null;
  /** Entities being drawn right now (not yet in the document) — the active tool's live preview, dashed. */
  preview: readonly Entity[];
  snap: Snap | null;
  /** Ortho/polar guide: dashed ray from the tool's anchor through the tracked point, with the angle. */
  trackingRay: { from: Point; to: Point; angleDeg: number } | null;
  /** Object-snap-tracking guides (T-20): one per alignment the cursor is riding, drawn from the acquired point. */
  trackRays: readonly { from: Point; to: Point; angleDeg: number }[];
  /** Feature points the cursor has hovered and can now track from — marked so the user knows they're live. */
  acquiredPoints: readonly Point[];
  /** The relative zero `@dx,dy` measures from when the active tool has no anchor of its own (T-08). */
  relativeZero: Point | null;
  /** Constraint marks (T-41): one per place a constraint holds, clickable in the viewport. */
  constraintGlyphs: readonly { at: Point; glyph: string; state: "normal" | "conflict" | "highlight" }[];
  /** T-44: constrained geometry's freedom — blue under-defined, red conflicting; fully defined keeps its colour. Absent/empty = off. */
  dofStates?: ReadonlyMap<EntityId, "under" | "full" | "conflict">;
  /** Live offset while dragging a selection. */
  moveOffset: { dx: number; dy: number } | null;
  /** Active measure-tool result overlay, if any. */
  measurement: MeasureResult | null;
  /** Measurements pinned to stay on screen alongside the live one, drawn dimmed. */
  pinnedMeasurements: readonly MeasureResult[];
  /** Names of layers to skip drawing. */
  hiddenLayers: ReadonlySet<string>;
  /** Locked layers: drawn, but dimmed, and never selected (see store.ts). */
  lockedLayers: ReadonlySet<string>;
  /** The straighten tool's chosen reference edge, highlighted distinctly. */
  referenceEdgeId: EntityId | null;
  /** Entity currently under the cursor (measure tool), highlighted distinctly from selection. */
  hoverId: EntityId | null;
  /** The straighten tool's live preview of the rotated selection. */
  transformPreview: TransformPreview | null;
  /** World locations of current heal-diagnostics findings. */
  healMarkers: readonly Point[];
  /** World locations of current duplicate/overlap findings. */
  duplicateMarkers: readonly Point[];
  /** World locations of current line-crossing findings (read-only — see crossings.ts). */
  crossingMarkers: readonly Point[];
  /** NF-03b: markers plugins put on this drawing through `ui.highlight` (e.g. open contour ends). */
  pluginMarkers: readonly HighlightMark[];
  /** Dashed bbox + rotate handle shown when the selection is exactly one whole group. */
  groupHandle: { bounds: Bounds; pivot: Point } | null;
  /** While a grip is being dragged: the entity as it will be, drawn dashed over the original. */
  /** Dragged-grip preview: the entity under the cursor, plus anything the solver moved with it. */
  gripPreview: readonly Entity[];
  /**
   * SK-03 profile health (opt-in, off by default): the ends of open curves that are not held by a constraint -
   * a red dot where nothing touches, an amber ring where it touches by position only. Null when turned off.
   */
  profileEnds: readonly ProfileEnd[] | null;
  /** What the assistant suggests, drawn dashed over the drawing until it is accepted or rejected. */
  proposal?: Proposal;
  /** Live window/crossing drag-select rectangle, while dragging. */
  boxSelect: { start: Point; end: Point; mode: BoxSelectMode } | null;
  /** Live lasso (closed) or fence (open) path, while dragging one. */
  freeSelect: { points: readonly Point[]; kind: "lasso" | "fence"; mode: BoxSelectMode } | null;
  /** Boundary polygons of detected closed loops (lines/arcs chained shut, or circles) — filled with a translucent tint. */
  closedRegions: readonly (readonly Point[])[];
  /** Formats a world-unit length/area for on-canvas labels, honoring the current display unit. */
  fmtLength: (worldValue: number) => string;
  fmtArea: (worldValueSquared: number) => string;
}

/** Constraint glyph geometry — Viewport.tsx hit-tests against these same numbers. */
export const CONSTRAINT_GLYPH_SIZE = 15;
export const CONSTRAINT_GLYPH_OFFSET = { x: 11, y: -11 };

/** Must match GROUP_HANDLE_OFFSET_PX in Viewport.tsx, which hit-tests this same handle. */
const GROUP_HANDLE_OFFSET_PX = 26;

// Z-03: mutable so a theme change takes effect on the next frame without
// touching any of the ~45 call sites below. `apps/web/src/theme/themeStore.ts`
// is the only writer, via `setCanvasTheme`. Starts as `DEFAULT_DARK.canvas`
// from `@sketchor/core/theme` — the single source of truth these values used
// to be hard-coded from — so the very first frame (before the theme store's
// init effect runs) still renders today's dark theme exactly.
let COLORS: CanvasTokens = DEFAULT_DARK.canvas;

export function setCanvasTheme(tokens: CanvasTokens): void {
  COLORS = tokens;
}

/** T-44: the tint for an entity's DOF state, if any. */
function dofColour(ui: RenderUiState, id: EntityId): string | null {
  const s = ui.dofStates?.get(id);
  return s === "under" ? COLORS.dofUnder : s === "conflict" ? COLORS.dofConflict : null;
}

function fmtNum(n: number): string {
  const r = Math.round(n * 100) / 100;
  return String(Object.is(r, -0) ? 0 : r);
}

export function render(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: View,
  doc: SketchDocument,
  ui: RenderUiState,
): void {
  span("render", () => renderTimed(ctx, width, height, view, doc, ui));
}

function renderTimed(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: View,
  doc: SketchDocument,
  ui: RenderUiState,
): void {
  if (ui.overPart) ctx.clearRect(0, 0, width, height);
  else {
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, height);
  }

  // In a layout the sheet, its own entities and the viewport frames are drawn with the paper view; `view` stays
  // the view the user is working in (the entered viewport's model view in MSPACE) for previews, snaps and handles.
  const paperV = ui.layout ? (ui.paperView ?? view) : view;
  if (ui.layout) drawSheet(ctx, paperV, ui.layout, COLORS.entity);
  else drawGrid(ctx, width, height, view);

  if (ui.closedRegions.length > 0) drawClosedRegions(ctx, view, ui.closedRegions, viewWorldRect(view, width, height, 0));

  if (ui.backdrop && ui.backdrop.length > 0) {
    ctx.globalAlpha = 0.25;
    for (const e of ui.backdrop) {
      if (ui.hiddenLayers.has(layerOf(e))) continue;
      drawEntity(ctx, view, e, ownColor(e) ?? COLORS.entity, 1);
    }
    ctx.globalAlpha = 1;
  }

  beginHatchFrame();
  textStyleLookup = (name) => doc.getRecord("textStyles", name);
  const ltscale = doc.settings.ltscale ?? 1;
  const layoutName = ui.layout?.name ?? null;
  // D-08: the same views picking and snapping use (store `activeAnnotationView`).
  const annoView = annotationViewOf(doc.settings, { layout: layoutName, viewport: ui.mspaceViewport });
  const modelView = annotationViewOf(doc.settings, { layout: null });
  if (ui.layout) {
    for (const vp of doc.all()) {
      if (vp.type !== "viewport" || vp.space !== layoutName) continue;
      const live = ui.mspaceViewport && ui.mspaceViewport.id === vp.id ? ui.mspaceViewport : vp;
      drawViewportContents(ctx, paperV, doc, live, ui, !!ui.paperView && ui.mspaceViewport?.id === vp.id);
    }
  }
  // L-01/L-02: each space draws only its own entities (paper entities never show in model space and vice versa).
  // H-08: lower drawOrder first (stable), so a hatch can sit behind its boundary.
  // D-08: model space draws annotative objects at the current annotation scale (unsupported ones too unless ANNOALLVISIBLE is off).
  const surface = layoutName ?? ui.sketch ?? null;
  const list = displayListOf(doc, surface, layoutName === null ? modelView : null);
  // Entities wholly off-screen are skipped; the margin covers arrowheads, text and line widths that bounds don't.
  const onScreen = viewWorldRect(paperV, width, height, 40);
  /** Sub-pixel entities, one batch per colour/alpha, drawn as single pixels after the loop. */
  const specks = new Map<string, Point[]>();
  const speck = (alpha: number, color: string, x: number, y: number): void => {
    const key = `${alpha}|${color}`;
    const points = specks.get(key);
    if (points) points.push({ x, y });
    else specks.set(key, [{ x, y }]);
  };
  let batch = new StrokeBatcher(ctx, paperV, width, height);
  const { source, shown: drawn, layer, bounds: box } = list;
  const noDof = !ui.dofStates || ui.dofStates.size === 0;
  const drawOne = (i: number): void => {
    const entity = source[i];
    const selected = ui.selection.has(entity.id);
    const isReference = entity.id === ui.referenceEdgeId;
    const isHovered = !selected && !isReference && entity.id === ui.hoverId;
    const special = selected || isReference || isHovered;
    const minX = box[i * 4], minY = box[i * 4 + 1], maxX = box[i * 4 + 2], maxY = box[i * 4 + 3];
    const known = minX === minX && !special; // not NaN
    if (known && (maxX < onScreen.minX || minX > onScreen.maxX || maxY < onScreen.minY || minY > onScreen.maxY)) return;
    if (ui.hiddenLayers.has(layer[i])) return;
    // A locked layer is background, not geometry you are working on.
    const alpha = ui.lockedLayers.has(layer[i]) ? 0.45 : 1;
    const color = isReference
      ? COLORS.reference
      : selected
        ? COLORS.selected
        : isHovered
          ? COLORS.hover
          : ((noDof ? null : dofColour(ui, entity.id)) ?? list.color[i] ?? COLORS.entity);
    const linetype = list.linetype[i];
    const shown = selected && ui.moveOffset ? translated(drawn[i], ui.moveOffset.dx, ui.moveOffset.dy) : drawn[i];
    if (known) {
      if (Math.max(maxX - minX, maxY - minY) * paperV.scale < SPECK_PX) {
        speck(alpha, color, (minX + maxX) / 2, (minY + maxY) / 2);
        return;
      }
      const parts = list.strokes[i];
      if (parts) {
        if (parts.length === 1 && parts[0] === shown) {
          batch.stroke(shown, minX, minY, maxX, maxY, { color, lineWidth: 1.5, linetype, ltscale: list.ltscale[i], alpha });
          return;
        }
        // A block instance: its parts keep their own colour, as in drawEntity, unless the instance is tinted.
        const own = color === (ownColor(shown) ?? COLORS.entity);
        for (const part of parts) {
          const b = plainStrokeBounds(part);
          if (b) batch.stroke(part, b.minX, b.minY, b.maxX, b.maxY, { color: own ? (part.color ?? color) : color, lineWidth: 1.5, linetype: part.linetype ?? linetype, ltscale: effectiveLtscale(ltscale, part), alpha });
        }
        return;
      }
    } else {
      const vis = classifyForView(shown, onScreen, paperV.scale);
      if (vis.vis === "offscreen") return;
      if (vis.vis === "speck" && !special) {
        speck(alpha, color, vis.at.x, vis.at.y);
        return;
      }
    }
    batch.other(shown.type === "line" && shown.infinite ? null : kindBounds(shown), () => {
      ctx.globalAlpha = alpha;
      if (shown.fill) drawHatch(ctx, paperV, shown, shown.fill);
      drawEntity(ctx, paperV, shown, color, special ? 2 : 1.5, linetype, ltscale);
      if (selected) drawHandles(ctx, paperV, shown);
    });
  };
  // The experimental GPU layer takes the bulk of the strokes, stage by stage, and leaves the canvas the rest.
  const gpu = beginGpuStrokes(ctx, paperV, width, height, list, ui);
  if (gpu) {
    gpu.left.forEach((indices, stage) => {
      gpu.paint(stage);
      if (indices.length === 0) return;
      batch = new StrokeBatcher(ctx, paperV, width, height);
      for (const i of indices) drawOne(i);
      batch.flush();
    });
  } else {
    for (let i = 0; i < source.length; i++) drawOne(i);
    batch.flush();
  }

  for (const [key, points] of specks) {
    const bar = key.indexOf("|");
    ctx.globalAlpha = Number(key.slice(0, bar));
    ctx.fillStyle = key.slice(bar + 1);
    ctx.beginPath();
    for (const p of points) {
      const s = worldToScreen(paperV, p);
      ctx.rect(Math.round(s.x) - 0.5, Math.round(s.y) - 0.5, 1.5, 1.5);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  if (ui.groupHandle) drawGroupHandle(ctx, view, ui.groupHandle);

  if (ui.gripPreview.length > 0) {
    ctx.setLineDash([6, 4]);
    // D-08: previews hold stored entities; draw them at the size the geometry shows at.
    const shownPreview = ui.gripPreview.map((p) => shownIn(p, annoView) ?? p);
    for (const preview of shownPreview) drawEntity(ctx, view, preview, COLORS.preview, 1.5);
    ctx.setLineDash([]);
    for (const preview of shownPreview) drawHandles(ctx, view, preview);
  }

  if (ui.transformPreview) {
    const { ids, pivot, rotation } = ui.transformPreview;
    ctx.setLineDash([6, 4]);
    for (const id of ids) {
      const stored = doc.get(id);
      const entity = stored && shownIn(stored, annoView);
      if (!entity) continue;
      drawEntity(ctx, view, transformed(entity, pivot, 0, 0, rotation, 1), COLORS.preview, 1.5);
    }
    ctx.setLineDash([]);
  }

  if (ui.preview.length > 0) {
    ctx.setLineDash([6, 4]);
    for (const p of ui.preview) drawEntity(ctx, view, p, COLORS.preview, 1.25);
    ctx.setLineDash([]);
  }

  if (ui.proposal) drawProposal(ctx, view, ui.proposal, ui.mspaceViewport ? sketchSurface(sketchIdOf(ui.mspaceViewport)) : surface, annoView);

  // SK-07: faint dashes from the cut legs to the virtual sharp.
  for (const ext of virtualSharpExtensions(doc)) {
    const ends = [doc.get(ext.pointId), doc.get(ext.hostId)];
    if (ends.some((e) => !e || ui.hiddenLayers.has(layerOf(e)) || (surfaceOf(e) ?? null) !== surface)) continue;
    const a = worldToScreen(paperV, ext.a);
    const b = worldToScreen(paperV, ext.b);
    ctx.save();
    ctx.globalAlpha = 0.45;
    ctx.strokeStyle = COLORS.entity;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  if (ui.trackingRay) drawTrackingRay(ctx, width, height, view, ui.trackingRay);
  for (const g of ui.constraintGlyphs) drawConstraintGlyph(ctx, view, g);
  if (ui.relativeZero) drawRelativeZero(ctx, view, ui.relativeZero);
  for (const p of ui.acquiredPoints) drawAcquiredMarker(ctx, view, p);
  for (const ray of ui.trackRays) drawTrackingRay(ctx, width, height, view, ray);

  // Drawn over the geometry, like a CAD axis icon: geometry frequently runs
  // straight through the origin, and a reference marker hidden underneath it
  // is no use.
  if (!ui.layout) drawOrigin(ctx, width, height, view);

  if (ui.pinnedMeasurements.length > 0) {
    ctx.globalAlpha = 0.5;
    for (const pinned of ui.pinnedMeasurements) drawMeasurement(ctx, view, doc, pinned, ui.fmtLength, ui.fmtArea, null);
    ctx.globalAlpha = 1;
  }

  if (ui.measurement) {
    const refEdge = ui.referenceEdgeId ? doc.get(ui.referenceEdgeId) : null;
    const referenceAngleDeg =
      refEdge?.type === "line" ? (Math.atan2(refEdge.b.y - refEdge.a.y, refEdge.b.x - refEdge.a.x) * 180) / Math.PI : null;
    drawMeasurement(ctx, view, doc, ui.measurement, ui.fmtLength, ui.fmtArea, referenceAngleDeg);
  }

  for (const end of ui.profileEnds ?? []) {
    const s = worldToScreen(view, end.point);
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (end.status === "open") {
      ctx.fillStyle = PLUGIN_TONE.error;
      ctx.arc(s.x, s.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = PLUGIN_TONE.warn;
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  for (const p of ui.healMarkers) drawHealMarker(ctx, view, p);
  for (const p of ui.duplicateMarkers) drawHealMarker(ctx, view, p, COLORS.duplicateMarker);
  for (const p of ui.crossingMarkers) drawHealMarker(ctx, view, p, COLORS.crossingMarker);
  for (const m of ui.pluginMarkers) drawPluginMarker(ctx, view, m);

  if (ui.snap) drawSnapMarker(ctx, view, ui.snap);

  if (ui.boxSelect) drawBoxSelect(ctx, view, ui.boxSelect);
  if (ui.freeSelect) drawFreeSelect(ctx, view, ui.freeSelect);
}

/**
 * The assistant's proposal: new geometry, geometry as it would become, and geometry that would go, each with its own
 * colour and dash. Drawn against the proposal's own document, because its blocks and styles may exist only there.
 */
function drawProposal(ctx: CanvasRenderingContext2D, view: View, { diff, result }: Proposal, space: string | null, annoView: AnnotationView | null): void {
  const draw = (entities: readonly Entity[], style: { color: string; dash: readonly number[] }) => {
    for (const stored of entities) {
      const e = (surfaceOf(stored) ?? null) === space ? shownIn(stored, annoView) : null;
      if (!e) continue;
      // What would go is still drawn underneath; painted out first, or its own colour fills the gaps between the dots.
      if (style === PROPOSAL_STYLE.removed) drawEntityCore(ctx, view, e, COLORS.bg, 3, { ...ENV, dash: [] });
      drawEntityCore(ctx, view, e, style.color, 2, { ...ENV, dash: style.dash });
    }
  };
  ctx.save();
  draw(diff.removed, PROPOSAL_STYLE.removed);
  withActiveDocument(result, () => {
    draw(diff.changed.map((c) => c.after), PROPOSAL_STYLE.changed);
    draw(diff.added, PROPOSAL_STYLE.added);
  });
  ctx.restore();
}

/**
 * Sets up the experimental GPU layer for this frame, or returns null when it is off, not ready or not suited to this
 * drawing. `paint(s)` copies the strokes of stage `s` onto the canvas; `left[s]` are the entities the canvas then
 * draws over them (selected and hovered ones always among them).
 */
function beginGpuStrokes(ctx: CanvasRenderingContext2D, view: View, width: number, height: number, list: DisplayList, ui: RenderUiState): { left: (readonly number[])[]; paint: (stage: number) => void } | null {
  const layer = useGpuDrawing.getState().layer;
  const buffers = layer?.buffersFor(list, view, ui.lockedLayers);
  if (!layer || !buffers) return null;
  const special = [...ui.selection, ui.referenceEdgeId, ui.hoverId];
  const colors = strokeColors(ctx, list, { ink: COLORS.entity, hidden: ui.hiddenLayers, locked: ui.lockedLayers, special, tint: (id) => dofColour(ui, id), tinted: ui.dofStates });
  if (!layer.begin(buffers, colors, view, width, height, ctx.getTransform().a, 1.5)) return null;
  const rect = viewWorldRect(view, width, height, 4);
  if (tintedOnGpu(list, buffers, view.scale, ui.hiddenLayers, rect)) noteHatchTinted();
  return {
    left: canvasStages(list, buffers, special),
    paint: (stage) => {
      const image = layer.stage(buffers, stage, rect, view.scale);
      if (!image) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(image, 0, 0);
      ctx.restore();
    },
  };
}

/**
 * L-03: the model as seen through one viewport: clipped to its window, laid
 * out by `viewportScreenView`, frozen layers skipped, per-layer colour /
 * linetype overrides applied. `active` (MSPACE) also shows selection and handles.
 */
function drawViewportContents(ctx: CanvasRenderingContext2D, paper: View, doc: SketchDocument, vp: ViewportEntity, ui: RenderUiState, active: boolean): void {
  const outline = viewportOutline(vp).map((p) => worldToScreen(paper, p));
  ctx.save();
  ctx.beginPath();
  outline.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.clip();
  const ltscale = doc.settings.ltscale ?? 1;
  // L-07: a twisted window turns the canvas, so everything below draws in a plain view.
  const { view: mv, width, height } = turnCanvas(ctx, viewportScreenView(paper, vp), ctx.canvas.width, ctx.canvas.height);
  // Culling: the window's model rectangle.
  const { minX, minY, maxX, maxY } = viewportModelWindow(vp);
  // L-05: annotative objects take the window's own annotation scale; unsupported ones are hidden (unless ANNOALLVISIBLE is on).
  const annoScale = viewportAnnotationScale(vp);
  const batch = new StrokeBatcher(ctx, mv, width, height);
  for (const raw of inDrawOrder(doc.all())) {
    if (spaceOf(raw) || sketchIdOf(raw) !== sketchIdOf(vp)) continue;
    const layer = layerOf(raw);
    if (ui.hiddenLayers.has(layer) || !viewportShowsLayer(vp, layer)) continue;
    const e = annotatedFor(raw, annoScale, { allVisible: doc.settings.annoAllVisible === true });
    if (!e) continue;
    const plain = isPlainStroke(e);
    const bb = plain ? plainStrokeBounds(e) : kindBounds(e);
    if (bb && (bb.maxX < minX || bb.minX > maxX || bb.maxY < minY || bb.minY > maxY)) continue;
    const over = vp.layerOverrides?.[layer];
    const selected = active && ui.selection.has(raw.id);
    const color = selected ? COLORS.selected : (over?.color ?? resolveColor(doc, e) ?? COLORS.entity);
    const alpha = ui.lockedLayers.has(layer) ? 0.45 : 1;
    const linetype = over?.linetype ?? resolveLinetype(doc, e);
    if (plain && bb && !e.fill && !selected) {
      batch.stroke(e, bb.minX, bb.minY, bb.maxX, bb.maxY, { color, lineWidth: 1.25, linetype, ltscale: effectiveLtscale(ltscale, e), alpha });
      continue;
    }
    batch.other(e.type === "line" && e.infinite ? null : bb, () => {
      ctx.globalAlpha = alpha;
      if (e.fill) drawHatch(ctx, mv, e, e.fill);
      drawEntity(ctx, mv, e, color, selected ? 2 : 1.25, linetype, ltscale);
      if (selected) drawHandles(ctx, mv, e);
    });
  }
  batch.flush();
  ctx.restore();
  if (active) {
    // The entered window gets a heavy border; the rest of the sheet is dimmed by the caller's frame drawing.
    ctx.save();
    ctx.beginPath();
    outline.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.strokeStyle = COLORS.selected;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }
}

/** The lasso loop (closed, tinted) or the fence stroke (open, dashed) as it is drawn. */
function drawFreeSelect(
  ctx: CanvasRenderingContext2D,
  view: View,
  path: { points: readonly Point[]; kind: "lasso" | "fence"; mode: BoxSelectMode },
): void {
  if (path.points.length < 2) return;
  const color = path.kind === "fence" ? COLORS.crossingSelect : path.mode === "window" ? COLORS.windowSelect : COLORS.crossingSelect;
  ctx.beginPath();
  const first = worldToScreen(view, path.points[0]);
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < path.points.length; i++) {
    const p = worldToScreen(view, path.points[i]);
    ctx.lineTo(p.x, p.y);
  }
  if (path.kind === "lasso") {
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = path.kind === "fence" ? 1.5 : 1;
  ctx.setLineDash(path.kind === "lasso" && path.mode === "window" ? [] : [5, 4]);
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Window selection (blue, solid, filled) vs crossing selection (green, dashed) — the standard CAD convention. */
function drawBoxSelect(
  ctx: CanvasRenderingContext2D,
  view: View,
  box: { start: Point; end: Point; mode: BoxSelectMode },
): void {
  const a = worldToScreen(view, box.start);
  const b = worldToScreen(view, box.end);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  const color = box.mode === "window" ? COLORS.windowSelect : COLORS.crossingSelect;

  ctx.fillStyle = color;
  ctx.globalAlpha = 0.1;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;

  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(box.mode === "window" ? [] : [5, 4]);
  ctx.strokeRect(x + 0.5, y + 0.5, w, h);
  ctx.setLineDash([]);
}

function drawClosedRegions(ctx: CanvasRenderingContext2D, view: View, regions: readonly (readonly Point[])[], onScreen: WorldRect): void {
  ctx.fillStyle = COLORS.closedRegionFill;
  for (const polygon of regions) {
    if (polygon.length < 3 || !regionWorthDrawing(polygon, onScreen, view.scale)) continue;
    ctx.beginPath();
    const p0 = worldToScreen(view, polygon[0]);
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < polygon.length; i++) {
      const p = worldToScreen(view, polygon[i]);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fill();
  }
}

/** An entity's `fill` as a 45° line hatch (core `drawFillHatch`). */
function drawHatch(ctx: CanvasRenderingContext2D, view: View, entity: Entity, fill: string): void {
  drawFillHatch(ctx, view, entity, fill);
}

function drawGroupHandle(
  ctx: CanvasRenderingContext2D,
  view: View,
  gh: { bounds: Bounds; pivot: Point },
): void {
  const bb = gh.bounds;
  const corners = [{ x: bb.minX, y: bb.maxY }, { x: bb.maxX, y: bb.maxY }, { x: bb.maxX, y: bb.minY }, { x: bb.minX, y: bb.minY }].map((p) => worldToScreen(view, p));

  ctx.strokeStyle = COLORS.selected;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  corners.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);

  const topCenter = worldToScreen(view, { x: (bb.minX + bb.maxX) / 2, y: bb.maxY });
  const handle = { x: topCenter.x, y: topCenter.y - GROUP_HANDLE_OFFSET_PX };

  ctx.beginPath();
  ctx.moveTo(topCenter.x, topCenter.y);
  ctx.lineTo(handle.x, handle.y);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(handle.x, handle.y, 6, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.selected;
  ctx.fill();
  ctx.strokeStyle = COLORS.bg;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawHealMarker(ctx: CanvasRenderingContext2D, view: View, p: Point, color: string = COLORS.reference): void {
  const s = worldToScreen(view, p);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(s.x, s.y, 7, 0, Math.PI * 2);
  ctx.moveTo(s.x - 4, s.y - 4);
  ctx.lineTo(s.x + 4, s.y + 4);
  ctx.moveTo(s.x + 4, s.y - 4);
  ctx.lineTo(s.x - 4, s.y + 4);
  ctx.stroke();
}

/** A plugin's `ui.highlight` marker: the crossings detector's violet ring, plus its label beside it. */
const PLUGIN_TONE = { error: "#f0616d", warn: "#e0912f", info: "#35a36b" } as const;

function drawPluginMarker(ctx: CanvasRenderingContext2D, view: View, m: HighlightMark): void {
  const color = m.tone ? PLUGIN_TONE[m.tone] : m.outline ? PLUGIN_TONE.error : COLORS.crossingMarker;
  if (m.outline && m.outline.length >= 3) {
    // A flagged shape (e.g. a nested part that overlaps another): tinted fill plus a heavy edge, so it reads red at any zoom.
    ctx.save();
    ctx.beginPath();
    m.outline.forEach((p, i) => {
      const s = worldToScreen(view, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
    ctx.closePath();
    const calm = m.tone === "info";
    ctx.globalAlpha = calm ? 0.12 : 0.22;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = calm ? 1.5 : 2.5;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.restore();
  } else {
    drawHealMarker(ctx, view, m.at, color);
  }
  if (!m.label) return;
  const s = worldToScreen(view, m.at);
  ctx.font = "12px 'Segoe UI', system-ui, sans-serif";
  ctx.fillStyle = color;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.fillText(m.label, s.x + 10, s.y - 8);
}

function drawMeasurement(
  ctx: CanvasRenderingContext2D,
  view: View,
  doc: SketchDocument,
  m: MeasureResult,
  fmtLength: (n: number) => string,
  fmtArea: (n: number) => string,
  referenceAngleDeg: number | null,
): void {
  switch (m.kind) {
    case "distance":
      drawDistanceMeasurement(ctx, view, m.a, m.b, fmtLength, referenceAngleDeg);
      break;
    case "length":
      drawLengthMeasurement(ctx, view, doc, m, fmtLength);
      break;
    case "radius":
      drawRadiusMeasurement(ctx, view, m, fmtLength);
      break;
    case "area":
      drawAreaMeasurement(ctx, view, m.region, fmtLength, fmtArea);
      break;
  }
}

/** A small rounded pill, one or more lines of text, centered at a screen point. */
function drawLabel(ctx: CanvasRenderingContext2D, cx: number, cy: number, lines: string[]): void {
  ctx.font = "12px 'Segoe UI', system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  const padX = 7;
  const lineH = 15;
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const h = lineH * lines.length + 6;

  ctx.fillStyle = COLORS.measureLabelBg;
  ctx.strokeStyle = COLORS.measure;
  ctx.lineWidth = 1;
  roundRect(ctx, cx - w / 2, cy - h / 2, w, h, 5);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = COLORS.measure;
  const top = cy - h / 2 + lineH / 2 + 3;
  lines.forEach((line, i) => ctx.fillText(line, cx, top + i * lineH));
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
}

/** Normalizes a difference of two degree angles to (-180, 180]. */
function wrapDeg(deg: number): number {
  let d = deg % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return d;
}

function drawDistanceMeasurement(
  ctx: CanvasRenderingContext2D,
  view: View,
  wa: Point,
  wb: Point,
  fmtLength: (n: number) => string,
  referenceAngleDeg: number | null,
): void {
  const a = worldToScreen(view, wa);
  const b = worldToScreen(view, wb);

  ctx.strokeStyle = COLORS.measure;
  ctx.fillStyle = COLORS.measure;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.setLineDash([]);

  for (const p of [a, b]) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  const d = dist(wa, wb);
  if (d < 1e-9) return;

  // World Y grows upward, so negate dy for a screen-consistent angle.
  const angle = (Math.atan2(wb.y - wa.y, wb.x - wa.x) * 180) / Math.PI;
  const dx = Math.abs(wb.x - wa.x);
  const dy = Math.abs(wb.y - wa.y);
  const cx = (a.x + b.x) / 2;
  const cy = (a.y + b.y) / 2 - 18;
  const angleLine =
    referenceAngleDeg === null
      ? `${fmtLength(d)}  ${fmtNum(angle)}°`
      : `${fmtLength(d)}  ${fmtNum(angle)}°  (${t("measure.edgeAngle", { angle: fmtNum(wrapDeg(angle - referenceAngleDeg)) })})`;
  drawLabel(ctx, cx, cy, [angleLine, `Δx ${fmtLength(dx)}  Δy ${fmtLength(dy)}`]);
}

function drawLengthMeasurement(
  ctx: CanvasRenderingContext2D,
  view: View,
  doc: SketchDocument,
  m: Extract<MeasureResult, { kind: "length" }>,
  fmtLength: (n: number) => string,
): void {
  let lastMid: Point | null = null;
  for (const entity of m.shape ? [m.shape] : m.ids.map((id) => doc.get(id))) {
    if (!entity || !["line", "arc", "polyline", "ellipse", "spline"].includes(entity.type)) continue;
    drawEntity(ctx, view, entity, COLORS.measure, 3);
    if (entity.type === "line") {
      lastMid = worldToScreen(view, { x: (entity.a.x + entity.b.x) / 2, y: (entity.a.y + entity.b.y) / 2 });
    } else if (entity.type === "arc") {
      const sweep = arcSweep(entity.startAngle, entity.endAngle, entity.ccw);
      const midAngle = entity.ccw ? entity.startAngle + sweep / 2 : entity.startAngle - sweep / 2;
      lastMid = worldToScreen(view, arcPointAt(entity.center, entity.radius, midAngle));
    } else if (entity.type === "polyline") {
      // Label near the middle vertex — good enough to sit on the run without extra arc-length math.
      lastMid = worldToScreen(view, entity.points[Math.floor(entity.points.length / 2)]);
    } else {
      const bb = boundsOf([entity]);
      if (bb) lastMid = worldToScreen(view, { x: (bb.minX + bb.maxX) / 2, y: bb.maxY });
    }
  }
  if (!lastMid) return;
  const label =
    m.ids.length > 1 ? t("canvas.total", { length: fmtLength(m.total), count: m.ids.length }) : t("canvas.length", { length: fmtLength(m.total) });
  drawLabel(ctx, lastMid.x, lastMid.y - 14, [label]);
}

function drawRadiusMeasurement(
  ctx: CanvasRenderingContext2D,
  view: View,
  m: Extract<MeasureResult, { kind: "radius" }>,
  fmtLength: (n: number) => string,
): void {
  const c = worldToScreen(view, m.center);
  const edge = worldToScreen(view, { x: m.center.x + m.radius, y: m.center.y });

  ctx.strokeStyle = COLORS.measure;
  ctx.fillStyle = COLORS.measure;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  ctx.moveTo(c.x, c.y);
  ctx.lineTo(edge.x, edge.y);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.beginPath();
  ctx.arc(c.x, c.y, 3, 0, Math.PI * 2);
  ctx.fill();

  const lines = [`R ${fmtLength(m.radius)}   Ø ${fmtLength(m.radius * 2)}`];
  if (m.arcLength !== undefined) lines.push(t("canvas.arcLength", { length: fmtLength(m.arcLength) }));
  drawLabel(ctx, (c.x + edge.x) / 2, (c.y + edge.y) / 2 - 14, lines);
}

function perimeterOf(points: readonly Point[]): number {
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    total += dist(points[i], points[(i + 1) % points.length]);
  }
  return total;
}

function drawAreaMeasurement(
  ctx: CanvasRenderingContext2D,
  view: View,
  region: ClosedRegion,
  fmtLength: (n: number) => string,
  fmtArea: (n: number) => string,
): void {
  if (region.points.length < 3) return;
  ctx.fillStyle = COLORS.measure;
  ctx.globalAlpha = 0.18;
  ctx.beginPath();
  const p0 = worldToScreen(view, region.points[0]);
  ctx.moveTo(p0.x, p0.y);
  let cx = p0.x;
  let cy = p0.y;
  for (let i = 1; i < region.points.length; i++) {
    const p = worldToScreen(view, region.points[i]);
    ctx.lineTo(p.x, p.y);
    cx += p.x;
    cy += p.y;
  }
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 1;
  cx /= region.points.length;
  cy /= region.points.length;
  drawLabel(ctx, cx, cy, [t("canvas.area", { area: fmtArea(region.area) }), t("canvas.perimeter", { perimeter: fmtLength(perimeterOf(region.points)) })]);
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawGrid(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: View,
): void {
  const step = gridStep(view.scale);
  const left = -view.ox / view.scale;
  const right = (width - view.ox) / view.scale;
  const bottom = (view.oy - height) / view.scale;
  const top = view.oy / view.scale;

  const startX = Math.floor(left / step) * step;
  const startY = Math.floor(bottom / step) * step;

  ctx.lineWidth = 1;
  for (let wx = startX, i = Math.round(startX / step); wx <= right; wx += step, i++) {
    const sx = Math.round(wx * view.scale + view.ox) + 0.5;
    ctx.strokeStyle = wx === 0 ? COLORS.axis : i % 5 === 0 ? COLORS.gridMajor : COLORS.gridMinor;
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx, height);
    ctx.stroke();
  }
  for (let wy = startY, i = Math.round(startY / step); wy <= top; wy += step, i++) {
    const sy = Math.round(-wy * view.scale + view.oy) + 0.5;
    ctx.strokeStyle = wy === 0 ? COLORS.axis : i % 5 === 0 ? COLORS.gridMajor : COLORS.gridMinor;
    ctx.beginPath();
    ctx.moveTo(0, sy);
    ctx.lineTo(width, sy);
    ctx.stroke();
  }
}

/**
 * The world origin: a small crosshair with labelled +X/+Y axis stubs, so
 * "where is 0,0" is answerable at a glance and snapping to it has something
 * visible to aim at. Drawn at a fixed screen size, and clamped to the edge of
 * the viewport with a muted marker when the origin is panned off-screen so it
 * still reads as a direction rather than disappearing.
 */
function drawOrigin(ctx: CanvasRenderingContext2D, width: number, height: number, view: View): void {
  const o = worldToScreen(view, { x: 0, y: 0 });
  const onScreen = o.x >= 0 && o.x <= width && o.y >= 0 && o.y <= height;

  if (!onScreen) {
    const x = Math.max(8, Math.min(width - 8, o.x));
    const y = Math.max(8, Math.min(height - 8, o.y));
    ctx.strokeStyle = COLORS.originOff;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.stroke();
    return;
  }

  const AXIS = 26;
  ctx.lineWidth = 1.5;

  // +X to the right, +Y upward (screen Y is flipped).
  ctx.strokeStyle = COLORS.axisX;
  ctx.beginPath();
  ctx.moveTo(o.x, o.y);
  ctx.lineTo(o.x + AXIS, o.y);
  ctx.stroke();

  ctx.strokeStyle = COLORS.axisY;
  ctx.beginPath();
  ctx.moveTo(o.x, o.y);
  ctx.lineTo(o.x, o.y - AXIS);
  ctx.stroke();

  ctx.strokeStyle = COLORS.origin;
  ctx.beginPath();
  ctx.arc(o.x, o.y, 3.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.font = "10px 'Segoe UI', system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillStyle = COLORS.axisX;
  ctx.fillText("X", o.x + AXIS + 3, o.y);
  ctx.fillStyle = COLORS.axisY;
  ctx.textAlign = "center";
  ctx.fillText("Y", o.x, o.y - AXIS - 7);
  ctx.textAlign = "start";
  ctx.fillStyle = COLORS.origin;
  ctx.fillText("0, 0", o.x + 7, o.y + 10);
  ctx.textBaseline = "alphabetic";
}

/** D-01: set at the start of each frame so `drawEntity` (which has no document) can resolve a text's style. */
let textStyleLookup: ((name: string) => TableRecord | undefined) | undefined;

/** E-01: what core `drawEntity` reads from the app: the theme's colours, this frame's text styles and the decoded-image cache. */
const ENV: DrawEnv = {
  get ink() {
    return COLORS.entity;
  },
  get bg() {
    return COLORS.bg;
  },
  textStyle: (name) => textStyleLookup?.(name),
  image: getCachedImage,
};

/**
 * Core `drawEntity` with the app's environment. Z-04: `linetypeName` is
 * BYLAYER-resolved by the main loop; other callers (tool previews, grip
 * previews, the measure overlay) draw document-less entities and fall back
 * to the entity's own linetype.
 */
function drawEntity(
  ctx: CanvasRenderingContext2D,
  view: View,
  entity: Entity,
  color: string,
  lineWidth: number,
  linetypeName: string | undefined = entity.linetype,
  ltscale = 1,
): void {
  drawEntityCore(ctx, view, entity, color, lineWidth, ENV, linetypeName, ltscale);
}

/** Grips (T-27): a filled square per handle; midpoint/center grips are hollow so they read as "move", not "stretch". */
function drawHandles(ctx: CanvasRenderingContext2D, view: View, entity: Entity): void {
  ctx.fillStyle = COLORS.handle;
  ctx.strokeStyle = COLORS.handle;
  ctx.lineWidth = 1.5;
  const grips = gripsOf(entity);
  for (const g of grips) {
    const s = worldToScreen(view, g.point);
    if (g.kind === "tangent" && entity.type === "spline" && entity.fitPoints) {
      // A tangent handle hangs off its end by a thin line and reads as a round knob.
      const fit = entity.fitPoints;
      const from = worldToScreen(view, g.index === 0 ? fit[0] : fit[fit.length - 1]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (g.kind === "rotate" && entity.type === "insert") {
      // Rotation handle: a round knob on a thin line back to the insertion point.
      const from = worldToScreen(view, entity.insert);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (g.kind === "choice") {
      // B-22: a downward triangle opens a list instead of being dragged.
      ctx.beginPath();
      ctx.moveTo(s.x - 5, s.y - 3.5);
      ctx.lineTo(s.x + 5, s.y - 3.5);
      ctx.lineTo(s.x, s.y + 4.5);
      ctx.closePath();
      ctx.fill();
    } else if (g.kind === "cv") {
      ctx.strokeRect(s.x - 3, s.y - 3, 6, 6); // a hollow, smaller square: pulls the curve, is not on it
    } else if (g.kind === "mid" || g.kind === "center") ctx.strokeRect(s.x - 3.5, s.y - 3.5, 7, 7);
    else ctx.fillRect(s.x - 3.5, s.y - 3.5, 7, 7);
  }
}

function drawSnapMarker(ctx: CanvasRenderingContext2D, view: View, snap: Snap): void {
  const s = worldToScreen(view, snap.point);
  ctx.strokeStyle = COLORS.snap;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  switch (snap.kind) {
    case "endpoint":
    case "quadrant":
      ctx.rect(s.x - 5, s.y - 5, 10, 10);
      break;
    case "midpoint":
      ctx.moveTo(s.x, s.y - 6);
      ctx.lineTo(s.x + 6, s.y + 5);
      ctx.lineTo(s.x - 6, s.y + 5);
      ctx.closePath();
      break;
    case "center":
      ctx.arc(s.x, s.y, 5, 0, Math.PI * 2);
      break;
    case "intersection":
      ctx.moveTo(s.x - 5, s.y - 5);
      ctx.lineTo(s.x + 5, s.y + 5);
      ctx.moveTo(s.x + 5, s.y - 5);
      ctx.lineTo(s.x - 5, s.y + 5);
      break;
    case "origin":
      // Concentric rings, distinct from the plain circle used for a center snap.
      ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
      ctx.moveTo(s.x + 2.5, s.y);
      ctx.arc(s.x, s.y, 2.5, 0, Math.PI * 2);
      break;
    case "on-line":
      ctx.arc(s.x, s.y, 2.5, 0, Math.PI * 2);
      break;
    case "grid":
      ctx.moveTo(s.x - 4, s.y);
      ctx.lineTo(s.x + 4, s.y);
      ctx.moveTo(s.x, s.y - 4);
      ctx.lineTo(s.x, s.y + 4);
      break;
    case "node":
      ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
      ctx.moveTo(s.x - 6, s.y);
      ctx.lineTo(s.x + 6, s.y);
      ctx.moveTo(s.x, s.y - 6);
      ctx.lineTo(s.x, s.y + 6);
      break;
    case "perpendicular":
      // AutoCAD's ⟂: a corner mark.
      ctx.moveTo(s.x - 6, s.y - 6);
      ctx.lineTo(s.x - 6, s.y + 6);
      ctx.lineTo(s.x + 6, s.y + 6);
      ctx.moveTo(s.x - 6, s.y);
      ctx.lineTo(s.x, s.y);
      ctx.lineTo(s.x, s.y + 6);
      break;
    case "tangent":
      // A circle with a tangent bar on top.
      ctx.arc(s.x, s.y + 1, 5, 0, Math.PI * 2);
      ctx.moveTo(s.x - 7, s.y - 5);
      ctx.lineTo(s.x + 7, s.y - 5);
      break;
    case "extension":
      // A short dashed tick; the guide ray is drawn separately.
      ctx.moveTo(s.x - 5, s.y + 5);
      ctx.lineTo(s.x + 5, s.y - 5);
      break;
    case "apparent":
      // AutoCAD's apparent intersection: a square with a cross.
      ctx.rect(s.x - 6, s.y - 6, 12, 12);
      ctx.moveTo(s.x - 6, s.y - 6);
      ctx.lineTo(s.x + 6, s.y + 6);
      ctx.moveTo(s.x + 6, s.y - 6);
      ctx.lineTo(s.x - 6, s.y + 6);
      break;
    case "parallel":
      // Two parallel slashes.
      ctx.moveTo(s.x - 6, s.y + 3);
      ctx.lineTo(s.x + 2, s.y - 7);
      ctx.moveTo(s.x - 2, s.y + 7);
      ctx.lineTo(s.x + 6, s.y - 3);
      break;
    case "tracking":
      // A diamond: the point is on a guide, not on geometry.
      ctx.moveTo(s.x, s.y - 6);
      ctx.lineTo(s.x + 6, s.y);
      ctx.lineTo(s.x, s.y + 6);
      ctx.lineTo(s.x - 6, s.y);
      ctx.closePath();
      break;
  }
  ctx.stroke();
  if (snap.kind === "extension" && snap.guideFrom) {
    const g = worldToScreen(view, snap.guideFrom);
    ctx.save();
    ctx.globalAlpha = 0.55;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(g.x, g.y);
    ctx.lineTo(s.x, s.y);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * The ortho/polar guide: a faint dashed ray from the anchor out past the
 * tracked point to the edge of the canvas, and the angle next to the point
 * (AutoCAD's polar tooltip).
 */
/**
 * A constraint mark: the glyph in a small chip, offset up and right of the
 * geometry so it doesn't sit on top of the line it describes.
 */
function drawConstraintGlyph(
  ctx: CanvasRenderingContext2D,
  view: View,
  g: { at: Point; glyph: string; state: "normal" | "conflict" | "highlight" },
): void {
  const p = worldToScreen(view, g.at);
  const x = p.x + CONSTRAINT_GLYPH_OFFSET.x;
  const y = p.y + CONSTRAINT_GLYPH_OFFSET.y;
  const color = g.state === "conflict" ? COLORS.crossingMarker : g.state === "highlight" ? COLORS.selected : COLORS.snap;
  ctx.save();
  ctx.globalAlpha = g.state === "normal" ? 0.85 : 1;
  ctx.fillStyle = COLORS.bg;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  roundRect(ctx, x - CONSTRAINT_GLYPH_SIZE / 2, y - CONSTRAINT_GLYPH_SIZE / 2, CONSTRAINT_GLYPH_SIZE, CONSTRAINT_GLYPH_SIZE, 3);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `${CONSTRAINT_GLYPH_SIZE - 5}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(g.glyph, x, y + 0.5);
  ctx.restore();
}


/** LibreCAD's relative-zero marker: a small crossed circle at the last point placed. */
function drawRelativeZero(ctx: CanvasRenderingContext2D, view: View, p: Point): void {
  const s = worldToScreen(view, p);
  ctx.save();
  ctx.strokeStyle = COLORS.snap;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(s.x, s.y, 5, 0, Math.PI * 2);
  ctx.moveTo(s.x - 8, s.y);
  ctx.lineTo(s.x + 8, s.y);
  ctx.moveTo(s.x, s.y - 8);
  ctx.lineTo(s.x, s.y + 8);
  ctx.stroke();
  ctx.restore();
}

/** The small plus AutoCAD puts on an acquired point, so it's clear what the guides come from. */
function drawAcquiredMarker(ctx: CanvasRenderingContext2D, view: View, p: Point): void {
  const s = worldToScreen(view, p);
  ctx.save();
  ctx.strokeStyle = COLORS.snap;
  ctx.globalAlpha = 0.8;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(s.x - 4, s.y);
  ctx.lineTo(s.x + 4, s.y);
  ctx.moveTo(s.x, s.y - 4);
  ctx.lineTo(s.x, s.y + 4);
  ctx.stroke();
  ctx.restore();
}

function drawTrackingRay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  view: View,
  ray: { from: Point; to: Point; angleDeg: number },
): void {
  const a = worldToScreen(view, ray.from);
  const b = worldToScreen(view, ray.to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return;
  const reach = width + height;
  const end = { x: a.x + (dx / len) * reach, y: a.y + (dy / len) * reach };
  ctx.save();
  ctx.strokeStyle = COLORS.snap;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 4]);
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.fillStyle = COLORS.snap;
  ctx.font = "11px system-ui, sans-serif";
  ctx.textBaseline = "bottom";
  const label = `${Number.isInteger(ray.angleDeg) ? ray.angleDeg : ray.angleDeg.toFixed(1)}°`;
  ctx.fillText(label, b.x + 10, b.y - 8);
  ctx.restore();
}
