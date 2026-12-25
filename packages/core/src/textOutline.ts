import { shownText } from "./dimensions/context";
import type { Entity, PolylineEntity, TextEntity } from "./entities";
import { newEntityId } from "./entities";
import { textToStrokes } from "./font";
import type { Point } from "./geometry";
import { alignOffset, textStyleOf } from "./textStyle";
import type { Command } from "./commands";
import type { SketchDocument } from "./document";
import { explodeMText } from "./mtext/explode";
import { spaceOf } from "./layouts/types";
import { ttfFontFor, ttfTextOutlines, type TtfFont } from "./ttf";
import { shxFontFor, shxTextStrokes, type ShxFont } from "./shx";

/**
 * SV-05: a text as single-stroke polylines, for output that cannot carry text (laser / CAM SVG). Alignment, width
 * factor, oblique and rotation are applied; the entity's layer, colour and construction flag are kept. Null when
 * any character has no stroke glyph: an engraving with letters silently missing is worse than none.
 */
export function textAsStrokes(e: TextEntity): Entity[] | null {
  const characters = [...shownText(e.text)].filter((c) => c.trim() !== "");
  if (characters.length === 0 || characters.some((c) => textToStrokes(c, { x: 0, y: 0 }, 1, 0).length === 0)) return null;
  const local = textToStrokes(shownText(e.text), { x: 0, y: 0 }, e.height, 0);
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
      ...(e.transparency !== undefined ? { transparency: e.transparency } : {}),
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
  const { rings, width: w, missing } = ttfTextOutlines(font, shownText(e.text), e.height);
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
      ...(e.transparency !== undefined ? { transparency: e.transparency } : {}),
      points: ring.map(place),
      closed: true,
    }),
  );
}

/** D-01: a text in a loaded SHX shape font as its single-stroke lettering, placed like {@link textAsStrokes}. Null when a character has no shape. */
export function textAsShxStrokes(e: TextEntity, font: ShxFont): Entity[] | null {
  const { strokes, width: w, missing } = shxTextStrokes(font, shownText(e.text), e.height);
  if (missing.length > 0 || strokes.length === 0) return null;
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
  return strokes.map(
    (s): PolylineEntity => ({
      id: newEntityId(),
      type: "polyline",
      ...(e.layer !== undefined ? { layer: e.layer } : {}),
      ...(e.color !== undefined ? { color: e.color } : {}),
      ...(e.construction ? { construction: true } : {}),
      ...(e.drawOrder !== undefined ? { drawOrder: e.drawOrder } : {}),
      ...(e.transparency !== undefined ? { transparency: e.transparency } : {}),
      points: s.map(place),
      closed: false,
    }),
  );
}

/**
 * The geometry a text becomes where text cannot go (laser SVG, TXTEXP), given its style's font value: a loaded
 * TrueType font's outlines, a loaded SHX font's strokes, else the built-in stroke font. Null when none can draw it.
 */
export function textAsGeometry(e: TextEntity, styleFont: string | undefined): Entity[] | null {
  const ttf = ttfFontFor(styleFont);
  const shx = ttf ? undefined : styleFont?.startsWith("shx:") ? shxFontFor(styleFont) : undefined;
  return (ttf && textAsOutlines(e, ttf)) || (shx && textAsShxStrokes(e, shx)) || textAsStrokes(e);
}

/**
 * D-01: texts whose style names a *loaded* font (TrueType outlines / SHX strokes) replaced by that lettering, the
 * rest untouched - for writers that otherwise set every text in their own standard font (PDF Helvetica, EPS).
 */
export function withLoadedFontLettering(entities: Entity[], styles: readonly { name: string; font: string }[] | undefined): Entity[] {
  if (!styles || styles.length === 0 || !entities.some((e) => e.type === "text" && e.style)) return entities;
  return entities.flatMap((e) => {
    if (e.type !== "text" || !e.style) return [e];
    const font = styles.find((s) => s.name === e.style)?.font;
    const ttf = ttfFontFor(font);
    const shx = !ttf && font?.startsWith("shx:") ? shxFontFor(font) : undefined;
    const geo = (ttf && textAsOutlines(e, ttf)) || (shx && textAsShxStrokes(e, shx)) || null;
    return geo ?? [e];
  });
}

/**
 * D-01 TXTEXP: the selected texts (and paragraph texts, line by line) replaced by geometry - the letter outlines of
 * their style's loaded TrueType font, else single-stroke lettering. One undo step. A text with a character neither
 * font can draw is left alone and counted in `skipped`, so nothing is silently lost.
 */
export function explodeTextCommands(doc: SketchDocument, ids: readonly string[]): { command: Command | null; exploded: number; skipped: number } {
  const out: Command[] = [];
  const gone: string[] = [];
  let exploded = 0;
  let skipped = 0;
  for (const id of ids) {
    const e = doc.get(id);
    if (!e || (e.type !== "text" && e.type !== "mtext")) continue;
    const texts = e.type === "text" ? [e] : explodeMText(e).filter((p): p is TextEntity => p.type === "text");
    const others = e.type === "mtext" ? explodeMText(e).filter((p) => p.type !== "text") : [];
    const parts: Entity[] = [];
    let ok = true;
    for (const t of texts) {
      const geo = textAsGeometry(t, textStyleOf(t.style ? doc.getRecord("textStyles", t.style) : undefined).font);
      if (!geo) {
        ok = false;
        break;
      }
      parts.push(...geo);
    }
    if (!ok) {
      skipped++;
      continue;
    }
    exploded++;
    gone.push(id);
    const space = spaceOf(e);
    for (const p of [...parts, ...others.map((o) => ({ ...o, id: newEntityId() }))]) out.push({ type: "add-entity", entity: space ? ({ ...p, space } as Entity) : p });
  }
  if (gone.length === 0) return { command: null, exploded, skipped };
  return { command: { type: "batch", commands: [{ type: "delete-entities", ids: gone }, ...out] }, exploded, skipped };
}
