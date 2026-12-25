import { drawEntitiesToPdf, entitiesToSvgDocument, PdfBuilder, PDF_LETTER, rotated, textWidth, translated, type Entity } from "@sketchor/core";
import { text } from "@sketchor/plugin-sdk";
import { NEST_LABELS_LAYER, sheetOutlineEntities, type JobMetrics, type TrueNestResult, type TrueNestSheet } from "@sketchor/plugin-nest";

/**
 * The nest job report (N-30) — a cover summary, one page per sheet (drawing
 * + part table) and a parts ordered-vs-placed summary, as HTML (for
 * `ui.print`'s in-page preview) and PDF (the autosaved copy) built from one
 * shared data spine (`reportSpine`) so the two can't disagree — same
 * discipline as `truckNestingPlugin.ts`'s `sheetContent`/`buildPrintHtml`/
 * `buildPrintPdf`.
 */

export interface LastNestPlacement {
  sheet: number;
  /** 1-based, matches the on-drawing label. */
  number: number;
  /** Index into `TrueNestResult.placed` this came from (N-40: a stable id for G-code toolpath ordering, independent of any entries skipped here for missing geometry). */
  id: string;
  /** Another placement's `id` this one nests inside (N-12's allowInHoles) — the G-code writer cuts it first. */
  insideOfId?: string;
  /** materializeInstance() output, sheet-local (unshifted) coordinates. */
  outerEntities: Entity[];
  holeEntities: Entity[];
  label: { at: { x: number; y: number }; height: number };
  partId: string;
  name: string;
  rotationDeg: number;
  mirrored: boolean;
  /** Net area (outer − holes), mm². */
  area: number;
  /** The part was reshaped by hand: what its contours are now. */
  cut?: { cutLength: number; pierceCount: number };
  /** NT-01: a compound part (one file, several outlines): entity counts per piece, in order, slicing `outerEntities` / `holeEntities`. */
  pieces?: { outer: number; holes: number }[];
  /** N-55: the part's priority and due date (Sheet Nesting); absent = normal, undated. */
  priority?: "high" | "low";
  due?: string;
}

/** N-55: "High · due 2026-11-25", "due 2026-11-25", "Low" - or "" for a normal, undated part. */
export function urgencyText(p: { priority?: "high" | "low"; due?: string }): string {
  const parts = [p.priority === "high" ? "High" : p.priority === "low" ? "Low" : "", p.due ? `due ${p.due}` : ""].filter(Boolean);
  return parts.join(" · ");
}

/** N-55: a sheet's most urgent part (highest priority, then earliest due) as text, or "" when none on it has a priority or date. */
function sheetUrgency(placements: LastNestPlacement[]): string {
  const rank = (p: LastNestPlacement) => (p.priority === "high" ? 0 : p.priority === "low" ? 2 : 1) * 1e6 + (p.due ? Number(p.due.replace(/-/g, "")) % 1e6 : 999999);
  const marked = placements.filter((p) => p.priority === "high" || p.due);
  if (marked.length === 0) return "";
  return urgencyText(marked.reduce((a, b) => (rank(b) < rank(a) ? b : a)));
}

/** NF-08: the report with the user's job name as its title and their notes in the job header. */
export function reportWithJob(n: LastNest, jobName: string, notes: string): LastNest {
  const name = jobName.trim().slice(0, 120);
  const note = notes.trim().slice(0, 1000);
  if (!name && !note) return n;
  return {
    ...n,
    title: name ? `${name} - ${n.title ?? "Nest report"}` : n.title,
    details: note ? [...(n.details ?? []), ["Notes", note]] : n.details,
  };
}

/** Autosave file name for a printed report: when it was generated, then the job name (so a folder of them sorts by time). */
export function reportFileName(jobName: string, now = new Date()): string {
  const pad = (v: number) => String(v).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  const slug = jobName.trim().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 50);
  return `nest-${stamp}${slug ? `-${slug}` : ""}`;
}

