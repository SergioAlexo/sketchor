import { layoutToSvg, plotLayoutsToPdf, type PlotOptions } from "@sketchor/core";
import { saveBytesAs } from "../io/saveBytes";
import { doc } from "../state/store";
import { activeSaveTarget } from "../io/drawingFile";
import { escapeHtml, PDF_FRAME_ID, printHtml } from "../print/printHtml";
import { t } from "../i18n";

/**
 * L-06: plots the named layouts (each at its own paper size, 1:1) into one PDF and hands it to the print
 * preview, whose "Save a PDF" box files it in the autosave folder. The preview shows the PDF in the browser's viewer;
 * the link beside it downloads the same bytes.
 */
export function publishLayouts(names: string[], opts: PlotOptions = {}): boolean {
  const bytes = plotLayoutsToPdf(doc, names, opts);
  if (!bytes) return false;
  const base = (activeSaveTarget()?.name ?? "Sketchor drawing").replace(/\.[^./\\]+$/, "");
  const label = names.length === 1 ? `${base} - ${names[0]}` : base;
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }));
  printHtml(
    `<iframe src="${url}" title="${escapeHtml(label)}" id="${PDF_FRAME_ID}" style="width:100%;height:78vh;border:0"></iframe>` +
      `<p><a href="${url}" download="${escapeHtml(label)}.pdf">${t("layouts.downloadPdf", { file: `${escapeHtml(label)}.pdf` })}</a> (${t("layouts.sheetCount", { count: names.length })})</p>`,
    { fileName: label, pdf: bytes },
  );
  return true;
}

/** L-06 / SV-05: one layout as an SVG sheet (true paper size, clipped viewports), through the save dialog. */
export async function saveLayoutSvg(name: string): Promise<boolean> {
  const svg = layoutToSvg(doc, name);
  if (!svg) return false;
  const base = (activeSaveTarget()?.name ?? "Sketchor drawing").replace(/\.[^./\\]+$/, "");
  return saveBytesAs(`${base} - ${name}.svg`, new TextEncoder().encode(svg), { description: t("filetype.svgSheet"), mime: "image/svg+xml", ext: "svg" });
}
