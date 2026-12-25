import { shownText } from "../dimensions/context";
import type { DimensionEntity, Entity, TextEntity } from "../entities";
import { entityPoints, ownColor, textWidth } from "../entities";
import type { Point } from "../geometry";
import { insertContents } from "../kinds/insert";
import { builtinLinetype, effectiveLtscale, screenDashPattern } from "../linetypes";
import { flowSegment, type MTextPart } from "../mtext/flow";
import { layoutMText } from "../mtext/layout";
import { layoutOf } from "../dimensions/resolve";
import "../dimensions/arrowBlock";
import { dimTextEntities } from "../dimensions/explode";
import { dimRunColor, dimTextFillBox, type DimLayout } from "../dimensions/layout";
import { shxFontFor, type ShxFont } from "../shx";
import { textAsShxStrokes } from "../textOutline";
import type { TableRecord } from "../tables";
import { canvasFontFamily, resolveTextLook } from "../textStyle";
import { GREEK_TEXT_PX } from "./cull";
import { drawHatchEntity } from "./hatch";
import { traceStroke } from "./strokeBatch";
import { entityOpacity } from "../transparency";
import { turnCanvas, worldToScreen, type View } from "./view";

/**
 * E-01: Canvas 2D drawing of one entity, shared by the app's viewport, the
 * embed (`<sketchor-view>` 2D) and anything else that draws a drawing. Pure
 * apart from the canvas: everything the app used to read from its own
 * module state (theme colours, the document's text styles, decoded images)
 * comes in through {@link DrawEnv}.
 */
export interface DrawEnv {
  /** The default entity colour (theme `canvas.entity`). An insert part keeps its own colour only while the insert is drawn in this one. */
  ink: string;
  /** The canvas background (theme `canvas.bg`), behind MTEXT with a background mask. */
  bg: string;
  /** D-01: a text style by name (the document's `textStyles` table). */
  textStyle?: (name: string) => TableRecord | undefined;
  /** A decoded bitmap for an image entity, or null while it isn't ready (a dashed frame is drawn instead). */
  image?: (dataUrl: string) => CanvasImageSource | null;
  /** AI-01: a screen dash (px) for every outline in place of its linetype, for a preview that must read as one. */
  dash?: readonly number[];
}

const shxCache = new WeakMap<TextEntity, { key: string; strokes: Point[][] | null }>();

/** A text's SHX lettering in world coordinates, cached per entity object and font / shape (null: a character has no shape). */
function shxCanvasStrokes(e: TextEntity, font: ShxFont, widthFactor: number, oblique: number): Point[][] | null {
  const key = `${font.name}|${widthFactor}|${oblique}`;
  const hit = shxCache.get(e);
  if (hit && hit.key === key) return hit.strokes;
  const geo = textAsShxStrokes({ ...e, widthFactor, oblique }, font);
  const strokes = geo ? geo.map((g) => (g.type === "polyline" ? g.points : [])) : null;
  shxCache.set(e, { key, strokes });
  return strokes;
}

const dimTextCache = new WeakMap<DimensionEntity, { key: string; texts: TextEntity[] }>();

/** A dimension's texts as TEXT entities, the same objects until they change, so their lettering stays cached. */
function styledDimText(e: DimensionEntity, layout: DimLayout): TextEntity[] {
  const texts = dimTextEntities(e, layout);
  const key = JSON.stringify(texts);
  const hit = dimTextCache.get(e);
  if (hit?.key === key) return hit.texts;
  dimTextCache.set(e, { key, texts });
  return texts;
}

