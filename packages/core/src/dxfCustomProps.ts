import { resolveParams } from "./expr";
import type { TableRecord } from "./tables";

/**
 * T-45 / L-04: DXF drawing custom properties (AutoCAD's DWGPROPS "Custom" tab, HEADER `$CUSTOMPROPERTYTAG` /
 * `$CUSTOMPROPERTY` pairs, AC1027+). Sketchor writes its named parameters and sheet-set attributes there so other
 * CAD shows them and their title-block fields can use them; exact data still rides the SKETCHOR record. A foreign
 * file's custom properties come back as sheet-set attributes - the values its title-block fields expect.
 */

const clean = (s: string): string => s.replace(/[\r\n]+/g, " ").trim();

/** HEADER text for the properties, in order; empty or repeated tags (case-insensitive) are skipped. */
export function customPropertiesHeader(entries: readonly (readonly [string, string])[]): string {
  const seen = new Set<string>();
  let out = "";
  for (const [tagIn, value] of entries) {
    const tag = clean(tagIn);
    if (!tag || seen.has(tag.toUpperCase())) continue;
    seen.add(tag.toUpperCase());
    out += `9\n$CUSTOMPROPERTYTAG\n1\n${tag}\n9\n$CUSTOMPROPERTY\n1\n${clean(value)}\n`;
  }
  return out;
}

/** What a drawing publishes: its sheet-set attributes, then every parameter that evaluates (value rounded to 1e-6). */
export function documentCustomProperties(params: readonly TableRecord[] = [], sheetSet: Readonly<Record<string, string>> = {}): [string, string][] {
  const out: [string, string][] = Object.entries(sheetSet).map(([k, v]) => [k, String(v)]);
  for (const [name, r] of resolveParams(params)) {
    if (r.value === undefined) continue;
    const v = Math.round(r.value * 1e6) / 1e6;
    out.push([name, String(Object.is(v, -0) ? 0 : v)]);
  }
  return out;
}

/** Reads the HEADER's custom properties (tag → value); a tag without a following value maps to "". Never throws. */
export function readCustomProperties(pairs: readonly { code: number; value: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  let inHeader = false;
  let tag: string | null = null;
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    if (p.code === 0) {
      if (p.value.trim() === "SECTION" && pairs[i + 1]?.code === 2) inHeader = pairs[i + 1].value.trim() === "HEADER";
      else if (p.value.trim() === "ENDSEC") {
        if (inHeader) break;
      }
      continue;
    }
    if (!inHeader || p.code !== 9) continue;
    const name = p.value.trim();
    const val = pairs[i + 1] && pairs[i + 1].code === 1 ? pairs[i + 1].value : null;
    if (name === "$CUSTOMPROPERTYTAG") {
      tag = val !== null ? clean(val) : null;
      if (tag && !(tag in out)) out[tag] = "";
    } else if (name === "$CUSTOMPROPERTY" && tag) {
      out[tag] = val !== null ? clean(val) : "";
      tag = null;
    }
  }
  return out;
}

/**
 * The sheet-set attributes of a file Sketchor wrote and another program may have edited since: the exact `stored` ones,
 * with what the HEADER now says where it differs, plus the properties added there. Properties that only publish a
 * parameter are left to the `params` table. A property missing from the HEADER keeps its stored value, because
 * programs that do not know these variables drop them all.
 */
export function mergeCustomProperties(stored: Readonly<Record<string, string>>, header: Readonly<Record<string, string>>, params: readonly TableRecord[]): Record<string, string> {
  const out: Record<string, string> = { ...stored };
  const keyOf = new Map(Object.keys(stored).map((k) => [clean(k).toUpperCase(), k] as const));
  const published = new Set(params.map((p) => clean(p.name).toUpperCase()));
  for (const [tag, value] of Object.entries(header)) {
    const key = keyOf.get(tag.toUpperCase());
    if (key !== undefined) {
      if (clean(String(stored[key])) !== value) out[key] = value;
    } else if (!published.has(tag.toUpperCase())) out[tag] = value;
  }
  return out;
}
