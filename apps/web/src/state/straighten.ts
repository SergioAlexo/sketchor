import { centroidOfEntities, mid, polylineSegments, reduceToHalfTurn, type Entity, type EntityId, type Point } from "@sketchor/core";

export type StraightenAxis = "horizontal" | "vertical";
export type StraightenPivot = "center" | "edge-mid" | "edge-start";

/**
 * The pivot the straighten tool rotates the whole selection about,
 * matching the pivot-mode toggle from the spec (selection center by
 * default, or a point on the reference edge itself).
 */
function straightenPivotPoint(mode: StraightenPivot, selectionEntities: Entity[], edge: { a: Point; b: Point }): Point {
  switch (mode) {
    case "edge-mid":
      return mid(edge.a, edge.b);
    case "edge-start":
      return edge.a;
    case "center":
    default:
      return centroidOfEntities(selectionEntities);
  }
}

/**
 * The straighten tool's reference edge as a plain `{a, b}` segment — either a
 * whole line, or one straight (non-bulged) segment of a polyline, picked by
 * {@link referenceEdgeSegment} when the user clicked it. Null for anything
 * that isn't a valid straight edge (a curved polyline segment, an out-of-range
 * segment index after the polyline was edited, or any other entity type).
 */
function referenceEdgeSegmentPoints(ref: Entity, segment: number | null): { a: Point; b: Point } | null {
  if (ref.type === "line") return { a: ref.a, b: ref.b };
  if (ref.type === "polyline") {
    const segs = polylineSegments(ref);
    const s = segs[segment ?? 0];
    if (!s || s.bulge !== 0) return null;
    return { a: s.a, b: s.b };
  }
  return null;
}

export interface StraightenPlan {
  ids: EntityId[];
  pivot: Point;
  rotation: number;
}

export interface StraightenInput {
  selection: EntityId[];
  edgeId: EntityId | null;
  /** Which segment of a polyline reference; null = the first. */
  segment: number | null;
  axis: StraightenAxis;
  pivot: StraightenPivot;
}

/**
 * The rigid rotation the straighten tool would apply right now: one pivot,
 * one angle, for the whole selection — the smallest turn that lands the
 * reference edge on the chosen axis. Null when there's no valid reference
 * edge picked yet. Shared by the live dashed preview and the commit.
 */
export function straightenTransform(get: (id: EntityId) => Entity | undefined, input: StraightenInput): StraightenPlan | null {
  const { selection, edgeId } = input;
  if (!edgeId || !selection.includes(edgeId)) return null;
  const ref = get(edgeId);
  if (!ref) return null;
  const edge = referenceEdgeSegmentPoints(ref, input.segment);
  if (!edge) return null;

  const selectionEntities = selection.map((id) => get(id)).filter((e): e is Entity => !!e);
  if (selectionEntities.length === 0) return null;

  const currentAngle = Math.atan2(edge.b.y - edge.a.y, edge.b.x - edge.a.x);
  const target = input.axis === "horizontal" ? 0 : Math.PI / 2;
  const rotation = reduceToHalfTurn(target - currentAngle);
  return { ids: selection, pivot: straightenPivotPoint(input.pivot, selectionEntities, edge), rotation };
}
