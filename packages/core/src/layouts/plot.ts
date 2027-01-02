import { withBlocks } from "../blocks/context";
import { inDrawOrder } from "../drawOrder";
import type { SketchDocument } from "../document";
import type { Entity, HatchEntity, ViewportEntity } from "../entities";
import { drawEntitiesToPdf } from "../entitiesPdf";
import { layerList, resolveLineweight, resolveLinetype } from "../layerTable";
import { layerOf } from "../entities";
import { insertContents } from "../kinds/insert";
import { kindBounds, kindTransform, type Affine } from "../kinds/registry";
import { entitiesToSvgDocument } from "../svg";
import { PdfBuilder, type PdfPageSize, type PdfPoint } from "../pdf";
import { getLayout, paperSizeMm, spaceOf, layoutEntities, type LayoutRecord, type PlotStyle } from "./types";
import { sketchIdOf } from "../modelling/sketchOf";
import { annotatedFor, viewportAnnotationScale } from "../annotative/annotative";
import { viewportModelWindow, viewportOutline, viewportShowsLayer } from "./viewport";

/**
 * L-06: plots layouts to PDF. A sheet is printed 1:1 (paper mm -> points), every viewport is a clipped
 * window onto the model drawn at the viewport's scale, and "publish" is simply several layouts as the
 * pages of one file (each page its own paper size). Pure and synchronous: the web app only decides what to
 * do with the bytes (autosave folder, print preview).
 */

const PT_PER_MM = 72 / 25.4;

export interface PlotOptions {
  /** Layers not to print (default: the layers the drawing has switched off). */
  hiddenLayers?: ReadonlySet<string>;
  /** Overrides every layout's own plot style. */
  plotStyle?: PlotStyle;
}

/** The ink for `color` under a plot style: monochrome is black, grayscale keeps luminance, as displayed is untouched. */
export function plotColor(color: string | undefined, style: PlotStyle): string | undefined {
  if (style === "monochrome") return "#000000";
  if (style === "grayscale" && color) {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
    if (!m) return color;
    const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    return `#${y.toString(16).padStart(2, "0").repeat(3)}`;
  }
  return color;
}

export function layoutPageSize(layout: LayoutRecord): PdfPageSize {
  const { w, h } = paperSizeMm(layout.paper);
  return { width: w * PT_PER_MM, height: h * PT_PER_MM };
}

/**
 * A hatch's own colours under a plot style (its `color` only inks the pattern lines): monochrome prints a solid fill
 * black, keeps a gradient readable in grays and drops the pattern's background, which black lines would vanish into.
 */
function inkPaint(h: HatchEntity, style: PlotStyle): HatchEntity {
  if (style === "as displayed") return h;
  const gray = (c: string) => plotColor(c, "grayscale")!;
  const { backgroundColor, ...rest } = h;
  const paint: HatchEntity["paint"] =
    h.paint.kind === "solid"
      ? { ...h.paint, color: plotColor(h.paint.color, style)! }
      : h.paint.kind === "gradient"
        ? { ...h.paint, colors: [gray(h.paint.colors[0]), ...(h.paint.colors[1] ? [gray(h.paint.colors[1])] : [])] as [string, string?] }
        : h.paint;
  return { ...rest, paint, ...(style === "grayscale" && backgroundColor ? { backgroundColor: gray(backgroundColor) } : {}) };
}

/** Inserts become the entities they stand for (under their own layout's field context); BYLAYER linetype is made explicit; the plot style inks colour. */
function prepare(doc: SketchDocument, entities: readonly Entity[], style: PlotStyle, tint?: (layer: string) => string | undefined): Entity[] {
  const out: Entity[] = [];
  const push = (e: Entity, insertLayer?: string) => {
    const lt = resolveLinetype(doc, e);
    const color = tint?.(insertLayer ?? layerOf(e)) ?? e.color;
    const inked = plotColor(color, style);
    const base = e.type === "hatch" ? inkPaint(e, style) : e;
    // A closed shape's fill stays a tint in both print styles: black would swallow the outline.
    const fill = style !== "as displayed" && "fill" in e && e.fill ? { fill: plotColor(e.fill, "grayscale") } : {};
    out.push({ ...base, ...(lt !== "CONTINUOUS" && !e.linetype ? { linetype: lt } : {}), ...(inked ? { color: inked } : {}), ...fill } as Entity);
  };
  for (const e of entities) {
    if (e.type === "insert") for (const c of insertContents(e)) push(c, layerOf(e) === "0" ? undefined : layerOf(e));
    else push(e);
  }
  return out;
}

