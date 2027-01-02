import {
  CommandBus,
  foreignLossMessage,
  MM_PER_INSUNIT,
  SketchDocument,
  dataUrlBytes,
  decodePng,
  drawEntitiesToPdf,
  drawFitted,
  encodePng,
  entitiesBounds,
  RasterContext,
  entitiesToDxf,
  entitiesToDxf2018,
  entitiesToEps,
  entitiesToSvgDocument,
  flattenInserts,
  importCommands,
  importEps,
  importFcstd,
  importKicad,
  importPdf,
  kindBounds,
  layoutEntities,
  layoutList,
  modelEntities,
  openSketchOf,
  parseDxf,
  parseSvgText,
  PdfBuilder,
  sheetSetAttributes,
  sketchList,
  toCode,
  withByLayerStyle,
  decodeDxfBytes,
  type BlockDefinition,
  type Entity,
  type ForeignRecord,
  type LayerRecord,
  type TextStyle,
} from "@sketchor/core";

export type Format = "dxf" | "dxf-r12" | "svg" | "svg-laser" | "pdf" | "eps" | "sketchor" | "code" | "png";

export const FORMATS: readonly Format[] = ["dxf", "dxf-r12", "svg", "svg-laser", "pdf", "eps", "sketchor", "code", "png"];

export interface Drawing {
  doc: SketchDocument;
  bus: CommandBus;
  /** DXF `$INSUNITS` code a DXF is written back in. */
  insUnits: number;
  warnings: string[];
}

/** mm per file unit, for the units a drawing can be written in. */
const UNIT_MM: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };

const extensionOf = (name: string): string => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? "";

export function formatForName(name: string): Format | null {
  const ext = extensionOf(name);
  if (ext === "json") return "sketchor";
  if (ext === "sk" || ext === "txt") return "code";
  return (FORMATS as readonly string[]).includes(ext) ? (ext as Format) : null;
}

export function emptyDrawing(): Drawing {
  const doc = new SketchDocument();
  return { doc, bus: new CommandBus(doc), insUnits: 4, warnings: [] };
}

/** SVG parsing needs a DOM; jsdom is only loaded when an SVG is actually read. */
async function ensureDomParser(): Promise<void> {
  if (typeof globalThis.DOMParser !== "undefined") return;
  let jsdom: typeof import("jsdom");
  try {
    jsdom = await import("jsdom");
  } catch {
    throw new Error("reading SVG needs the jsdom package: npm install jsdom");
  }
  globalThis.DOMParser = new jsdom.JSDOM("").window.DOMParser;
}

