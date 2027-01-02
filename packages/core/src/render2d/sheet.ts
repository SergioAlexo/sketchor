import { annotatedFor, viewportAnnotationScale } from "../annotative/annotative";
import { inDrawOrder } from "../drawOrder";
import { layerOf, ownColor, type Entity, type ViewportEntity } from "../entities";
import { rotatePoint } from "../geometry";
import { kindBounds } from "../kinds/registry";
import { spaceOf } from "../layouts/types";
import { sketchIdOf } from "../modelling/sketchOf";
import { viewportModelWindow, viewportOutline, viewportShowsLayer } from "../layouts/viewport";
import { drawEntities, type DrawEntitiesOptions } from "./scene";
import { turnCanvas, worldToScreen, type View } from "./view";

/**
 * E-02: a paper-space sheet drawn without the app around it. A sheet is a
 * list of passes, each a set of entities under one view: the model once per
 * viewport (clipped to the window, at its scale), then what is drawn on the
 * paper itself. Model space is the same thing with a single pass, so a
 * caller draws either with one loop.
 */
export interface ScenePass {
  /** In paint order; annotative objects already sized for the window. */
  entities: readonly Entity[];
  /** The window this pass is seen through; null = drawn straight in the sheet's (or the model's) own coordinates. */
  viewport: ViewportEntity | null;
}

/**
 * The screen mapping of model space seen through `vp` when the sheet is shown
 * with `paper`: worldToScreen(result, m) === worldToScreen(paper, modelToPaper(vp, m)).
 * A plain scale + offset, plus a turn when the window has a twist; code that
 * draws more than points takes a turned view through `turnCanvas`.
 */
export function viewportScreenView(paper: View, vp: ViewportEntity): View {
  const s = vp.scale;
  const c = vp.twist ? rotatePoint(vp.viewCenter, { x: 0, y: 0 }, vp.twist) : vp.viewCenter;
  return {
    scale: s * paper.scale,
    ox: (vp.center.x - c.x * s) * paper.scale + paper.ox,
    oy: paper.oy + (c.y * s - vp.center.y) * paper.scale,
    ...(vp.twist ? { rot: vp.twist } : {}),
  };
}

/**
 * The passes of sheet `layout`. Windows come first, so the title block and
 * notes sit on top of the model; the window frames are not drawn (as when
 * plotting). Call it inside `withBlocks` when the drawing has inserts.
 */
export function sheetPasses(layout: string, model: readonly Entity[], paper: readonly Entity[], opts: { annoAllVisible?: boolean } = {}): ScenePass[] {
  const own = inDrawOrder(paper.filter((e) => spaceOf(e) === layout));
  const ordered = inDrawOrder(model.filter((e) => !spaceOf(e)));
  const out: ScenePass[] = [];
  for (const vp of own) {
    if (vp.type !== "viewport" || !(vp.scale > 0)) continue;
    const w = viewportModelWindow(vp);
    const scale = viewportAnnotationScale(vp);
    const entities: Entity[] = [];
    for (const raw of ordered) {
      if (sketchIdOf(raw) !== sketchIdOf(vp) || !viewportShowsLayer(vp, layerOf(raw))) continue;
      const e = annotatedFor(raw, scale, { allVisible: opts.annoAllVisible === true });
      if (!e) continue;
      const b = e.type === "line" && e.infinite ? null : kindBounds(e);
      if (b && (b.maxX < w.minX || b.minX > w.maxX || b.maxY < w.minY || b.minY > w.maxY)) continue;
      entities.push(e);
    }
    if (entities.length > 0) out.push({ entities, viewport: vp });
  }
  const onPaper = own.filter((e) => e.type !== "viewport");
  if (onPaper.length > 0) out.push({ entities: onPaper, viewport: null });
  return out;
}

/** The view `pass` is drawn in when the sheet is shown with `view`. */
export function passView(pass: ScenePass, view: View): View {
  return pass.viewport ? viewportScreenView(view, pass.viewport) : view;
}

/**
 * Runs `draw` with the pass's own view, clipped to its window. `size` is the canvas in CSS pixels; `draw` gets the size
 * that goes with its view, which is another one when the window is turned.
 */
export function withPass(ctx: CanvasRenderingContext2D, pass: ScenePass, view: View, size: { width: number; height: number }, draw: (v: View, size: { width: number; height: number }) => void): void {
  if (!pass.viewport) {
    draw(view, size);
    return;
  }
  ctx.save();
  ctx.beginPath();
  viewportOutline(pass.viewport).forEach((p, i) => {
    const s = worldToScreen(view, p);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.closePath();
  ctx.clip();
  const turned = turnCanvas(ctx, viewportScreenView(view, pass.viewport), size.width, size.height);
  draw(turned.view, { width: turned.width, height: turned.height });
  ctx.restore();
}

/** `opts` with the window's per-layer colour and linetype overrides on top. */
export function passOptions(pass: ScenePass, opts: DrawEntitiesOptions): DrawEntitiesOptions {
  const over = pass.viewport?.layerOverrides;
  if (!over) return opts;
  return {
    ...opts,
    colorOf: (e) => over[layerOf(e)]?.color ?? (opts.colorOf ? opts.colorOf(e) : ownColor(e)),
    linetypeOf: (e) => over[layerOf(e)]?.linetype ?? (opts.linetypeOf ? opts.linetypeOf(e) : e.linetype),
  };
}

/** Draws the passes back to front with the sheet (or the model) shown in `view`. */
export function drawPasses(ctx: CanvasRenderingContext2D, passes: readonly ScenePass[], view: View, opts: DrawEntitiesOptions): void {
  for (const pass of passes) withPass(ctx, pass, view, opts, (v, size) => drawEntities(ctx, pass.entities, v, { ...passOptions(pass, opts), ...size }));
}
