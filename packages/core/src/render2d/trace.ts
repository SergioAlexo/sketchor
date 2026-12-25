import { ownColor, type Entity } from "../entities";
import { layoutOf } from "../dimensions/resolve";
import type { Point } from "../geometry";
import { insertContents } from "../kinds/insert";
import { kindTessellate } from "../kinds/registry";
import { builtinLinetype, effectiveLtscale, screenDashPattern } from "../linetypes";
import { drawEntity, drawFillHatch, type DrawEnv } from "./entity";
import { entityOpacity } from "../transparency";
import { worldToScreen, type View } from "./view";

/**
 * E-05: an entity part-way through being drawn, as if by a pen: each of its
 * strokes runs from its start to `f` of its length. What has no stroke of its
 * own (text, hatches, images, point marks) fades in instead.
 */

/** The first `f` (0…1) of a run of points, measured along it; the last point is where the pen is. */
export function partialRun(run: readonly Point[], f: number): Point[] {
  if (!(f > 0) || run.length < 2) return [];
  if (f >= 1) return run.slice();
  let total = 0;
  for (let i = 1; i < run.length; i++) total += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
  let left = total * f;
  const out: Point[] = [run[0]];
  for (let i = 1; i < run.length; i++) {
    const a = run[i - 1];
    const b = run[i];
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    if (l >= left) {
      const k = l > 0 ? left / l : 0;
      out.push({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
      break;
    }
    left -= l;
    out.push(b);
  }
  return out;
}

/** How far a traced curve may stray from the true one, in pixels: anything visible would jump when the finished entity takes over. */
const TRACE_TOLERANCE_PX = 0.05;

const runsCache = new WeakMap<Entity, { tol: number; runs: Point[][] | null }>();

/** The strokes a pen would draw for `e` (world units), or null when it has none and fades in. Not for inserts, whose parts are traced one by one. */
export function traceRuns(e: Entity, tol: number): Point[][] | null {
  const hit = runsCache.get(e);
  if (hit && hit.tol === tol) return hit.runs;
  let runs: Point[][] | null = null;
  if (e.type === "dimension") runs = layoutOf(e).lines;
  else if (e.type !== "text" && e.type !== "mtext" && e.type !== "hatch" && e.type !== "image" && e.type !== "point" && !(e.type === "line" && e.infinite)) runs = kindTessellate(e, tol);
  runs = runs?.filter((r) => r.length >= 2) ?? null;
  if (runs?.length === 0) runs = null;
  runsCache.set(e, { tol, runs });
  return runs;
}

/** `drawEntity` (and its `fill` tint) with the entity `f` of the way drawn; at 1 it is exactly the finished entity. */
export function drawEntityTraced(
  ctx: CanvasRenderingContext2D,
  view: View,
  e: Entity,
  color: string,
  lineWidth: number,
  env: DrawEnv,
  f: number,
  linetypeName: string | undefined = e.linetype,
  ltscale = 1,
): void {
  if (!(f > 0)) return;
  if (f >= 1) {
    if (e.fill) drawFillHatch(ctx, view, e, e.fill);
    drawEntity(ctx, view, e, color, lineWidth, env, linetypeName, ltscale);
    return;
  }
  if (e.type === "insert") {
    const plain = color === (ownColor(e) ?? env.ink);
    for (const part of insertContents(e)) drawEntityTraced(ctx, view, part, plain ? (part.color ?? color) : color, lineWidth, env, f, part.linetype ?? linetypeName, ltscale);
    return;
  }
  const runs = traceRuns(e, TRACE_TOLERANCE_PX / view.scale);
  const faded = (alpha: number): void => {
    const before = ctx.globalAlpha;
    ctx.globalAlpha = before * alpha;
    drawEntity(ctx, view, e, color, lineWidth, env, linetypeName, ltscale);
    ctx.globalAlpha = before;
  };
  if (!runs) {
    faded(f);
    return;
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  // The dashes start where the stroke does, so they stay put while the pen moves on.
  ctx.setLineDash(e.type === "dimension" ? [] : screenDashPattern(builtinLinetype(linetypeName).pattern, effectiveLtscale(ltscale, e), view.scale));
  ctx.beginPath();
  for (const run of runs) {
    partialRun(run, f).forEach((p, i) => {
      const s = worldToScreen(view, p);
      if (i === 0) ctx.moveTo(s.x, s.y);
      else ctx.lineTo(s.x, s.y);
    });
  }
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha * entityOpacity(e);
  ctx.stroke();
  ctx.globalAlpha = alpha;
  ctx.setLineDash([]);
  // Arrow heads and the value come up as the lines finish.
  if (e.type === "dimension" && f > 0.6) faded((f - 0.6) / 0.4);
}