/**
 * What a viewport window shows, in model coordinates and ready to draw: the model entities on layers the window
 * shows, at its annotation scale (L-05), culled to the window, inserts expanded, inked by the plot style and the
 * window's layer overrides. Shared by the PDF and SVG plots so both print the same sheet.
 */
export function viewportContents(doc: SketchDocument, vp: ViewportEntity, model: readonly Entity[], style: PlotStyle): Entity[] {
  // The model rectangle the window shows, for culling.
  const w = viewportModelWindow(vp);
  // L-05: annotative objects are drawn at the window's annotation scale; unsupported ones are left out.
  const annoScale = viewportAnnotationScale(vp);
  const shown = model.flatMap((raw) => {
    if (sketchIdOf(raw) !== sketchIdOf(vp) || !viewportShowsLayer(vp, layerOf(raw))) return [];
    const e = annotatedFor(raw, annoScale, { allVisible: doc.settings.annoAllVisible === true });
    if (!e) return [];
    const b = kindBounds(e);
    return !b || !(b.maxX < w.minX || b.minX > w.maxX || b.maxY < w.minY || b.minY > w.maxY) ? [e] : [];
  });
  const colorOf = (layer: string) => vp.layerOverrides?.[layer]?.color;
  return prepare(doc, shown, style, colorOf).map((e) => {
    const over = vp.layerOverrides?.[layerOf(e)];
    return over?.linetype ? ({ ...e, linetype: over.linetype } as Entity) : e;
  });
}

/** Draws one layout onto the page in progress. */
export function drawLayoutPage(pdf: PdfBuilder, doc: SketchDocument, layout: LayoutRecord, opts: PlotOptions = {}): void {
  const style = opts.plotStyle ?? layout.plotSettings.plotStyle;
  const hidden = opts.hiddenLayers ?? new Set(layerList(doc).filter((l) => !l.visible).map((l) => l.name));
  const H = pdf.height;
  const k = PT_PER_MM;
  const trueWeights = layout.plotSettings.scaleLineweights;
  const widthOf = (e: Entity): number | undefined => {
    if (!trueWeights) return undefined;
    const mm = resolveLineweight(doc, e);
    return mm === undefined ? undefined : Math.max(0.1, mm * k);
  };
  const common = { strokeColor: plotColor("#000000", style) ?? "#000000", strokeWidth: 0.5, widthOf, textStyles: doc.records("textStyles") as { name: string; font: string }[] };

  // H-08: each window paints the model back to front.
  const model = inDrawOrder(doc.all().filter((e) => !spaceOf(e))).filter((e) => !hidden.has(layerOf(e)));
  const paper = layoutEntities(doc, layout.name).filter((e) => !hidden.has(layerOf(e)));
  const viewports = paper.filter((e): e is ViewportEntity => e.type === "viewport");

  // Windows first, so the sheet's own annotation and border print on top of the model.
  for (const vp of viewports) {
    const s = vp.scale;
    const entities = viewportContents(doc, vp, model, style);
    const clip: PdfPoint[] = viewportOutline(vp).map((p) => ({ x: p.x * k, y: H - p.y * k }));
    pdf.beginClip(clip);
    // L-07: a twisted window is the untwisted one turned about its centre, lettering and fills with it.
    if (vp.twist) pdf.rotateAbout({ x: vp.center.x * k, y: H - vp.center.y * k }, vp.twist);
    drawEntitiesToPdf(pdf, entities, { x: 0, y: 0, width: 0, height: 0 }, { ...common, fixed: { scale: s * k, ox: (vp.center.x - vp.viewCenter.x * s) * k, oy: H + (vp.viewCenter.y * s - vp.center.y) * k } });
    pdf.endClip();
  }

  // A window's own frame is a screen aid and is not printed (nor is it in the SVG sheet).
  drawEntitiesToPdf(pdf, prepare(doc, paper.filter((e) => e.type !== "viewport"), style), { x: 0, y: 0, width: 0, height: 0 }, { ...common, fixed: { scale: k, ox: 0, oy: H } });
}

/**
 * One PDF with a page per named layout, in the order given (unknown names are skipped). Returns null when
 * nothing was left to print.
 */
export function plotLayoutsToPdf(doc: SketchDocument, names: readonly string[], opts: PlotOptions = {}): Uint8Array | null {
  const layouts = names.map((n) => getLayout(doc, n)).filter((l): l is LayoutRecord => !!l);
  if (layouts.length === 0) return null;
  return withBlocks(doc, () => {
    const pdf = new PdfBuilder(layoutPageSize(layouts[0]));
    layouts.forEach((layout, i) => {
      if (i > 0) pdf.addPage(layoutPageSize(layout));
      drawLayoutPage(pdf, doc, layout, opts);
    });
    return pdf.bytes();
  });
}

