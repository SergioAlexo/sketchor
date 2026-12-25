import { CommandBus, type Command } from "../commands";
import { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { translated } from "../entities";
import { boundsOf, type Bounds } from "../dxf";
import { planLayoutFromModel } from "../layouts/fromModel";
import { planSheetSet } from "../layouts/titleBlock";
import type { PaperSpec } from "../layouts/types";
import type { LayerRecord } from "../tables";
import type { ProjectableEdge, V3 } from "./outline";
import { projectView, type ProjectMesh } from "./view";

/**
 * A drawing out of projected views (DR-04): the standard three views lined up
 * on one sheet, and the commands that put visible and hidden lines on their
 * own layers.
 *
 * Third angle (US, Canada) puts each view on the side it was seen from: top
 * above the front, right to its right. First angle (ISO, most of Europe) puts
 * it on the far side: top below, right to the left. The views themselves are
 * the same; swapping the layout by mistake makes a mirrored part.
 */

export const VISIBLE_LAYER = "VISIBLE";
export const HIDDEN_LAYER = "HIDDEN";

export type ProjectionAngle = "first" | "third";

/** The named views, Z up: the direction toward the viewer and what is up on paper. */
export const STANDARD_VIEWS = {
  front: { dir: [0, -1, 0], up: [0, 0, 1] },
  top: { dir: [0, 0, 1], up: [0, 1, 0] },
  right: { dir: [1, 0, 0], up: [0, 0, 1] },
  iso: { dir: [1, -1, 1], up: [0, 0, 1] },
} as const satisfies Record<string, { dir: V3; up: V3 }>;

export interface ViewSheet {
  visible: Entity[];
  hidden: Entity[];
}

export interface ThreeViews extends ViewSheet {
  /** Where each view landed. */
  frames: Record<"front" | "top" | "right", Bounds>;
}

/** Front, top and right view of a model, aligned, lower left corner at 0,0. Null when there is nothing to draw. */
export function threeViews(
  mesh: ProjectMesh,
  edges: ProjectableEdge[],
  opts: { angle: ProjectionAngle; gap?: number; points?: ArrayLike<number> },
): ThreeViews | null {
  const names = ["front", "top", "right"] as const;
  const seen = names.map((name) => {
    const { dir, up } = STANDARD_VIEWS[name];
    const r = projectView(mesh, edges, [...dir], { up: [...up], layer: VISIBLE_LAYER, hiddenLayer: HIDDEN_LAYER, keepOrigin: true, points: opts.points })!;
    return { r, b: boundsOf([...r.entities, ...r.hidden]) };
  });
  const [front, top, right] = seen.map((s) => s.b);
  if (!front || !top || !right) return null;
  const size = (b: Bounds) => Math.max(b.maxX - b.minX, b.maxY - b.minY);
  const gap = opts.gap ?? 0.2 * Math.max(size(front), size(top), size(right));
  const third = opts.angle === "third";
  // Front and top share the model's X, front and right its Z: only the other direction moves.
  const move = [
    { x: 0, y: 0 },
    { x: 0, y: third ? front.maxY + gap - top.minY : front.minY - gap - top.maxY },
    { x: third ? front.maxX + gap - right.minX : front.minX - gap - right.maxX, y: 0 },
  ];
  const x0 = Math.min(front.minX, right.minX + move[2].x), y0 = Math.min(front.minY, top.minY + move[1].y);
  const out: ThreeViews = { visible: [], hidden: [], frames: {} as ThreeViews["frames"] };
  names.forEach((name, i) => {
    const dx = move[i].x - x0, dy = move[i].y - y0;
    const b = seen[i].b!;
    out.frames[name] = { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy };
    for (const e of seen[i].r.entities) out.visible.push(translated(e, dx, dy));
    for (const e of seen[i].r.hidden) out.hidden.push(translated(e, dx, dy));
  });
  return out;
}

/**
 * One undoable step that draws a view into an empty drawing: solid lines on
 * layer VISIBLE and, when asked for, dashed ones on HIDDEN. The linetype scale
 * follows the size of the view, so a watch part and a trailer both read as
 * dashed.
 */
export function viewCommand(sheet: ViewSheet, opts: { hidden: boolean }): Command {
  const layers: LayerRecord[] = [{ name: VISIBLE_LAYER, visible: true, lineweight: 0.35 }];
  if (opts.hidden) layers.push({ name: HIDDEN_LAYER, visible: true, linetype: "HIDDEN", lineweight: 0.18 });
  const entities = opts.hidden ? [...sheet.visible, ...sheet.hidden] : sheet.visible;
  const commands: Command[] = layers.map((record) => ({ type: "put-table-record", table: "layers", record }));
  const b = opts.hidden && sheet.hidden.length > 0 ? boundsOf(entities) : null;
  if (b) commands.push({ type: "set-settings", patch: { ltscale: dashScale(Math.max(b.maxX - b.minX, b.maxY - b.minY)) } });
  for (const entity of entities) commands.push({ type: "add-entity", entity });
  return { type: "batch", commands };
}

/**
 * `viewCommand` plus a paper sheet that shows the views at the largest standard scale that fits, with a title
 * block whose Scale field reads that scale. `layout` is null when the sheet is too small to hold anything; the
 * drawing itself is made either way.
 */
export function viewSheetCommand(sheet: ViewSheet, opts: { hidden: boolean; paper: PaperSpec; title: string }): { command: Command; layout: string | null; scale: number } {
  const draw = viewCommand(sheet, opts);
  // Planned on a scratch copy, so the views and their sheet come out as one step.
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute(draw);
  const plan = planLayoutFromModel(doc, { paper: opts.paper });
  if (!plan) return { command: draw, layout: null, scale: 1 };
  for (const c of plan.commands) bus.execute(c);
  const titled = planSheetSet(doc, {}, { [plan.layoutName]: { title: opts.title } });
  return { command: { type: "batch", commands: [draw, ...plan.commands, ...titled] }, layout: plan.layoutName, scale: plan.scale };
}

/** About 40 HIDDEN dashes (4.5 mm each at scale 1) across the drawing, rounded to 1, 2 or 5 times a power of ten. */
function dashScale(extent: number): number {
  const want = extent / (40 * 4.5);
  if (!(want > 0) || !Number.isFinite(want)) return 1;
  const ten = 10 ** Math.floor(Math.log10(want));
  const m = want / ten;
  return Number(((m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * ten).toPrecision(1));
}