export interface LastNest {
  sheets: TrueNestSheet[];
  sheetLabels: string[];
  placements: LastNestPlacement[];
  metrics: JobMetrics;
  result: TrueNestResult;
  /** Every working-set part that had quantity > 0 when nested, for ordered-vs-placed. */
  ordered: { key: string; name: string; quantity: number; priority?: "high" | "low"; due?: string }[];
  unit: { perMm: number; label: string };
  /** RN-42: a credit / footer line printed at the end of the report. */
  footer?: string;
  /** RN-42: job-level KPIs, stock usage and group names, already formatted by the caller. */
  summary?: {
    kpis: { sheets: number; toPurchase: number; showPurchase?: boolean; utilisation: number; placed: number; required: number; cutLengthMm: number; pierces: number; unplaced: number; cuttingTimeSec?: number | null };
    stock: { name: string; size: string; used: number; purchased: number; available: number | null }[];
    groups: string[];
  };
  /** Sheet Nesting: report heading; the older nest panel leaves it unset ("Sheet Metal Nest Report"). */
  title?: string;
  /** Sheet Nesting: lengths / areas in the job's display unit (the older panel leaves it unset and gets the plain unit above). */
  format?: { len(mm: number): string; area(mm2: number): string };
  /** Sheet Nesting: job header, label / value pairs already formatted. */
  details?: [string, string][];
  /** Sheet Nesting groups mode: one section per group, replacing the single ordered-vs-placed table. */
  groupSections?: { title: string; sheets: string[]; /** 0-based, for a recount after hand edits. */ sheetIndices?: number[]; parts: { key?: string; name: string; ordered: number; placed: number; unplaced: number }[] }[];
  /** Sheet Nesting: draw a tall sheet rotated to landscape and cap the drawing height so a sheet fits one page (print only). */
  fitPage?: boolean;
  /**
   * Identical sheets (same size, same parts in the same places) as groups of
   * 0-based sheet indices: the report draws each group once, headed with how
   * many to cut. Unset = every sheet on its own page.
   */
  sheetGroups?: number[][];
  /** The layout was edited by hand: count ordered / placed from `placements`, not from the nest result. */
  countFromPlacements?: boolean;
}

/** "Sheet 2" / "Sheets 3-7" (1-based, ranges collapsed) for a report heading. */
function sheetsText(indices: number[]): string {
  const n = indices.map((i) => i + 1);
  if (n.length === 1) return `Sheet ${n[0]}`;
  const contiguous = n[n.length - 1]! - n[0]! === n.length - 1;
  return `Sheets ${contiguous ? `${n[0]}–${n[n.length - 1]}` : n.join(", ")}`;
}

/** The report's sheet groups: the caller's identical-sheet groups, or one per sheet. */
export function reportSheetGroups(lastNest: LastNest): { first: number; indices: number[]; heading: string; qty: number }[] {
  const groups = lastNest.sheetGroups?.filter((g) => g.length > 0 && g.every((i) => i >= 0 && i < lastNest.sheets.length)) ?? [];
  const covered = new Set(groups.flat());
  const all = covered.size === lastNest.sheets.length ? groups : lastNest.sheets.map((_, i) => [i]);
  return all.map((g) => {
    const first = g[0]!;
    const label = lastNest.sheetLabels[first] ?? `Sheet ${first + 1}`;
    return { first, indices: g, qty: g.length, heading: g.length > 1 ? `${label} — CUT ×${g.length} (${sheetsText(g)})` : label };
  });
}

function placementsOn(lastNest: LastNest, sheetIdx: number): LastNestPlacement[] {
  return lastNest.placements.filter((p) => p.sheet === sheetIdx);
}

/** A sheet's full drawing — outline, title, every placed part's real geometry and number label — built from the same `sheetOutlineEntities` the canvas layout uses, so the report page can't drift from what's on screen. */
function sheetDrawingEntities(lastNest: LastNest, sheetIdx: number): Entity[] {
  // The sheet's name is the page heading; the canvas title (10 mm) would only print as a speck under the drawing.
  const { outline } = sheetOutlineEntities(lastNest.sheets[sheetIdx], lastNest.sheetLabels[sheetIdx]);
  const entities: Entity[] = [outline];
  for (const p of placementsOn(lastNest, sheetIdx)) {
    for (const e of p.outerEntities) entities.push(inked(e));
    for (const e of p.holeEntities) entities.push(inked(e));
    entities.push(reportLabel(p, lastNest.sheets[sheetIdx]));
  }
  const sheet = lastNest.sheets[sheetIdx];
  return lastNest.fitPage && isTall(sheet) ? entities.map((e) => toLandscape(e, sheet.height)) : entities;
}

