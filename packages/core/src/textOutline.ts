import type { Entity, PolylineEntity, TextEntity } from "./entities";
import { newEntityId } from "./entities";
import { textToStrokes } from "./font";
import type { Point } from "./geometry";
import { alignOffset } from "./textStyle";
import { ttfTextOutlines, type TtfFont } from "./ttf";

/**
 * SV-05: a text as single-stroke polylines, for output that cannot carry text (laser / CAM SVG). Alignment, width
 * factor, oblique and rotation are applied; the entity's layer, colour and construction flag are kept. Null when
 * any character has no stroke glyph: an engraving with letters silently missing is worse than none.
 */
export function textAsStrokes(e: TextEntity): Entity[] | null {
  const characters = [...e.text].filter((c) => c.trim() !== "");
  if (characters.length === 0 || characters.some((c) => textToStrokes(c, { x: 0, y: 0 }, 1, 0).length === 0)) return null;
  const local = textToStrokes(e.text, { x: 0, y: 0 }, e.height, 0);
  const widthFactor = e.widthFactor && e.widthFactor > 0 ? e.widthFactor : 1;
  const lean = Math.tan(((e.oblique ?? 0) * Math.PI) / 180);
  const width = local.reduce((m, s) => s.reduce((w, p) => Math.max(w, p.x), m), 0) * widthFactor;
  const { fx, fy } = alignOffset(e.halign, e.valign);
  const cos = Math.cos(e.rotation);
  const sin = Math.sin(e.rotation);
  const place = (p: Point): Point => {
    const x = p.x * widthFactor + p.y * lean + fx * width;
    const y = p.y + fy * e.height;
    return { x: e.at.x + x * cos - y * sin, y: e.at.y + x * sin + y * cos };
  };
  return local.map(
    (stroke): PolylineEntity => ({
      id: newEntityId(),
      type: "polyline",
      ...(e.layer !== undefined ? { layer: e.layer } : {}),
      ...(e.color !== undefined ? { color: e.color } : {}),
      ...(e.construction ? { construction: true } : {}),
      ...(e.drawOrder !== undefined ? { drawOrder: e.drawOrder } : {}),
      points: stroke.map(place),
      closed: false,
    }),
  );
}

/**
 * D-01: a text as the closed letter outlines of a loaded TrueType font (laser cutting, exploded text): alignment,
 * width factor, oblique and rotation applied like {@link textAsStrokes}, one closed polyline per contour (holes of
 * letters such as "o" included). Null when the font lacks a glyph for any character.
 */
export function textAsOutlines(e: TextEntity, font: TtfFont): Entity[] | null {
  const { rings, width: w, missing } = ttfTextOutlines(font, e.text, e.height);
  if (missing.length > 0 || rings.length === 0) return null;
  const widthFactor = e.widthFactor && e.widthFactor > 0 ? e.widthFactor : 1;
  const lean = Math.tan(((e.oblique ?? 0) * Math.PI) / 180);
  const width = w * widthFactor;
  const { fx, fy } = alignOffset(e.halign, e.valign);
  const cos = Math.cos(e.rotation);
  const sin = Math.sin(e.rotation);
  const place = (p: Point): Point => {
    const x = p.x * widthFactor + p.y * lean + fx * width;
    const y = p.y + fy * e.height;
    return { x: e.at.x + x * cos - y * sin, y: e.at.y + x * sin + y * cos };
  };
  return rings.map(
    (ring): PolylineEntity => ({
      id: newEntityId(),
      type: "polyline",
      ...(e.layer !== undefined ? { layer: e.layer } : {}),
      ...(e.color !== undefined ? { color: e.color } : {}),
      ...(e.construction ? { construction: true } : {}),
      ...(e.drawOrder !== undefined ? { drawOrder: e.drawOrder } : {}),
      points: ring.map(place),
      closed: true,
    }),
  );
}