export async function readDrawing(name: string, bytes: Uint8Array): Promise<Drawing> {
  const ext = extensionOf(name);
  const drawing = emptyDrawing();
  const load = (args: Parameters<typeof importCommands> extends [unknown, ...infer Rest] ? Rest : never) => {
    const { commands } = importCommands(drawing.doc, ...args);
    if (commands.length) drawing.bus.execute({ type: "batch", commands });
  };
  const text = () => new TextDecoder().decode(bytes);

  if (ext === "dxf") {
    const r = parseDxf(decodeDxfBytes(bytes), { assumeUnits: 4 });
    if (UNIT_MM[r.insUnits]) drawing.insUnits = r.insUnits;
    drawing.warnings = r.warnings;
    load([
      r.entities,
      true,
      r.blocks,
      r.textStyles,
      {
        groups: r.groups,
        constraints: r.constraints,
        params: r.params,
        configurations: r.configurations,
        patterns: r.patterns,
        features: r.features,
        sketches: r.sketches,
        foreign: r.foreign as never,
        dimStyles: r.dimStyles,
        linetypes: r.linetypes as never,
        layers: r.layers as never,
        layouts: r.layouts as never,
        paperEntities: r.paperEntities,
        ...(r.sheetSet ? { sheetSet: r.sheetSet } : {}),
        ...(r.colorNames ? { colorNames: r.colorNames } : {}),
        ...(r.annotation ? { annotation: r.annotation } : {}),
      },
    ]);
  } else if (ext === "json" || ext === "sketchor") {
    drawing.doc = SketchDocument.fromJSON(JSON.parse(text()));
    drawing.bus = new CommandBus(drawing.doc);
  } else if (ext === "svg") {
    await ensureDomParser();
    const r = parseSvgText(text(), { blocks: "keep" });
    drawing.warnings = r.warnings;
    load([r.entities, true, r.blocks, r.textStyles]);
  } else if (ext === "eps" || ext === "ai") {
    const r = importEps(bytes);
    drawing.warnings = r.warnings;
    load([r.entities, true]);
  } else if (ext === "pdf") {
    const r = importPdf(bytes);
    if (r.error) throw new Error(r.error);
    drawing.warnings = r.warnings;
    load([r.entities, true]);
  } else if (ext === "kicad_pcb") {
    const r = importKicad(bytes);
    if (r.error) throw new Error(r.error);
    drawing.warnings = r.warnings;
    load([r.entities, true]);
  } else if (ext === "fcstd") {
    const r = await importFcstd(bytes);
    if (r.error) throw new Error(r.error);
    drawing.warnings = r.warnings;
    load([r.entities, true, [], [], { constraints: r.constraints }]);
  } else {
    throw new Error(`cannot read ".${ext}" files (dxf, svg, eps, ai, pdf, fcstd, kicad_pcb, json)`);
  }
  return drawing;
}

const MARGIN_MM = 10;
const PT_PER_MM = 72 / 25.4;

/** A one-page PDF at true size: the page is the drawing's extents plus a margin. */
function toPdf(entities: Entity[], textStyles: TextStyle[]): Uint8Array {
  const boxes = entities.flatMap((e) => kindBounds(e) ?? []);
  if (boxes.length === 0) return new PdfBuilder().bytes();
  const minX = Math.min(...boxes.map((b) => b.minX));
  const minY = Math.min(...boxes.map((b) => b.minY));
  // At least 1 mm each way: a box with no height (one horizontal line) would fit to scale 0.
  const width = Math.max(1, Math.max(...boxes.map((b) => b.maxX)) - minX) * PT_PER_MM;
  const height = Math.max(1, Math.max(...boxes.map((b) => b.maxY)) - minY) * PT_PER_MM;
  const margin = MARGIN_MM * PT_PER_MM;
  const pdf = new PdfBuilder({ width: width + 2 * margin, height: height + 2 * margin });
  drawEntitiesToPdf(pdf, entities, { x: margin, y: margin, width, height }, { textStyles });
  return pdf.bytes();
}

/** The longest side of a picture, in pixels. */
export const PNG_SIDE = { min: 64, usual: 1200, max: 4000 };