/**
 * The part's item number, sized for the printed page rather than the canvas.
 * On the canvas a label is at most 12 mm, which on a 60" x 120" sheet shrinks
 * to a speck on letter paper; in the report it is at least 2.5 % of the
 * sheet's long side (about 3" on a 10' sheet, ~8 pt on the page), centred
 * where the canvas label is centred - the middle of the part.
 */
export const REPORT_LABEL_FRACTION = 0.025;
function reportLabel(p: LastNestPlacement, sheet: { width: number; height: number }): Entity {
  const n = String(p.number), h0 = p.label.height;
  const cx = p.label.at.x + textWidth(n, h0) / 2, cy = p.label.at.y + h0 / 2;
  const h = Math.max(h0, Math.max(sheet.width, sheet.height) * REPORT_LABEL_FRACTION);
  return text({ x: cx - textWidth(n, h) / 2, y: cy - h / 2 }, n, { layer: NEST_LABELS_LAYER, height: h });
}

/** Line width for the report drawing, in sheet mm: ~1/500 of the long side, so lines print solid at any sheet size (a fixed 0.2 mm on a 3 m sheet is a fraction of a pixel). */
export function reportStrokeWidth(sheet: { width: number; height: number }): number {
  return Math.max(sheet.width, sheet.height) / 500;
}

/**
 * A part's geometry in the report's own ink. Parts keep the colour their
 * drawing file gave them, and a CAD export very often uses AutoCAD colour 7,
 * which reads as white - drawn on a white page those parts printed as bare
 * numbers with no outline (yellow and the light ACI shades nearly as bad).
 * The report is a black-ink production print, so colour and tint go.
 */
function inked(e: Entity): Entity {
  if (!("color" in e) && !("fill" in e)) return e;
  const { color: _color, fill: _fill, ...rest } = e as Entity & { color?: string; fill?: string };
  return rest as Entity;
}

/** True for a sheet taller than wide: the print drawing turns it a quarter turn so it uses the page width. */
export function isTall(sheet: { width: number; height: number }): boolean {
  return sheet.height > sheet.width * 1.0001;
}

/** Rotates sheet-local geometry 90 degrees counter-clockwise into landscape (x' = H - y, y' = x). Text keeps reading upright; only its anchor moves. */
function toLandscape(e: Entity, sheetHeight: number): Entity {
  if (e.type !== "text") return translated(rotated(e, { x: 0, y: 0 }, Math.PI / 2), sheetHeight, 0);
  const w = textWidth(e.text, e.height);
  const cx = e.at.x + w / 2, cy = e.at.y + e.height / 2;
  return { ...e, at: { x: sheetHeight - cy - w / 2, y: cx - e.height / 2 } };
}

const toU = (mm: number, perMm: number): number => Math.round(mm * perMm * 100) / 100;

