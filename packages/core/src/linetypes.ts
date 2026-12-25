/**
 * Z-04: named linetypes — DXF's `LTYPE` table, authored clean-room from the
 * ISO 128 line-type descriptions (long dash / short dash / dot proportions),
 * not copied from any vendor's `.lin` file. `pattern` is in millimetres at
 * `$LTSCALE` = 1, alternating dash (positive, pen down) and gap (negative,
 * pen up) — the DXF group-49 convention — with `0` standing for a dot (DXF
 * draws a dot as a zero-length dash). `[]` means solid/continuous.
 *
 * Only these nine ship built in; anything else (a `.lin` import, {@link parseLin},
 * or a DXF LTYPE record) becomes a record in the document's `linetypes`
 * table instead of a entry here.
 */
export interface LinetypePattern {
  name: string;
  description: string;
  pattern: readonly number[];
}

export const CONTINUOUS = "CONTINUOUS";

export const BUILTIN_LINETYPES: Readonly<Record<string, LinetypePattern>> = {
  CONTINUOUS: { name: "CONTINUOUS", description: "Solid line", pattern: [] },
  DASHED: { name: "DASHED", description: "Dashed", pattern: [6, -3] },
  HIDDEN: { name: "HIDDEN", description: "Hidden (short dashes)", pattern: [3, -1.5] },
  CENTER: { name: "CENTER", description: "Center (long, short)", pattern: [12, -3, 3, -3] },
  PHANTOM: { name: "PHANTOM", description: "Phantom (long, short, short)", pattern: [12, -3, 3, -3, 3, -3] },
  DOT: { name: "DOT", description: "Dot", pattern: [0, -3] },
  DASHDOT: { name: "DASHDOT", description: "Dash dot", pattern: [6, -3, 0, -3] },
  BORDER: { name: "BORDER", description: "Border (long, short, short)", pattern: [6, -3, 1.5, -3, 1.5, -3] },
  DIVIDE: { name: "DIVIDE", description: "Divide (long, dot, dot)", pattern: [12, -3, 0, -3, 0, -3] },
};

/** Z-04: a custom linetype in the document's `linetypes` table (a `.lin` or DXF LTYPE import). */
export interface LinetypeRecord {
  /** A table record (other fields are kept as they are). */
  [key: string]: unknown;
  name: string;
  description?: string;
  /** Millimetres at LTSCALE 1, DXF group-49 convention (see {@link LinetypePattern}). */
  pattern: number[];
}

type LinetypeHost = { getRecord(table: string, name: string): unknown };
let activeHost: LinetypeHost | null = null;

/**
 * The document custom linetype names resolve against (set by `CommandBus` beside the active blocks and dimension
 * styles), so every renderer and writer that asks {@link builtinLinetype} sees imported patterns too.
 */
export function setActiveLinetypes(host: LinetypeHost | null): void {
  activeHost = host;
}

/** The document custom linetype names currently resolve against, so code that borrows the slot can put it back. */
export function activeLinetypes(): LinetypeHost | null {
  return activeHost;
}

