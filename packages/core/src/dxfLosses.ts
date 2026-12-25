/**
 * X-06/X-09: what a DXF holds that opening it leaves behind without any shape going missing, so nothing on screen would
 * tell: found here from the raw records, worded and reported by `parseDxf`. Pure and tolerant of malformed records.
 */
interface Rec {
  type: string;
  pairs: readonly { code: number; value: string }[];
}

/** Up to four names and how many more there are. */
export const listNames = (names: readonly string[]): string => (names.length > 4 ? `${names.slice(0, 4).join(", ")} +${names.length - 4}` : names.join(", "));

/** Applications whose extended data Sketchor reads or AutoCAD rewrites by itself. */
const KNOWN_APPS = /^(ACAD|ACDB|ACCM|SKETCHOR|GRADIENTCOLOR|HATCHBACKGROUNDCOLOR)/i;

/** Applications (XDATA `1001` names) with data attached to these entities. */
export function appsWithXdata(records: readonly Rec[]): string[] {
  const apps = new Set<string>();
  for (const r of records) for (const p of r.pairs) if (p.code === 1001 && p.value.trim() && !KNOWN_APPS.test(p.value.trim())) apps.add(p.value.trim());
  return [...apps].sort();
}

/** Layers with a transparency of their own (`AcCmTransparency` XDATA on the LAYER record). */
export function transparentLayers(tableRecords: readonly Rec[]): string[] {
  const out: string[] = [];
  for (const r of tableRecords) {
    if (r.type !== "LAYER") continue;
    const i = r.pairs.findIndex((p) => p.code === 1001 && p.value.trim().toUpperCase() === "ACCMTRANSPARENCY");
    const v = i >= 0 && r.pairs[i + 1]?.code === 1071 ? parseInt(r.pairs[i + 1].value, 10) : 0;
    const name = r.pairs.find((p) => p.code === 2)?.value.trim();
    if (name && v >>> 24 === 2 && (v & 0xff) < 255) out.push(name);
  }
  return out;
}

/** The groups that lift a kind off the drawing plane: Z of its points, elevation (38) and thickness (39). */
const HEIGHT_GROUPS: Record<string, readonly number[]> = {
  LINE: [30, 31, 39],
  CIRCLE: [30, 39],
  ARC: [30, 39],
  POINT: [30, 39],
  ELLIPSE: [30],
  SPLINE: [30, 31],
  LWPOLYLINE: [38, 39],
  POLYLINE: [30, 39],
  VERTEX: [30],
  TEXT: [30, 39],
  MTEXT: [30],
  INSERT: [30],
};

export function hasHeights(records: readonly Rec[]): boolean {
  return records.some((r) => {
    const groups = HEIGHT_GROUPS[r.type];
    return !!groups && r.pairs.some((p) => p.code < 1000 && groups.includes(p.code) && Math.abs(parseFloat(p.value)) > 1e-9);
  });
}

/** Blocks that stand for another file (an XREF: BLOCK flag 4 or 8, its path in group 1). */
export function externalReferences(blockRecords: readonly Rec[]): { name: string; path: string }[] {
  const of = (r: Rec, code: number) => r.pairs.find((p) => p.code === code)?.value.trim() ?? "";
  return blockRecords.filter((r) => r.type === "BLOCK" && (parseInt(of(r, 70), 10) & 12) !== 0 && of(r, 2)).map((r) => ({ name: of(r, 2), path: of(r, 1) }));
}
