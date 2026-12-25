import { type BlockDefinition, entitiesToSvgDocument, flattenInserts, modelEntities, annotatedFor, currentAnnotationScale, withByLayerStyle } from "@sketchor/core";
import { doc, hiddenLayerSet, useApp } from "../state/store";
import { activeSaveTarget } from "../io/drawingFile";
import { escapeHtml, printHtml } from "./printHtml";
import { t } from "../i18n";

/**
 * Prints a clean view of the current drawing via the browser's print dialog
 * (which offers "Save as PDF"). No PDF library: the drawing is the existing
 * SVG export, rendered in-page (see printHtml.ts) so the browser does the rest.
 */
export function printDrawing(): void {
  const hidden = hiddenLayerSet();
  // B-08: the browser renders the SVG, and it follows <use>, so blocks print as symbol instances (smaller sheet, same ink).
  // A hidden layer that a block body draws on can't be filtered per instance, so that case is flattened first.
  const blocks = doc.records("blocks") as BlockDefinition[];
  const bodyHidden = blocks.some((b) => b.entities.some((e) => e.layer !== undefined && e.layer !== "0" && hidden.has(e.layer)));
  const keep = blocks.length > 0 && !bodyHidden;
  // D-08: the printed model shows annotative objects at the current annotation scale.
  const scale = currentAnnotationScale(doc.settings);
  const model = modelEntities(doc).flatMap((e) => {
    const a = annotatedFor(e, scale, { allVisible: doc.settings.annoAllVisible !== false });
    return a ? [a] : [];
  });
  const all = keep ? model : flattenInserts(doc, model);
  const entities = withByLayerStyle(doc, all.filter((e) => !hidden.has(e.layer ?? "0")));
  if (entities.length === 0) return;

  const svg = entitiesToSvgDocument(entities, { strokeColor: "#000000", padding: 8, unit: "none", ...(keep ? { blocks: blocks.map((b) => ({ ...b, entities: withByLayerStyle(doc, b.entities, true) })) } : {}) });
  const title = activeSaveTarget()?.name ?? t("print.untitled");
  const unit = useApp.getState().displayUnit;

  printHtml(
    `<header><h1>${escapeHtml(title)}</h1><span class="meta">Sketchor &middot; ${escapeHtml(t("print.units", { unit }))}</span></header>${svg}`,
  );
}
