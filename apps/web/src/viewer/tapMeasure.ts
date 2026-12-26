import { insertContents, kindHitDistance, layerOf, type Entity, type Point } from "@sketchor/core";
import { entityMeasurement, type MeasureResult } from "../state/measurement";

/**
 * What a tap measures in view mode. Pure: Viewport.tsx supplies the visible
 * shapes and the finger-sized reach.
 */

/** Snap reach of a fingertip, in pixels (a mouse gets the usual SNAP_PX). */
export const TOUCH_SNAP_PX = 24;
/** How far from a line a fingertip may land and still mean that line, in pixels. */
export const TOUCH_HIT_PX = 14;

/** The first point is placed and the second is awaited. */
export function awaitingSecondPoint(m: MeasureResult | null): boolean {
  return m?.kind === "distance" && m.a.x === m.b.x && m.a.y === m.b.y;
}

/** Point-to-point: the first tap starts, the second finishes, the third starts over. */
export function nextDistance(current: MeasureResult | null, p: Point): MeasureResult {
  if (current?.kind === "distance" && awaitingSecondPoint(current)) return { kind: "distance", a: current.a, b: p };
  return { kind: "distance", a: p, b: p };
}

/**
 * The size of the nearest thing within `tol` that has one. Text, pictures and
 * hatches have none, so they never hide the line beside them; a block answers
 * with the piece of it that was tapped.
 */
export function measureAt(shapes: readonly Entity[], world: Point, tol: number, hiddenLayers: ReadonlySet<string> = new Set()): MeasureResult | null {
  let best: { d: number; m: MeasureResult } | null = null;
  const consider = (e: Entity): void => {
    const d = kindHitDistance(e, world);
    if (!(d <= tol) || (best && d >= best.d)) return;
    if (e.type === "insert") {
      for (const part of insertContents(e)) if (!hiddenLayers.has(layerOf(part))) consider(part);
      return;
    }
    const m = entityMeasurement(e);
    if (m) best = { d, m: m.kind === "length" ? { ...m, shape: e } : m };
  };
  for (const e of shapes) consider(e);
  return (best as { d: number; m: MeasureResult } | null)?.m ?? null;
}