/** The entities black on white as the app draws them, the longest side `side` pixels. `missing`: characters shown as boxes. */
function toPng(entities: Entity[], textStyles: TextStyle[], side = PNG_SIDE.usual): { bytes: Uint8Array; width: number; height: number; missing: string[] } {
  const box = entitiesBounds(entities) ?? { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  const w = box.maxX - box.minX, h = box.maxY - box.minY, long = Math.max(w, h) || 1;
  const pad = side * 0.04;
  // Even a single straight line gets a strip one can see.
  const px = (v: number) => Math.max(Math.round(side / 8), Math.round((v / long) * (side - 2 * pad) + 2 * pad));
  const width = px(w), height = px(h);
  const ctx = new RasterContext(width, height, "#ffffff");
  const pictures = new Map<string, unknown>();
  const image = (url: string) => {
    if (!pictures.has(url)) pictures.set(url, decodePng(dataUrlBytes(url)?.bytes ?? new Uint8Array()));
    return pictures.get(url) as CanvasImageSource | null;
  };
  drawFitted(ctx as unknown as CanvasRenderingContext2D, entities, {
    width,
    height,
    padding: pad / Math.min(width, height),
    lineWidth: Math.max(1, side / 800),
    env: { ink: "#000000", bg: "#ffffff", textStyle: (name) => textStyles.find((s) => s.name === name), image },
  });
  return { bytes: encodePng(width, height, ctx.pixels), width, height, missing: [...ctx.missing] };
}

/** AG-02: the model as a picture an agent can look at. */
export function renderPng({ doc }: Drawing, side?: number) {
  return toPng(withByLayerStyle(doc, flattenInserts(doc, modelEntities(doc))), doc.records("textStyles") as TextStyle[], side);
}

export function writeDrawing(drawing: Drawing, format: Format): Uint8Array {
  const { doc, insUnits } = drawing;
  const utf8 = (s: string) => new TextEncoder().encode(s);
  if (format === "sketchor") return utf8(JSON.stringify(doc.toJSON()));
  if (format === "code") return utf8(toCode(doc));

  const blocks = doc.records("blocks") as BlockDefinition[];
  const textStyles = doc.records("textStyles") as TextStyle[];
  const layerRecords = doc.records("layers") as LayerRecord[];
  const model = modelEntities(doc);
  // These formats hold one flat drawing: several sketches on top of one another would be nonsense.
  const sketches = sketchList(doc);
  if (sketches.length > 1) {
    const left = `only ${sketches.find((s) => s.id === openSketchOf(doc))?.name ?? sketches[0].name} was written; this format cannot hold several sketches`;
    if (!drawing.warnings.includes(left)) drawing.warnings.push(left);
  }
  const scale = 1 / UNIT_MM[insUnits];

  if (format === "dxf" || format === "dxf-r12") {
    // X-09: say what of the opened file does not make it into this one.
    const kept = [...(doc.records("foreign") as ForeignRecord[]), ...blocks.flatMap((b) => b.foreign ?? [])];
    const lost = foreignLossMessage(kept, format === "dxf" ? insUnits : "r12", MM_PER_INSUNIT, insUnits === 1 || insUnits === 2 ? 1 : 4);
    if (lost && !drawing.warnings.includes(lost)) drawing.warnings.push(lost);
  }
  if (format === "dxf") {
    return utf8(
      entitiesToDxf2018(blocks.length ? model : flattenInserts(doc, model), {
        insUnits,
        scale,
        textStyles,
        dimStyles: doc.records("dimStyles"),
        ...(doc.settings.currentDimStyle ? { currentDimStyle: doc.settings.currentDimStyle } : {}),
        ...(blocks.length ? { blocks } : {}),
        groups: doc.groups(),
        constraints: doc.constraints(),
        params: doc.records("params"),
        configurations: doc.records("configurations"),
        patterns: doc.records("patterns"),
        features: doc.records("features"),
        sketches: doc.records("sketches"),
        foreign: doc.records("foreign") as ForeignRecord[],
        layerRecords,
        layouts: layoutList(doc).map((layout) => ({ layout, entities: layoutEntities(doc, layout.name) })),
        sheetSet: sheetSetAttributes(doc),
        ...(doc.settings.colorNames ? { colorNames: doc.settings.colorNames } : {}),
      }),
    );
  }
  const flat = flattenInserts(doc, model);
  if (format === "dxf-r12") return utf8(entitiesToDxf(flat, insUnits, scale, undefined, layerRecords));
  const styled = withByLayerStyle(doc, flat);
  if (format === "eps") return utf8(entitiesToEps(styled, { textStyles }));
  if (format === "pdf") return toPdf(styled, textStyles);
  if (format === "png") return toPng(styled, textStyles).bytes;
  return utf8(
    entitiesToSvgDocument(styled, { unit: insUnits === 1 || insUnits === 2 ? "in" : "mm", mode: format === "svg-laser" ? "laser" : "document", textStyles }),
  );
}
