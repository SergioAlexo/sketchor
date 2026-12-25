import type { Bounds } from "../dxf";
import { rotatePoint, type Point } from "../geometry";

const ORIGIN: Point = { x: 0, y: 0 };

/**
 * Screen mapping: sx = wx * scale + ox ; sy = -wy * scale + oy
 * (world Y grows upward, CAD convention). With `rot` the world point is
 * first turned about the world origin; only a twisted viewport has one (L-07).
 */
export interface View {
  scale: number;
  ox: number;
  oy: number;
  /** Radians, counterclockwise as seen on screen. */
  rot?: number;
}

export function worldToScreen(view: View, p: Point): Point {
  if (view.rot) p = rotatePoint(p, ORIGIN, view.rot);
  return { x: p.x * view.scale + view.ox, y: -p.y * view.scale + view.oy };
}

export function screenToWorld(view: View, p: Point): Point {
  const w = { x: (p.x - view.ox) / view.scale, y: (view.oy - p.y) / view.scale };
  return view.rot ? rotatePoint(w, ORIGIN, -view.rot) : w;
}

export function zoomAt(view: View, screen: Point, factor: number): View {
  const scale = Math.min(1000, Math.max(0.001, view.scale * factor));
  const f = scale / view.scale;
  return {
    ...view,
    scale,
    ox: screen.x - (screen.x - view.ox) * f,
    oy: screen.y - (screen.y - view.oy) * f,
  };
}

/** `view` turned to `rot`, with whatever shows at `screen` staying there. */
export function viewTurnedTo(view: View, rot: number, screen: Point): View {
  const at = screenToWorld(view, screen);
  const turned: View = { scale: view.scale, ox: 0, oy: 0, ...(rot ? { rot } : {}) };
  const now = worldToScreen(turned, at);
  return { ...turned, ox: screen.x - now.x, oy: screen.y - now.y };
}

/**
 * L-07: the drawing code maps points with a plain scale + offset, so a turned view is drawn by turning the canvas
 * instead. Turns `ctx` (the caller saves and restores it) and returns the plain view to draw with, plus the size of the
 * area that covers the `width` x `height` canvas in it. A view without a turn comes back as it is.
 */
export function turnCanvas(ctx: CanvasRenderingContext2D, view: View, width: number, height: number): { view: View; width: number; height: number } {
  if (!view.rot) return { view, width, height };
  const c = Math.cos(view.rot);
  const n = Math.sin(view.rot);
  // A screen point as the turned canvas knows it (screen Y is down, so counterclockwise is a negative canvas angle).
  const back = (x: number, y: number): Point => ({ x: x * c - y * n, y: x * n + y * c });
  const corners = [back(0, 0), back(width, 0), back(width, height), back(0, height)];
  const minX = Math.min(...corners.map((p) => p.x));
  const minY = Math.min(...corners.map((p) => p.y));
  ctx.rotate(-view.rot);
  ctx.translate(minX, minY);
  const o = back(view.ox, view.oy);
  return {
    view: { scale: view.scale, ox: o.x - minX, oy: o.y - minY },
    width: Math.max(...corners.map((p) => p.x)) - minX,
    height: Math.max(...corners.map((p) => p.y)) - minY,
  };
}

/** A view that frames `bb` within a `viewW` x `viewH` viewport, centered, with a fractional `padding` margin. */
export function fitToBounds(bb: Bounds, viewW: number, viewH: number, padding = 0.1): View {
  const w = Math.max(bb.maxX - bb.minX, 1e-6);
  const h = Math.max(bb.maxY - bb.minY, 1e-6);
  const scale = Math.min(1000, Math.max(0.001, Math.min(viewW / w, viewH / h) * (1 - padding)));
  const cx = (bb.minX + bb.maxX) / 2;
  const cy = (bb.minY + bb.maxY) / 2;
  return { scale, ox: viewW / 2 - cx * scale, oy: viewH / 2 + cy * scale };
}

/** Smallest 1/2/5*10^n grid step that is at least minPx on screen. */
export function gridStep(scale: number, minPx = 24): number {
  const raw = minPx / scale;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) {
    if (mag * m >= raw) return mag * m;
  }
  return mag * 10;
}
