import { openSketchOf, sketchList, type Entity, type PlaneFrame } from "@sketchor/core";
import type { Model3D } from "../model3d/types";
import { doc, getActiveSession } from "../state/store";
import { usePart } from "./partStore";
import { stageShowsPart } from "./sketchUi";
import { boxOnPlane, edgesOnPlane, frameOfSketch } from "./stage";

/**
 * The part's edges laid flat on the open sketch, for object snap: a hole can be drawn on the middle of a boss. They are not in the
 * document, and nothing drawn from them follows the part later.
 */

let last: { model: Model3D; frame: string; edges: Entity[] } | null = null;

function shown(): { model: Model3D; frame: PlaneFrame } | null {
  if (!stageShowsPart()) return null;
  const part = usePart.getState().parts[getActiveSession().id];
  const sketch = sketchList(doc).find((s) => s.id === openSketchOf(doc));
  const frame = sketch && frameOfSketch(doc, sketch, part?.frames);
  return part?.model && frame ? { model: part.model, frame } : null;
}

export function partEdges(): readonly Entity[] {
  const now = shown();
  if (!now) return [];
  const frame = now.frame.join();
  if (last?.model !== now.model || last.frame !== frame) last = { model: now.model, frame, edges: edgesOnPlane(now.model, now.frame) };
  return last.edges;
}

/** What the part covers of the open sketch. */
partEdges.box = (): ReturnType<typeof boxOnPlane> | null => {
  const now = shown();
  return now && boxOnPlane(now.model.bounds, now.frame);
};