/** A valid custom record from a table lookup, or null. */
export function asLinetypeRecord(r: unknown): LinetypeRecord | null {
  if (!r || typeof r !== "object") return null;
  const x = r as Partial<LinetypeRecord>;
  if (typeof x.name !== "string" || !Array.isArray(x.pattern) || !x.pattern.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  return { name: x.name, ...(typeof x.description === "string" ? { description: x.description } : {}), pattern: x.pattern };
}

/**
 * `name`'s pattern: a built-in, else a custom record of the active document (case-insensitive like DXF), falling
 * back to CONTINUOUS for an unknown or absent (BYLAYER-not-yet-resolved) name; never throws.
 */
export function builtinLinetype(name: string | undefined): LinetypePattern {
  if (!name) return BUILTIN_LINETYPES[CONTINUOUS];
  const builtin = BUILTIN_LINETYPES[name] ?? BUILTIN_LINETYPES[name.toUpperCase()];
  if (builtin) return builtin;
  const custom = asLinetypeRecord(activeHost?.getRecord("linetypes", name)) ?? asLinetypeRecord(activeHost?.getRecord("linetypes", name.toUpperCase()));
  if (custom) return { name: custom.name, description: custom.description ?? "", pattern: custom.pattern };
  return BUILTIN_LINETYPES[CONTINUOUS];
}

/**
 * Z-04: an AutoCAD-style `.lin` file -> linetype records. `*NAME, description` starts a definition and the next
 * `A, dash, gap, ...` line is its pattern (positive dash, negative gap, 0 dot), multiplied by `scale` (1 for
 * acadiso.lin's millimetres, 25.4 for acad.lin's inches). Complex elements in brackets (text or shapes) are left out
 * and reported, keeping the dash rhythm. Never throws.
 */
export function parseLin(text: string, scale = 1): { linetypes: LinetypeRecord[]; issues: string[] } {
  const linetypes: LinetypeRecord[] = [];
  const issues: string[] = [];
  let pending: { name: string; description: string; line: number } | null = null;
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = raw.replace(/;.*$/, "").trim();
    if (!line) return;
    if (line.startsWith("*")) {
      if (pending) issues.push(`line ${pending.line}: ${pending.name} has no pattern`);
      const comma = line.indexOf(",");
      const name = (comma < 0 ? line.slice(1) : line.slice(1, comma)).trim();
      const description = comma < 0 ? "" : line.slice(comma + 1).trim();
      pending = name ? { name, description, line: i + 1 } : null;
      if (!name) issues.push(`line ${i + 1}: a definition without a name`);
      return;
    }
    if (!pending) return;
    const def: { name: string; description: string; line: number } = pending;
    pending = null;
    if (!/^A\s*,/i.test(line)) {
      issues.push(`line ${i + 1}: ${def.name} - only "A," alignment is supported`);
      return;
    }
    let body = line.replace(/^A\s*,/i, "");
    if (/\[/.test(body)) {
      issues.push(`line ${i + 1}: ${def.name} - text/shape elements left out`);
      body = body.replace(/\[[^\]]*\]\s*,?/g, "");
    }
    const values = body.split(",").map((v) => v.trim()).filter((v) => v !== "").map(Number);
    if (values.length === 0 || values.some((v) => !Number.isFinite(v))) {
      issues.push(`line ${i + 1}: ${def.name} - unreadable pattern`);
      return;
    }
    if (values.length > 12) issues.push(`line ${i + 1}: ${def.name} - more than 12 elements (AutoCAD's limit), kept anyway`);
    const name = def.name.replace(/[<>/\\":;?*|,=`]/g, "_");
    linetypes.push({ name, ...(def.description ? { description: def.description } : {}), pattern: values.map((v) => v * scale) });
  });
  if (pending) issues.push(`line ${(pending as { line: number }).line}: ${(pending as { name: string }).name} has no pattern`);
  return { linetypes, issues };
}

/** Linetype records -> `.lin` text (millimetres, `scale` divides back), readable by {@link parseLin} and by AutoCAD. */
export function writeLin(records: readonly LinetypeRecord[], scale = 1): string {
  const num = (v: number) => String(Math.round((v / scale) * 1e6) / 1e6);
  return records.map((r) => `*${r.name},${r.description ?? ""}\nA,${r.pattern.map(num).join(",")}\n`).join("");
}

/**
 * A world-space pattern (mm, see {@link LinetypePattern}) → `CanvasRenderingContext2D.setLineDash`
 * segments in **screen pixels**, honoring `$LTSCALE` and the current zoom.
 * `[]` (solid) both for a genuinely continuous linetype and as an LOD
 * fallback: once `$LTSCALE` and zoom have shrunk the pattern's period under
 * a few pixels, drawing it dashed would just be antialiasing noise, not a
 * readable dash — draw it solid instead, same as DXF viewers do.
 *
 * @param pxPerWorldUnit Screen pixels per world (mm) unit — a viewport's zoom.
 */
export function screenDashPattern(pattern: readonly number[], ltscale: number, pxPerWorldUnit: number): number[] {
  if (pattern.length === 0) return [];
  const factor = Math.max(ltscale, 1e-6) * pxPerWorldUnit;
  const px = pattern.map((v) => Math.max(Math.abs(v) * factor, v === 0 ? 1.5 : 0.5));
  const period = px.reduce((a, b) => a + b, 0);
  return period < 6 ? [] : px;
}

/** The scale a pattern is drawn at: the drawing's `$LTSCALE` times the entity's own `linetypeScale` (a missing, non-finite or non-positive one counts as 1, as AutoCAD reads group 48). */
export function effectiveLtscale(drawingLtscale: number, entity: { linetypeScale?: number }): number {
  const own = entity.linetypeScale;
  return drawingLtscale * (typeof own === "number" && Number.isFinite(own) && own > 0 ? own : 1);
}
