import type { Group } from "./groups";
import type { Constraint } from "./constraints";
import type { TableRecord } from "./tables";
import type { ImageRefs } from "./dxfImages";

/**
 * X-08: the Sketchor-only data a DXF carries so Sketchor -> DXF -> Sketchor
 * is lossless. Two carriers, both under the `SKETCHOR` APPID/name:
 *  - per entity: `1001 SKETCHOR` XDATA with `1000` strings (name untagged for
 *    older readers, then `id=`, `fill=`, `construction=1`, `draworder=`);
 *  - per document: one XRECORD (`SKETCHOR_DATA` in the root dictionary) with
 *    a JSON blob split over group-1 chunks (groups, constraints, params,
 *    per-block extras). Ids in it are the entity ids restored from XDATA.
 */

export interface EntityXdata {
  name?: string;
  id?: string;
  fill?: string;
  construction?: boolean;
  /** H-08: file order already paints correctly elsewhere; this restores the number itself. */
  drawOrder?: number;
  /** B-25: on an INSERT of an anonymous `*U<n>` block, the dynamic block it is an instance of… */
  block?: string;
  /** …and that instance's parameter values. */
  params?: Record<string, number | string>;
  /** DR-02: the text with its object fields, when the record itself holds the evaluated text. */
  field?: string;
}

export interface BlockExtras {
  explodable?: boolean;
  scaleUniformly?: boolean;
  description?: string;
  units?: number;
  dynamic?: unknown;
  constraints?: Constraint[];
  /** D-12: a table block's cell data. */
  table?: unknown;
  /** Which of the document's `pictures` each image of the definition shows. */
  images?: ImageRefs;
  /** D-08: annotative flag + scales (and per-scale offsets) of the definition's own objects, by entity id. */
  annotative?: Record<string, string[]>;
  annoOffsets?: Record<string, Record<string, { x: number; y: number }>>;
}

export interface SketchorDocData {
  v: 1;
  groups?: Group[];
  constraints?: Constraint[];
  params?: TableRecord[];
  /** SK-12: the named rows of parameter values. */
  configurations?: TableRecord[];
  /** SK-09: editable array records (they name entities by id). */
  patterns?: TableRecord[];
  /** MD-04b: the 3D features and the sketches they are made from (mm; curves named by entity id). */
  features?: TableRecord[];
  sketches?: TableRecord[];
  blocks?: Record<string, BlockExtras>;
  /** D-10: dimension fields DXF has no group for (associations, driving value, per-dimension overrides…), by entity id. */
  dims?: Record<string, Record<string, unknown>>;
  /** D-05: the inserts written as the block content of a MULTILEADER, by the leader's id (mm). The record itself says where they sit now. */
  callouts?: Record<string, Record<string, unknown>>;
  /** D-10: full `dimStyles` records (child styles, arrow kinds, colours…). */
  dimStyles?: TableRecord[];
  /** L-07: the exact `layouts` records (plot style, attributes, margins in paper units). */
  layouts?: TableRecord[];
  /** L-07: set when paper space was written in plot units; absent in older files, whose sheets are in drawing units. */
  paperUnits?: "plot";
  /** L-07: each viewport's own fields (mm, exact), by entity id. */
  viewports?: Record<string, Record<string, unknown>>;
  /** D-08: annotative flag + supported scales by entity id (`[]` = every scale), and the drawing's annotation scale settings. */
  annotative?: Record<string, string[]>;
  /** D-08: per-scale position overrides by entity id (scale name -> offset, mm). */
  annoOffsets?: Record<string, Record<string, { x: number; y: number }>>;
  annotation?: { scale?: string; scales?: string[]; allVisible?: boolean };
  /** L-04: the sheet set's shared title-block attributes. */
  sheetSet?: Record<string, string>;
  /** X-08: the boundary entities an associative hatch follows, by hatch id (only those whose HATCH record could not name them). */
  hatches?: Record<string, string[]>;
  /** The pictures (data URIs, each once) and which one every image shows, by entity id (`dxfImages.ts`). */
  pictures?: string[];
  images?: ImageRefs;
  /** SK-14: the formulas of a curve-from-formulas spline, by entity id. */
  equations?: Record<string, { x: string; y: string; from: string; to: string; samples: number }>;
}

export const SKETCHOR_DICT_KEY = "SKETCHOR_DATA";
const CHUNK = 1000;
const TAG = /^(id|fill|construction|draworder|name|block|params\+?|field\+?)=([\s\S]*)$/;
const PARAM_CHUNK = 200;