/** Traces `pts` (world) into the current path, screen-mapped. */
function tracePath(ctx: CanvasRenderingContext2D, view: View, pts: readonly { x: number; y: number }[], close = false): void {
  pts.forEach((pt, i) => {
    const s = worldToScreen(view, pt);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  if (close) ctx.closePath();
}

/**
 * Draws `entity` in `color`. `linetypeName` is BYLAYER-resolved by a caller
 * that has a document to resolve against; transient, document-less entities
 * (tool and grip previews) fall back to the entity's own linetype.
 */
export function drawEntity(
  ctx: CanvasRenderingContext2D,
  view: View,
  entity: Entity,
  color: string,
  lineWidth: number,
  env: DrawEnv,
  linetypeName: string | undefined = entity.linetype,
  ltscale = 1,
): void {
  if (view.rot) {
    ctx.save();
    drawEntity(ctx, turnCanvas(ctx, view, 0, 0).view, entity, color, lineWidth, env, linetypeName, ltscale);
    ctx.restore();
    return;
  }
  const opacity = entity.type === "hatch" ? 1 : entityOpacity(entity); // a hatch applies its own
  if (opacity < 1) {
    ctx.save();
    ctx.globalAlpha *= opacity;
    drawOpaque(ctx, view, entity, color, lineWidth, env, linetypeName, ltscale);
    ctx.restore();
    return;
  }
  drawOpaque(ctx, view, entity, color, lineWidth, env, linetypeName, ltscale);
}

function drawOpaque(ctx: CanvasRenderingContext2D, view: View, entity: Entity, color: string, lineWidth: number, env: DrawEnv, linetypeName: string | undefined, ltscale: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;

  if (entity.type === "insert") {
    // B-01: draw what the block stands for; a sub-entity keeps its own colour unless the instance is highlighted.
    const plain = color === (ownColor(entity) ?? env.ink);
    for (const part of insertContents(entity)) {
      if (part.fill) drawFillHatch(ctx, view, part, part.fill);
      drawEntity(ctx, view, part, plain ? (part.color ?? color) : color, lineWidth, env, part.linetype ?? linetypeName, ltscale);
    }
    return;
  }

  if (entity.type === "hatch") {
    drawHatchEntity(ctx, view, entity, color, lineWidth);
    return;
  }

  if (entity.type === "text") {
    const p = worldToScreen(view, entity.at);
    const px = entity.height * view.scale;
    if (px < GREEK_TEXT_PX) {
      // Greeked: a faint stroke where the string sits, so a zoomed-out sheet keeps its texture without drawing glyphs nobody can read.
      const w = textWidth(shownText(entity.text), entity.height) * view.scale;
      const x0 = entity.halign === "center" ? -w / 2 : entity.halign === "right" ? -w : 0;
      const yMid = entity.valign === "top" ? px / 2 : entity.valign === "middle" ? 0 : -px / 2;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-entity.rotation);
      ctx.globalAlpha *= 0.6;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, px * 0.6);
      ctx.beginPath();
      ctx.moveTo(x0, yMid);
      ctx.lineTo(x0 + w, yMid);
      ctx.stroke();
      ctx.restore();
      return;
    }
    // D-01: the named style's font/shape, with the entity's own overrides on top.
    const look = resolveTextLook(entity, env.textStyle);
    // A loaded SHX shape font draws its own single-stroke lettering (what laser SVG and TXTEXP produce).
    const shx = look.font.startsWith("shx:") ? shxFontFor(look.font) : undefined;
    const strokes = shx ? shxCanvasStrokes({ ...entity, text: shownText(entity.text) }, shx, look.widthFactor, look.oblique) : null;
    if (strokes) {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.setLineDash([]);
      ctx.beginPath();
      for (const s of strokes) tracePath(ctx, view, s);
      ctx.stroke();
      return;
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-entity.rotation); // world CCW → screen CW
    ctx.fillStyle = color;
    ctx.textBaseline = entity.valign === "middle" ? "middle" : entity.valign === "top" ? "top" : entity.valign === "bottom" ? "bottom" : "alphabetic";
    ctx.textAlign = entity.halign ?? "left";
    ctx.font = `${Math.max(1, entity.height * view.scale)}px ${canvasFontFamily(look.font)}`;
    if (look.oblique) ctx.transform(1, 0, -Math.tan((look.oblique * Math.PI) / 180), 1, 0, 0);
    if (look.widthFactor !== 1 || look.backwards || look.upsideDown) {
      ctx.scale(look.widthFactor * (look.backwards ? -1 : 1), look.upsideDown ? -1 : 1);
    }
    ctx.fillText(shownText(entity.text), 0, 0);
    ctx.restore();
    return;
  }

  if (entity.type === "mtext") {
    // D-04: the same layout the exporters use (core mtext/layout.ts) - runs at baseline positions, rules as segments.
    const lay = layoutMText(entity);
    if (entity.background) {
      ctx.fillStyle = entity.background.color ?? env.bg;
      ctx.beginPath();
      tracePath(ctx, view, lay.box, true);
      ctx.fill();
    }
    const look = resolveTextLook({ style: entity.style } as never, env.textStyle);
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    // Neighbouring words are drawn as the font sets them: the layout's word positions are an estimate (flow.ts).
    const setFont = (r: MTextPart, height: number): number => {
      const px = Math.max(1, height * view.scale);
      const family = r.font && !/^sketchor/i.test(r.font) ? `"${r.font}", ${canvasFontFamily(look.font)}` : canvasFontFamily(look.font);
      ctx.font = `${r.italic ? "italic " : ""}${r.bold ? "bold " : ""}${px}px ${family}`;
      return px;
    };
    const wf = (r: MTextPart) => (r.widthFactor ?? 1) * look.widthFactor;
    const measure = (r: MTextPart, text: string, height: number) => {
      const px = setFont(r, height);
      return (ctx.measureText(text).width / px) * height * wf(r);
    };
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, entity.height * view.scale * 0.06);
    ctx.setLineDash([]);
    for (const seg of lay.segments) {
      const p = worldToScreen(view, seg.at);
      const k = view.scale;
      const flow = flowSegment(seg, measure);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-seg.rotation);
      for (const t of flow.texts) {
        setFont(t.part, t.height);
        ctx.fillStyle = t.part.color && t.part.color.startsWith("#") ? t.part.color : color;
        ctx.save();
        ctx.translate(t.x * k, -t.y * k);
        if (wf(t.part) * t.scaleX !== 1) ctx.scale(wf(t.part) * t.scaleX, 1);
        ctx.fillText(t.text, 0, 0);
        ctx.restore();
      }
      for (const r of flow.rules) {
        ctx.beginPath();
        ctx.moveTo(r.x0 * k, -r.y * k);
        ctx.lineTo(r.x1 * k, -r.y * k);
        ctx.stroke();
      }
      ctx.restore();
    }
    return;
  }

  if (entity.type === "dimension") {
    // D-02a: the same layout the exporters use (core dimensions/layout.ts) — strokes, filled arrow heads, centred text.
    const layout = layoutOf(entity);
    // D-10: the style's part colours (DIMCLRD/E/T) apply only while the dimension is drawn in its own colour, so a highlight still wins (as for insert parts).
    const own = color === (entity.color ?? env.ink) ? layout : { ...layout, colors: undefined };
    ctx.strokeStyle = color;
    ctx.fillStyle = dimRunColor(own, -1) ?? color;
    ctx.lineWidth = lineWidth;
    ctx.setLineDash([...(env.dash ?? [])]);
    layout.lines.forEach((run, i) => {
      ctx.strokeStyle = dimRunColor(own, i) ?? color;
      ctx.beginPath();
      tracePath(ctx, view, run);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    for (const poly of layout.fills) {
      ctx.beginPath();
      tracePath(ctx, view, poly, true);
      ctx.fill();
    }
    const texts = layout.text ? [layout.text, ...(layout.more ?? [])] : [];
    if (layout.textFill) {
      ctx.fillStyle = layout.textFill.color === "background" ? env.bg : layout.textFill.color;
      for (const t of texts) {
        if (!t.text) continue;
        ctx.beginPath();
        tracePath(ctx, view, dimTextFillBox(t, layout.textFill.pad), true);
        ctx.fill();
      }
    }
    if (layout.textStyle) {
      for (const t of styledDimText(entity, layout)) drawEntity(ctx, view, t, own.colors?.text ?? color, lineWidth, env);
      return;
    }
    ctx.fillStyle = own.colors?.text ?? color;
    for (const t of texts) {
      if (!t.text) continue;
      const p = worldToScreen(view, t.at);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(-t.rotation);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `${Math.max(1, t.height * view.scale)}px ui-sans-serif, system-ui, sans-serif`;
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    }
    return;
  }

  if (entity.type === "image") {
    const p = worldToScreen(view, entity.insert);
    const w = entity.width * view.scale;
    const h = entity.height * view.scale;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-entity.rotation); // world CCW → screen CW
    const img = env.image?.(entity.dataUrl) ?? null;
    if (img) {
      // `insert` is the bottom-left corner; canvas Y grows down, so the image
      // spans upward (negative local y) from the origin.
      ctx.drawImage(img, 0, -h, w, h);
    } else {
      ctx.strokeStyle = color;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(0, -h, w, h);
      ctx.setLineDash([]);
    }
    ctx.restore();
    return;
  }

  // Infinite construction lines always draw dashed, regardless of linetype — they're a drawing aid, not real geometry.
  ctx.setLineDash(
    env.dash ? [...env.dash] : entity.type === "line" && entity.infinite ? [6, 4] : screenDashPattern(builtinLinetype(linetypeName).pattern, effectiveLtscale(ltscale, entity), view.scale),
  );
  ctx.beginPath();
  if (entity.type === "line" && entity.infinite) {
    // Extend far past any screen the canvas could be; the browser clips the rest.
    const a = worldToScreen(view, entity.a);
    const b = worldToScreen(view, entity.b);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    const reach = 1e5;
    ctx.moveTo(a.x - (dx / l) * reach, a.y - (dy / l) * reach);
    ctx.lineTo(b.x + (dx / l) * reach, b.y + (dy / l) * reach);
  } else if (entity.type === "point") {
    // Fixed screen size regardless of zoom, like a CAD PDMODE marker.
    const p = worldToScreen(view, entity.p);
    ctx.moveTo(p.x - 5, p.y);
    ctx.lineTo(p.x + 5, p.y);
    ctx.moveTo(p.x, p.y - 5);
    ctx.lineTo(p.x, p.y + 5);
  } else {
    traceStroke(ctx, view, entity);
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

/**
 * An entity's `fill`: a closed shape (a `closed` polyline or a circle)
 * shaded with a 45° line hatch in `fill`. Clips to the shape and strokes
 * parallel diagonals across its screen bounding box — cheap,
 * resolution-independent, and reads as a fill without hiding the geometry
 * underneath. Anything else is left alone.
 */
export function drawFillHatch(ctx: CanvasRenderingContext2D, view: View, entity: Entity, fill: string): void {
  ctx.save();
  if (view.rot) view = turnCanvas(ctx, view, 0, 0).view;
  ctx.beginPath();
  if (entity.type === "circle") {
    const c = worldToScreen(view, entity.center);
    ctx.arc(c.x, c.y, entity.radius * view.scale, 0, Math.PI * 2);
  } else if (entity.type === "polyline" && entity.closed && entity.points.length >= 3) {
    tracePath(ctx, view, entity.points, true);
  } else {
    ctx.restore();
    return;
  }
  ctx.clip();

  const pts = entityPoints(entity).map((p) => worldToScreen(view, p));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  const span = maxX - minX + (maxY - minY);
  const gap = 7;
  ctx.strokeStyle = fill;
  ctx.globalAlpha = 0.32 * entityOpacity(entity);
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let d = -span; d <= span; d += gap) {
    ctx.moveTo(minX + d, minY);
    ctx.lineTo(minX + d + (maxY - minY), maxY);
  }
  ctx.stroke();
  ctx.restore();
}