export interface LayoutSvgOptions extends PlotOptions {
  /** Unit of the root width/height (the viewBox is always paper mm). Default "mm". */
  unit?: "mm" | "in";
  /** SV-05: "laser" gives hairlines, one colour per layer and lettering as strokes, as for model-space laser SVG. */
  mode?: "document" | "laser";
}

/**
 * L-06 / SV-05: one layout as an SVG sheet at true paper size — the sheet's own entities in paper mm, and each
 * viewport as a clipped group holding the model mapped through its scale and centre (the same contents the PDF
 * plot prints). Null for an unknown layout name.
 */
export function layoutToSvg(doc: SketchDocument, name: string, opts: LayoutSvgOptions = {}): string | null {
  const layout = getLayout(doc, name);
  if (!layout) return null;
  return withBlocks(doc, () => {
    const style = opts.plotStyle ?? layout.plotSettings.plotStyle;
    const hidden = opts.hiddenLayers ?? new Set(layerList(doc).filter((l) => !l.visible).map((l) => l.name));
    const { w, h } = paperSizeMm(layout.paper);
    const frame = { minX: 0, minY: 0, maxX: w, maxY: h };
    const base = { frame, unit: opts.unit ?? "mm", strokeWidth: 0.25, ...(opts.mode ? { mode: opts.mode } : {}), ...(style !== "as displayed" ? { strokeColor: "#000000" } : {}) } as const;
    const model = inDrawOrder(doc.all().filter((e) => !spaceOf(e))).filter((e) => !hidden.has(layerOf(e)));
    const paper = layoutEntities(doc, layout.name).filter((e) => !hidden.has(layerOf(e)));
    const inner = (svg: string): { defs: string; body: string } => {
      const defs = /<defs>([\s\S]*?)<\/defs>/.exec(svg)?.[1] ?? "";
      const start = svg.indexOf(">", svg.indexOf("<svg")) + 1;
      const body = svg.slice(start, svg.lastIndexOf("</svg>")).replace(/<defs>[\s\S]*?<\/defs>/, "").trim();
      return { defs, body };
    };
    const defs: string[] = [];
    const parts: string[] = [];
    paper
      .filter((e): e is ViewportEntity => e.type === "viewport")
      .forEach((vp, i) => {
        const s = vp.scale;
        const m: Affine = [s, 0, 0, s, vp.center.x - vp.viewCenter.x * s, vp.center.y - vp.viewCenter.y * s];
        const onSheet = viewportContents(doc, vp, model, style).flatMap((e) => kindTransform(e, m) ?? []);
        if (onSheet.length === 0) return;
        const clip = viewportOutline(vp).map((p) => `${fmtMm(p.x)},${fmtMm(h - p.y)}`).join(" ");
        defs.push(`<clipPath id="vp${i + 1}"><polygon points="${clip}"/></clipPath>`);
        const part = inner(entitiesToSvgDocument(onSheet, { ...base, idPrefix: `vp${i + 1}-` }));
        if (part.defs) defs.push(part.defs);
        const body = vp.twist ? `<g transform="rotate(${+((-vp.twist * 180) / Math.PI).toFixed(8)} ${fmtMm(vp.center.x)} ${fmtMm(h - vp.center.y)})">${part.body}</g>` : part.body;
        parts.push(`<g clip-path="url(#vp${i + 1})" data-viewport="${i + 1}">${body}</g>`);
      });
    // The sheet itself; viewport frames are not drawn (as in the PDF plot), title blocks and notes are.
    const sheetEntities = prepare(doc, paper.filter((e) => e.type !== "viewport"), style);
    const sheet = inner(entitiesToSvgDocument(sheetEntities, { ...base, idPrefix: "sheet-" }));
    if (sheet.defs) defs.push(sheet.defs);
    parts.push(sheet.body);
    const size = (mm: number) => (opts.unit === "in" ? `${fmtMm(mm / 25.4)}in` : `${fmtMm(mm)}mm`);
    return (
      `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="${size(w)}" height="${size(h)}" viewBox="0 0 ${fmtMm(w)} ${fmtMm(h)}" stroke="#000000" stroke-width="${opts.mode === "laser" ? 0.01 : 0.25}" fill="none" data-layout="${escapeAttr(layout.name)}">\n` +
      (defs.length > 0 ? `<defs>${defs.join("")}</defs>\n` : "") +
      parts.join("\n") +
      `\n</svg>\n`
    );
  });
}

function fmtMm(x: number): string {
  const r = Math.round(x * 1e4) / 1e4;
  return String(Object.is(r, -0) ? 0 : r);
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