/**
 * `1001 SKETCHOR` block for one entity, or "" when it has nothing Sketchor-specific.
 * `dynamic` (B-25): the dynamic block an anonymous `*U` INSERT stands for and its values (JSON, split over `params=` / `params+=` lines because one XDATA string holds 250 characters).
 */
export function entityXdataText(e: { id?: string; name?: string; fill?: string; construction?: boolean; drawOrder?: number; type?: string; text?: string }, dynamic?: { block: string; params: Record<string, number | string> }): string {
  const lines: string[] = [];
  if (e.name) lines.push(e.name);
  if (e.id) lines.push(`id=${e.id}`);
  if (e.fill) lines.push(`fill=${e.fill}`);
  if (e.construction) lines.push("construction=1");
  if (e.drawOrder) lines.push(`draworder=${e.drawOrder}`);
  if (dynamic) {
    lines.push(`block=${dynamic.block}`);
    const json = JSON.stringify(dynamic.params).replace(/[^\x21-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    for (let i = 0; i < json.length; i += PARAM_CHUNK) lines.push(`${i === 0 ? "params=" : "params+="}${json.slice(i, i + PARAM_CHUNK)}`);
  }
  if ((e.type === "text" || e.type === "mtext") && e.text?.includes("{{obj:")) {
    const template = JSON.stringify(e.text).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    for (let i = 0; i < template.length; i += PARAM_CHUNK) lines.push(`${i === 0 ? "field=" : "field+="}${template.slice(i, i + PARAM_CHUNK)}`);
  }
  if (lines.length === 0) return "";
  return `1001\nSKETCHOR\n` + lines.map((l) => `1000\n${l.replace(/[\r\n]+/g, " ").slice(0, 250)}\n`).join("");
}

/** Reads the SKETCHOR XDATA group(s) out of a record's pairs. */
export function parseEntityXdata(pairs: readonly { code: number; value: string }[]): EntityXdata {
  const out: EntityXdata = {};
  const i = pairs.findIndex((p) => p.code === 1001 && p.value.trim() === "SKETCHOR");
  if (i === -1) return out;
  let paramsJson = "";
  let fieldJson = "";
  for (let j = i + 1; j < pairs.length && pairs[j].code !== 1001; j++) {
    if (pairs[j].code !== 1000) continue;
    const v = pairs[j].value;
    const m = TAG.exec(v);
    if (!m) {
      if (out.name === undefined) out.name = v; // legacy / untagged = the name
      continue;
    }
    if (m[1] === "id") out.id = m[2];
    else if (m[1] === "fill") out.fill = m[2];
    else if (m[1] === "construction") out.construction = m[2] === "1";
    else if (m[1] === "draworder") {
      const n = Number(m[2]);
      if (Number.isFinite(n) && n !== 0) out.drawOrder = n;
    }
    else if (m[1] === "name") out.name = m[2];
    else if (m[1] === "block") out.block = m[2];
    else if (m[1] === "params") paramsJson = m[2];
    else if (m[1] === "params+") paramsJson += m[2];
    else if (m[1] === "field") fieldJson = m[2];
    else if (m[1] === "field+") fieldJson += m[2];
  }
  if (fieldJson) {
    try {
      const t = JSON.parse(fieldJson) as unknown;
      if (typeof t === "string") out.field = t;
    } catch {
      /* a damaged record: the evaluated text stays */
    }
  }
  if (paramsJson) {
    try {
      const p = JSON.parse(paramsJson) as unknown;
      if (p && typeof p === "object" && !Array.isArray(p)) {
        const clean: Record<string, number | string> = {};
        for (const [k, v] of Object.entries(p as Record<string, unknown>)) if (typeof v === "number" || typeof v === "string") clean[k] = v;
        out.params = clean;
      }
    } catch {
      /* a damaged record: the instance simply shows its defaults */
    }
  }
  return out;
}

/** JSON -> ASCII-only chunks (non-ASCII escaped so any DXF codepage survives). */
export function encodeDocData(data: SketchorDocData): string[] {
  const json = JSON.stringify(data).replace(/[\u007f-￿]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  const chunks: string[] = [];
  for (let i = 0; i < json.length; i += CHUNK) chunks.push(json.slice(i, i + CHUNK));
  return chunks;
}

export function decodeDocData(chunks: readonly string[]): SketchorDocData | null {
  try {
    const v = JSON.parse(chunks.join(""));
    return v && typeof v === "object" && v.v === 1 ? (v as SketchorDocData) : null;
  } catch {
    return null;
  }
}
