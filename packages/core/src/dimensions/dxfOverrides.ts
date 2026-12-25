import type { TableRecord } from "../tables";
import type { DimStyle } from "./style";
import { dimStyleOf } from "./style";
import { HANDLE_CODES, dimStyleFromDxf, dimStyleToDxf, handlesToNames, nameDefault, namesToHandles, type DxfPair } from "./dxfVars";

/**
 * D-10: per-dimension style overrides, as AutoCAD stores them - XDATA under `ACAD` on the DIMENSION (or LEADER):
 * `1000 DSTYLE`, `1002 {`, then pairs of `1070 <DIMSTYLE group code>` and its value (`1040` real, `1070` integer,
 * `1000` string, `1005` handle of an arrow block or text style), `1002 }`. Both directions go through the DIMSTYLE variable
 * mapping in `dxfVars.ts`: an override is simply a variable whose value differs from the dimension's style.
 */

export interface RawPair {
  code: number;
  value: string;
}

/** The override variables on a record, as DIMSTYLE group pairs (handles as names, `name` looks one up). Empty when it has none or the list is malformed. */
export function readDstyleXdata(pairs: readonly RawPair[], name: (code: number, handle: string) => string | undefined = () => undefined): RawPair[] {
  const out: RawPair[] = [];
  let i = pairs.findIndex((p) => p.code === 1001 && p.value.trim().toUpperCase() === "ACAD");
  if (i < 0) return out;
  for (i++; i < pairs.length && pairs[i].code !== 1001; i++) {
    if (pairs[i].code !== 1000 || pairs[i].value.trim().toUpperCase() !== "DSTYLE") continue;
    if (pairs[i + 1]?.code !== 1002 || pairs[i + 1].value.trim() !== "{") return out;
    for (let j = i + 2; j + 1 < pairs.length; j += 2) {
      if (pairs[j].code !== 1070) break; // the closing brace, or a damaged list
      const code = Number(pairs[j].value);
      const v = pairs[j + 1];
      if (v.code === 1005) {
        out.push(...handlesToNames([{ code, value: v.value }], name).filter((p) => p.code !== code));
      } else if (v.code === 1040 || v.code === 1070 || v.code === 1000) out.push({ code, value: v.value });
      else break;
    }
    return out;
  }
  return out;
}

const asRaw = (pairs: readonly DxfPair[]): RawPair[] => pairs.map(([code, value]) => ({ code, value: String(value) }));

/**
 * What the override pairs (file units) change relative to `base` (a style record in mm): only the fields that
 * really differ, in mm. `mmPerFileUnit` is the drawing's unit factor.
 */
export function overridesFromDstyle(base: TableRecord | undefined, over: readonly RawPair[], mmPerFileUnit = 1): Partial<DimStyle> {
  if (over.length === 0) return {};
  const basePairs = asRaw(dimStyleToDxf(dimStyleOf(base), 1 / mmPerFileUnit));
  // `dimStyleFromDxf` takes the first value of a code, so the overrides go in front. Parsing both ways makes the
  // coupled variables (DIMTOL/DIMLIM/DIMTP/DIMTM, DIMTSZ) come out as they would for a whole style.
  const plain = dimStyleFromDxf("base", basePairs, mmPerFileUnit) as Record<string, unknown>;
  const changed = dimStyleFromDxf("base", [...over, ...basePairs], mmPerFileUnit) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const resolved = dimStyleOf(base) as Record<string, unknown>;
  // A variable the base style leaves out (an empty prefix, say) compares against the value the style resolves to.
  for (const [key, v] of Object.entries(changed)) if (key !== "name" && v !== (plain[key] ?? resolved[key])) out[key] = v;
  // A head the dimension's own variables take away again has to be named as gone.
  for (const key of ["arrowBlock", "arrow1", "arrow2"]) if (resolved[key] && changed[key] === undefined && over.some((p) => p.code === 173 || HANDLE_CODES[p.code] !== undefined)) out[key] = "";
  return out as Partial<DimStyle>;
}

const STRING_CODES = new Set([3, 4]);
const isReal = (code: number): boolean => (code >= 40 && code <= 59) || (code >= 140 && code <= 149);

/**
 * The `ACAD` XDATA for a dimension's overrides, or "" when no override has a DXF variable. `fileUnitsPerMm` is the
 * writer's scale, `handle` the record an arrow block or text style has in the file; without one that override stays in the Sketchor record.
 */
export function dstyleXdata(base: TableRecord | undefined, overrides: Partial<DimStyle> | undefined, fileUnitsPerMm = 1, handle: (code: number, name: string) => string | undefined = () => undefined): string {
  if (!overrides || Object.keys(overrides).length === 0) return "";
  const before = new Map(dimStyleToDxf(dimStyleOf(base), fileUnitsPerMm));
  const after = new Map(dimStyleToDxf(dimStyleOf(base, overrides), fileUnitsPerMm));
  const lines: string[] = [];
  for (const code of new Set([...before.keys(), ...after.keys()])) {
    if (HANDLE_CODES[code] !== undefined) {
      const name = String(after.get(code) ?? nameDefault(code));
      if (name !== String(before.get(code) ?? nameDefault(code))) for (const [c, h] of namesToHandles([[code, name]], handle)) lines.push(`1070\n${c}\n1005\n${h}\n`);
      continue;
    }
    const value = after.get(code) ?? (STRING_CODES.has(code) ? "" : undefined);
    if (value === undefined || value === before.get(code)) continue;
    const type = STRING_CODES.has(code) ? 1000 : isReal(code) ? 1040 : 1070;
    const text = typeof value === "string" ? value.replace(/[\r\n]+/g, " ").slice(0, 250) : String(type === 1040 ? Number(value.toFixed(8)) : Math.round(value));
    lines.push(`1070\n${code}\n${type}\n${text}\n`);
  }
  return lines.length ? `1001\nACAD\n1000\nDSTYLE\n1002\n{\n${lines.join("")}1002\n}\n` : "";
}
