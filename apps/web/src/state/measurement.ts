import { arcSweep, dist, entityLength, polylineLength, type ClosedRegion, type Entity, type EntityId, type Point } from "@sketchor/core";
import { t } from "../i18n";
import { formatArea, formatLength, type DisplayUnit } from "../units";

/**
 * A live or frozen result from the measure tool. `distance` is the original
 * two-point mode (now also carrying delta X/Y); the rest cover clicking an
 * entity or a closed area directly instead of picking two points.
 */
export type MeasureResult =
  | { kind: "distance"; a: Point; b: Point }
  /** `shape`: what to highlight when `ids` are not in the document (a piece of a block tapped in view mode). */
  | { kind: "length"; ids: EntityId[]; total: number; shape?: Entity }
  | { kind: "radius"; id: EntityId; center: Point; radius: number; arcLength?: number }
  | { kind: "area"; region: ClosedRegion };

function wrapDeg(deg: number): number {
  let d = deg % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return d;
}

/** Plain-text rendering of a measurement (status bar readout, and what Ctrl+C copies). `referenceAngleDeg` is the measure tool's Ctrl-clicked reference edge, if any. */
export function measurementText(m: MeasureResult, unit: DisplayUnit, referenceAngleDeg: number | null = null): string {
  switch (m.kind) {
    case "distance": {
      const d = dist(m.a, m.b);
      const dx = Math.abs(m.b.x - m.a.x);
      const dy = Math.abs(m.b.y - m.a.y);
      const angle = (Math.atan2(m.b.y - m.a.y, m.b.x - m.a.x) * 180) / Math.PI;
      const angleText = referenceAngleDeg === null ? "" : `  ${t("measure.edgeAngle", { angle: wrapDeg(angle - referenceAngleDeg).toFixed(2) })}`;
      return t("measure.distance", { distance: formatLength(d, unit), dx: formatLength(dx, unit), dy: formatLength(dy, unit) }) + angleText;
    }
    case "length":
      return m.ids.length > 1
        ? t("measure.totalLength", { length: formatLength(m.total, unit), count: m.ids.length })
        : t("measure.length", { length: formatLength(m.total, unit) });
    case "radius":
      return (
        t("measure.radius", { radius: formatLength(m.radius, unit), diameter: formatLength(m.radius * 2, unit) }) +
        (m.arcLength !== undefined ? `  ${t("measure.arcLength", { length: formatLength(m.arcLength, unit) })}` : "")
      );
    case "area": {
      let perimeter = 0;
      const pts = m.region.points;
      for (let i = 0; i < pts.length; i++) perimeter += dist(pts[i], pts[(i + 1) % pts.length]);
      return t("measure.area", { area: formatArea(m.region.area, unit), perimeter: formatLength(perimeter, unit) });
    }
  }
}

/**
 * The natural dimension of a single entity — length for a line/polyline,
 * radius/diameter(+arc length) for a circle/arc — same shape the measure
 * tool's Alt-click ("whole entity") gesture produces. Null for entity types
 * with no natural length (text, image, point, dimension). Powers the select
 * tool's click-to-copy readout: selecting one line or circle/arc shows its
 * size without switching to the measure tool at all.
 */
export function entityMeasurement(entity: Entity): MeasureResult | null {
  switch (entity.type) {
    case "line":
      return { kind: "length", ids: [entity.id], total: dist(entity.a, entity.b) };
    case "polyline":
      return { kind: "length", ids: [entity.id], total: polylineLength(entity) };
    case "circle":
      return { kind: "radius", id: entity.id, center: entity.center, radius: entity.radius };
    case "arc":
      return {
        kind: "radius",
        id: entity.id,
        center: entity.center,
        radius: entity.radius,
        arcLength: entity.radius * arcSweep(entity.startAngle, entity.endAngle, entity.ccw),
      };
    case "ellipse":
    case "spline": {
      const total = entityLength(entity);
      return total === null ? null : { kind: "length", ids: [entity.id], total };
    }
    default:
      return null;
  }
}