function fmtTime(sec: number | null): string {
  if (sec == null) return "—";
  if (sec < 3600) return `${Math.round(sec / 6) / 10} min (est.)`;
  const min = Math.round(sec / 60);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min (est.)`;
}

function fmtRemnant(remnant: { width: number; height: number } | null, lastNest: LastNest): string {
  const unit = lastNest.unit;
  if (!remnant) return "none";
  if (lastNest.format) return `${lastNest.format.len(remnant.width)} × ${lastNest.format.len(remnant.height)}`;
  return `${Math.round(toU(remnant.width, unit.perMm))}×${Math.round(toU(remnant.height, unit.perMm))} ${unit.label}`;
}

function fmtArea(mm2: number, lastNest: LastNest): string {
  const unit = lastNest.unit;
  if (lastNest.format) return lastNest.format.area(mm2);
  return `${Math.round(toU(mm2, unit.perMm * unit.perMm))} ${unit.label}²`;
}

interface ReportSpine {
  totalPlaced: number;
  totalUnplaced: number;
  sheetRows: {
    label: string;
    utilisation: number;
    remnant: { width: number; height: number } | null;
    cuttingTimeSec: number | null;
    weightKg: number | null;
    cost: number | null;
  }[];
  orderedRows: { name: string; ordered: number; placed: number; unplaced: number; urgency?: string }[];
  /** N-55: true when any part has a priority or due date - the report then shows them. */
  hasUrgency: boolean;
}

function reportSpine(lastNest: LastNest): ReportSpine {
  const { metrics, result, sheets, sheetLabels, ordered } = lastNest;
  const sheetRows = sheets.map((_sheet, i) => {
    const m = metrics.sheets[i];
    return {
      label: sheetLabels[i],
      utilisation: m.utilisation,
      remnant: m.remnant,
      cuttingTimeSec: m.cuttingTimeSec,
      weightKg: m.weightKg,
      cost: m.costEstimate,
    };
  });
  const manual = lastNest.countFromPlacements === true;
  const orderedRows = ordered.map((o) => {
    const placed = manual ? lastNest.placements.filter((p) => p.partId === o.key).length : result.placed.filter((p) => p.partId === o.key).length;
    return {
      name: o.name,
      ordered: o.quantity,
      placed,
      unplaced: manual ? Math.max(0, o.quantity - placed) : (result.unplaced.find((u) => u.partId === o.key)?.count ?? 0),
      urgency: urgencyText(o),
    };
  });
  return {
    totalPlaced: manual ? lastNest.placements.length : result.placed.length,
    totalUnplaced: manual ? orderedRows.reduce((n, r) => n + r.unplaced, 0) : result.unplaced.reduce((n, u) => n + u.count, 0),
    sheetRows,
    orderedRows,
    hasUrgency: ordered.some((o) => urgencyText(o) !== "") || lastNest.placements.some((p) => urgencyText(p) !== ""),
  };
}

/**
 * RN-42: the job-level block of the report - KPIs, stock usage, group names -
 * as plain strings shared by the HTML and PDF so the two cannot disagree.
 * Empty when the caller gave no summary (the older nest panel).
 */
export function reportSummaryLines(lastNest: LastNest): { kpis: [string, string][]; stock: string[]; groups: string } {
  const s = lastNest.summary;
  if (!s) return { kpis: [], stock: [], groups: "" };
  const k = s.kpis;
  const buy = k.showPurchase !== false; // only stock-on-hand mode buys sheets
  const kpis: [string, string][] = [
    [buy ? "Sheets" : "Sheets used", String(k.sheets)],
    ...(buy ? ([["To purchase", String(k.toPurchase)]] as [string, string][]) : []),
    ["Utilisation", `${Math.round(k.utilisation * 1000) / 10}%`],
    ["Parts placed", `${k.placed} of ${k.required}`],
    ["Cut length", lastNest.format ? lastNest.format.len(k.cutLengthMm) : `${Math.round(toU(k.cutLengthMm, lastNest.unit.perMm))} ${lastNest.unit.label}`],
    ["Pierces", String(k.pierces)],
    ...(k.cuttingTimeSec !== undefined ? ([["Cutting time", fmtTime(k.cuttingTimeSec)]] as [string, string][]) : []),
  ];
  const stock = s.stock.map((r) => `${r.size}: ${r.used} used${buy ? `, ${r.purchased} to purchase` : ""}${r.available === null ? "" : `, ${r.available} in stock`}`);
  return { kpis, stock, groups: s.groups.join("; ") };
}

const esc = (s: string): string => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Cap on a printed sheet drawing's height (CSS px) so the drawing and its parts table share one page. */
export const FIT_PAGE_MAX_HEIGHT_PX = 460;

export function buildNestReportHtml(lastNest: LastNest): string {
  const { metrics } = lastNest;
  const { totalPlaced, totalUnplaced, sheetRows, orderedRows, hasUrgency } = reportSpine(lastNest);
  const extra = reportSummaryLines(lastNest);
  const extraHtml = extra.kpis.length
    ? `<table><tbody><tr>${extra.kpis.map(([l]) => `<th>${esc(l)}</th>`).join("")}</tr><tr>${extra.kpis.map(([, v]) => `<td>${esc(v)}</td>`).join("")}</tr></tbody></table>` +
      (extra.stock.length ? `<h2>Stock usage</h2><ul>${extra.stock.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "") +
      (extra.groups ? `<p>Groups: ${esc(extra.groups)}</p>` : "")
    : "";

  const sheetGroups = reportSheetGroups(lastNest);
  const coverRows = sheetGroups
    .map((g) => {
      const r = sheetRows[g.first]!, i = g.first;
      return (
        `<tr><td>${esc(r.label)}${g.qty > 1 ? ` <span style="color:#666666">(${esc(sheetsText(g.indices))})</span>` : ""}</td><td><b>${g.qty}</b></td><td>${Math.round(r.utilisation * 100)}%</td><td>${esc(fmtRemnant(r.remnant, lastNest))}</td>` +
        `<td>${fmtTime(r.cuttingTimeSec)}${g.qty > 1 ? " each" : ""}</td><td>${r.weightKg != null ? r.weightKg.toFixed(2) + " kg" : "—"}</td>` +
        `<td>${r.cost != null ? r.cost.toFixed(2) : "—"}</td>` +
        (hasUrgency ? `<td>${esc(sheetUrgency(placementsOn(lastNest, i)) || "—")}</td>` : "") +
        `</tr>`
      );
    })
    .join("");

  const sheetsHtml = sheetGroups
    .map((g) => {
      const i = g.first;
      const entities = sheetDrawingEntities(lastNest, i);
      let svg = entitiesToSvgDocument(entities, { strokeColor: "#000000", strokeWidth: reportStrokeWidth(lastNest.sheets[i]), unit: "none" }).replace(/<\?xml[^>]*\?>\s*/, "");
      if (lastNest.fitPage) svg = svg.replace("<svg ", `<svg style="max-height:${FIT_PAGE_MAX_HEIGHT_PX}px;width:auto" `);
      const rows = placementsOn(lastNest, i)
        .map(
          (p) =>
            `<tr><td>${p.number}</td><td>${esc(p.name)}</td><td>${p.rotationDeg}°${p.mirrored ? " (mirrored)" : ""}</td><td>${esc(fmtArea(p.area, lastNest))}</td>${hasUrgency ? `<td>${esc(urgencyText(p))}</td>` : ""}</tr>`,
        )
        .join("");
      return (
        `<div class="sheet-page"><h2>${esc(g.qty > 1 ? lastNest.sheetLabels[i] : g.heading)}${g.qty > 1 ? ` <span class="qty">CUT ×${g.qty}</span>` : ""}</h2>${g.qty > 1 ? `<p><b>${esc(sheetsText(g.indices))}</b> are identical - cut this layout ${g.qty} times.</p>` : ""}${svg}` +
        `<table><thead><tr><th>#</th><th>Part</th><th>Rotation</th><th>Area</th>${hasUrgency ? "<th>Priority / due</th>" : ""}</tr></thead><tbody>${rows}</tbody></table></div>`
      );
    })
    .join("");

  const detailsHtml = lastNest.details?.length
    ? `<table><tbody>${lastNest.details.map(([l, v]) => `<tr><th style="width:30%">${esc(l)}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table>`
    : "";
  const partsTable = (rows: { name: string; ordered: number; placed: number; unplaced: number; urgency?: string }[]) =>
    `<table><thead><tr><th>Part</th><th>Ordered</th><th>Placed</th><th>Unplaced</th>${hasUrgency ? "<th>Priority / due</th>" : ""}</tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.ordered}</td><td>${r.placed}</td><td>${r.unplaced}</td>${hasUrgency ? `<td>${esc(r.urgency ?? "")}</td>` : ""}</tr>`).join("")}</tbody></table>`;
  const bottomHtml = lastNest.groupSections
    ? lastNest.groupSections.map((g) => `<h2>${esc(g.title)}</h2><p>${g.sheets.map(esc).join("<br>") || "No sheets"}</p>${partsTable(g.parts)}`).join("")
    : `<h2>Parts ordered vs. placed</h2>\n    ${partsTable(orderedRows)}`;

  return `<style>
    .nest-report { font: 13px system-ui, -apple-system, sans-serif; color: #111111; }
    .nest-report table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; }
    .nest-report th, .nest-report td { border: 1px solid #cccccc; padding: 4px 8px; text-align: left; font-size: 12px; }
    .nest-report th { background: #f0f0f0; }
    .nest-report .sheet-page { page-break-before: always; margin-top: 16px; }
    .nest-report svg { max-width: 100%; height: auto; border: 1px solid #dddddd; }
    .nest-report .qty { display: inline-block; margin-left: 10px; padding: 1px 10px; border: 2px solid #111111; border-radius: 4px; font-size: 18px; }
  </style>
  <div class="nest-report">
    <h1>${esc(lastNest.title ?? "Sheet Metal Nest Report")}</h1>${detailsHtml}
    <p>${totalPlaced} part(s) placed on ${lastNest.sheets.length} sheet(s)${totalUnplaced ? `, ${totalUnplaced} didn't fit` : ""}. Overall utilisation ${Math.round(metrics.totalUtilisation * 100)}%.</p>
    ${extraHtml}
    <table><thead><tr><th>Sheet</th><th>Qty</th><th>Utilisation</th><th>Reusable remnant</th><th>Cutting time</th><th>Weight</th><th>Cost</th>${hasUrgency ? "<th>Most urgent</th>" : ""}</tr></thead><tbody>${coverRows}</tbody></table>
    ${sheetsHtml}
    ${bottomHtml}
    ${lastNest.footer ? `<p style="margin-top:16px;font-size:11px;color:#666666">${esc(lastNest.footer)}</p>` : ""}
  </div>`;
}

export function buildNestReportPdf(lastNest: LastNest): Uint8Array {
  const { metrics } = lastNest;
  const { totalPlaced, totalUnplaced, sheetRows, orderedRows, hasUrgency } = reportSpine(lastNest);

  const pdf = new PdfBuilder(PDF_LETTER);
  const margin = 36;
  const right = pdf.width - margin;
  const bottom = pdf.height - margin;
  let y = margin + 12;

  // The one page-break primitive PdfBuilder has none of — every caller
  // writes its own, same as truckNestingPlugin.ts's buildPrintPdf.
  const need = (space: number, afterBreak?: () => void) => {
    if (y + space <= bottom) return;
    pdf.addPage();
    y = margin + 12;
    afterBreak?.();
  };

  pdf.text(margin, y, lastNest.title ?? "Sheet Metal Nest Report", { size: 16, bold: true });
  y += 20;
  pdf.text(
    margin,
    y,
    `${totalPlaced} part(s) placed on ${lastNest.sheets.length} sheet(s)${totalUnplaced ? `, ${totalUnplaced} didn't fit` : ""}. Overall utilisation ${Math.round(metrics.totalUtilisation * 100)}%.`,
    { size: 10 },
  );
  y += 18;
  if (lastNest.details?.length) {
    for (let i = 0; i < lastNest.details.length; i += 2) {
      need(12);
      lastNest.details.slice(i, i + 2).forEach(([l, v], c) => pdf.text(margin + c * 270, y, `${l}: ${v}`, { size: 8 }));
      y += 11;
    }
    y += 4;
  }
  const extra = reportSummaryLines(lastNest);
  if (extra.kpis.length > 0) {
    // Four to a line: six or seven KPIs on one bold 9 pt line run off a Letter page.
    for (let i = 0; i < extra.kpis.length; i += 4) {
      pdf.text(margin, y, extra.kpis.slice(i, i + 4).map(([l, v]) => `${l}: ${v}`).join("   "), { size: 9, bold: true });
      y += i + 4 < extra.kpis.length ? 12 : 14;
    }
    for (const line of extra.stock) {
      need(14);
      pdf.text(margin, y, `Stock - ${line}`, { size: 9 });
      y += 12;
    }
    if (extra.groups) {
      pdf.text(margin, y, `Groups: ${extra.groups}`, { size: 9 });
      y += 12;
    }
  }
  y += 8;

  const sheetGroups = reportSheetGroups(lastNest);
  const coverCols = [margin, margin + 160, margin + 195, margin + 265, margin + 345, margin + 425, margin + 485];
  const coverHeader = () => {
    const labels = ["Sheet", "Qty", "Utilisation", "Remnant", "Cut time", "Weight", "Cost"];
    labels.forEach((l, i) => pdf.text(coverCols[i], y, l, { size: 9, bold: true }));
    y += 6;
    pdf.line({ x: margin, y }, { x: right, y }, { stroke: "#999999", width: 0.5 });
    y += 10;
  };
  coverHeader();
  for (const g of sheetGroups) {
    const r = sheetRows[g.first]!;
    need(14, coverHeader);
    pdf.text(coverCols[0]!, y, r.label, { size: 9 });
    pdf.text(coverCols[1]!, y, String(g.qty), { size: 9, bold: true });
    pdf.text(coverCols[2]!, y, `${Math.round(r.utilisation * 100)}%`, { size: 9 });
    pdf.text(coverCols[3]!, y, fmtRemnant(r.remnant, lastNest), { size: 9 });
    pdf.text(coverCols[4]!, y, fmtTime(r.cuttingTimeSec) + (g.qty > 1 ? " each" : ""), { size: 9 });
    pdf.text(coverCols[5]!, y, r.weightKg != null ? `${r.weightKg.toFixed(2)} kg` : "—", { size: 9 });
    pdf.text(coverCols[6]!, y, r.cost != null ? r.cost.toFixed(2) : "—", { size: 9 });
    y += 14;
  }

  for (const g of sheetGroups) {
    const i = g.first;
    pdf.addPage();
    y = margin + 12;
    pdf.text(margin, y, g.heading, { size: 13, bold: true });
    y += 16;
    if (g.qty > 1) {
      pdf.text(margin, y, `CUT x${g.qty} - ${sheetsText(g.indices)} are identical.`, { size: 11, bold: true });
      y += 15;
    }
    const urgent = hasUrgency ? sheetUrgency(placementsOn(lastNest, i)) : "";
    if (urgent) {
      pdf.text(margin, y, `Most urgent part: ${urgent}`, { size: 9, bold: true });
      y += 13;
    }

    const entities = sheetDrawingEntities(lastNest, i);
    const drawHeight = Math.min(pdf.height * 0.42, bottom - y - 100);
    if (drawHeight > 40 && entities.length > 0) {
      drawEntitiesToPdf(pdf, entities, { x: margin, y, width: right - margin, height: drawHeight }, { strokeColor: "#000000", strokeWidth: 0.9 });
      y += drawHeight + 14;
    }

    const partCols = [margin, margin + 30, margin + 220, margin + 300, margin + 400];
    const partHeader = () => {
      const labels = ["#", "Part", "Rotation", "Area", ...(hasUrgency ? ["Priority / due"] : [])];
      labels.forEach((l, idx) => pdf.text(partCols[idx], y, l, { size: 9, bold: true }));
      y += 6;
      pdf.line({ x: margin, y }, { x: right, y }, { stroke: "#999999", width: 0.5 });
      y += 10;
    };
    partHeader();
    for (const p of placementsOn(lastNest, i)) {
      need(14, partHeader);
      pdf.text(partCols[0], y, String(p.number), { size: 9 });
      pdf.text(partCols[1], y, p.name, { size: 9 });
      pdf.text(partCols[2], y, `${p.rotationDeg}°${p.mirrored ? " (mirrored)" : ""}`, { size: 9 });
      pdf.text(partCols[3], y, fmtArea(p.area, lastNest), { size: 9 });
      if (hasUrgency) pdf.text(partCols[4], y, urgencyText(p), { size: 9 });
      y += 14;
    }
  }

  const sumCols = hasUrgency ? [margin, margin + 200, margin + 260, margin + 320, margin + 390] : [margin, margin + 220, margin + 320, margin + 420];
  const sumHeader = () => {
    const labels = ["Part", "Ordered", "Placed", "Unplaced", ...(hasUrgency ? ["Priority / due"] : [])];
    labels.forEach((l, idx) => pdf.text(sumCols[idx], y, l, { size: 9, bold: true }));
    y += 6;
    pdf.line({ x: margin, y }, { x: right, y }, { stroke: "#999999", width: 0.5 });
    y += 10;
  };
  const sections = lastNest.groupSections ?? [{ title: "Parts ordered vs. placed", sheets: [], parts: orderedRows }];
  pdf.addPage();
  y = margin + 12;
  for (const sec of sections) {
    need(60);
    pdf.text(margin, y, sec.title, { size: 13, bold: true });
    y += 18;
    for (const l of sec.sheets) {
      need(12);
      pdf.text(margin, y, l, { size: 9 });
      y += 11;
    }
    if (sec.sheets.length > 0) y += 4;
    sumHeader();
    for (const r of sec.parts) {
      need(14, sumHeader);
      pdf.text(sumCols[0], y, r.name, { size: 9 });
      pdf.text(sumCols[1], y, String(r.ordered), { size: 9 });
      pdf.text(sumCols[2], y, String(r.placed), { size: 9, color: r.placed < r.ordered ? "#c0392b" : undefined });
      pdf.text(sumCols[3], y, String(r.unplaced), { size: 9, color: r.unplaced > 0 ? "#c0392b" : undefined });
      const urgency = (r as { urgency?: string }).urgency;
      if (hasUrgency && urgency) pdf.text(sumCols[4]!, y, urgency, { size: 9 });
      y += 14;
    }
    y += 12;
  }

  if (lastNest.footer) {
    need(24);
    y += 10;
    pdf.text(margin, y, lastNest.footer, { size: 8, color: "#666666" });
  }

  return pdf.bytes();
}
