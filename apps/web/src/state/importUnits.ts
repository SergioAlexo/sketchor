import { MM_PER_INSUNIT, type DxfImportReport, type DxfUnitSource, type Entity, type SvgUnits } from "@sketchor/core";

/**
 * The unit a DXF/DWG import was read in, shown on the import banner. A
 * guessed unit (`inferred` / `none`) comes with buttons that re-read the
 * geometry in another unit — see `reinterpretImportUnits` in store.ts.
 */
export interface ImportUnits {
  /** `$INSUNITS` code the coordinates were read in (0 = left as-is). */
  code: number;
  source: DxfUnitSource | "user" | "svg-assumed";
  /** mm per raw file unit when that isn't an `$INSUNITS` code — an SVG read at 96 dpi. Overrides `code` when re-reading. */
  fileUnitMm?: number;
  /** Set for an overlay import: only that layer is re-read. */
  layer?: string;
}

/** How much the imported geometry grows when it is re-read as `$INSUNITS` code `to` instead of the unit it was read in. */
export function reinterpretFactor(from: Pick<ImportUnits, "code" | "fileUnitMm">, to: number): number {
  return (MM_PER_INSUNIT[to] ?? 1) / (from.fileUnitMm ?? MM_PER_INSUNIT[from.code] ?? 1);
}

/** Import report for an SVG: what was read, in the DXF report's shape (an SVG has nothing to skip that we can count). */
export function svgReport(entities: Entity[]): DxfImportReport {
  const counts = new Map<string, number>();
  for (const e of entities) counts.set(e.type.toUpperCase(), (counts.get(e.type.toUpperCase()) ?? 0) + 1);
  return { parsed: [...counts].map(([type, count]) => ({ type, count })), skipped: [] };
}

/** The banner's unit record for a parsed SVG. A size the file never stated (96 dpi assumed) is amber and re-readable, like a DXF with no $INSUNITS. */
export function svgImportUnits(units: SvgUnits, layer?: string): ImportUnits {
  const assumed = units.source === "assumed";
  return {
    code: assumed ? 4 : (units.insUnits ?? 4),
    source: assumed ? "svg-assumed" : "insunits",
    ...(assumed ? { fileUnitMm: units.mmPerUserUnit } : {}),
    ...(layer !== undefined ? { layer } : {}),
  };
}
