import type { MTextColumns } from "../entities";

/**
 * D-04: MTEXT columns in DXF. AC1032 keeps them in an "Embedded Object" after the MTEXT's own groups, the whole text in
 * the one record. Older files split the text over linked MTEXT records and describe the columns in `ACAD` XDATA of the
 * first one. Read both; write the embedded object.
 */

interface Pair {
  code: number;
  value: string;
}

export interface DxfColumns {
  columns: MTextColumns;
  /** Width of one column (0 = the record does not say). */
  width: number;
  /** Handles of the records holding the text of the other columns (older files), upper case. */
  linked: string[];
}

const MAX_HEIGHTS = 200;

/** An MTEXT record's own groups, without its embedded object (which repeats codes 10, 11, 40.. with other meanings). */
export function splitEmbedded<T extends Pair>(pairs: readonly T[]): { own: T[]; embedded: T[] } {
  const at = pairs.findIndex((p) => p.code === 101);
  if (at < 0) return { own: pairs as T[], embedded: [] };
  const end = pairs.findIndex((p, i) => i > at && p.code >= 1000);
  const stop = end < 0 ? pairs.length : end;
  return { own: [...pairs.slice(0, at), ...pairs.slice(stop)], embedded: pairs.slice(at + 1, stop) };
}

function make(type: number, count: number, gutter: number, height: number, auto: boolean, heights: number[], reversed: boolean): MTextColumns | null {
  if (type !== 1 && type !== 2) return null;
  const ok = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  const manual = type === 2 && !auto && heights.length > 0;
  return {
    type: type === 1 ? "static" : "dynamic",
    count: Math.min(MAX_HEIGHTS, Math.max(1, Math.round(ok(count)) || heights.length || 1)),
    gutter: ok(gutter),
    ...(ok(height) && !manual ? { height } : {}),
    ...(type === 2 && !manual ? { autoHeight: true } : {}),
    ...(manual ? { heights: heights.slice(0, MAX_HEIGHTS).map(ok) } : {}),
    ...(reversed ? { reversed: true } : {}),
  };
}

function fromEmbedded(pairs: readonly Pair[]): DxfColumns | null {
  const n = (code: number) => {
    const p = pairs.find((q) => q.code === code);
    return p ? Number(p.value) || 0 : 0;
  };
  const width = n(44);
  const gutter = n(45);
  // Dynamic columns of automatic height store no count: it follows from the total width.
  const count = n(72) || (width + gutter > 0 ? Math.round((n(42) + gutter) / (width + gutter)) : 1);
  const columns = make(n(71), count, gutter, n(41), n(73) !== 0, pairs.filter((p) => p.code === 46).map((p) => Number(p.value)), n(74) !== 0);
  return columns ? { columns, width: Math.max(0, width), linked: [] } : null;
}

/** The pairs between `<name>_BEGIN` and `<name>_END` in the record's `ACAD` XDATA. */
function section(pairs: readonly Pair[], name: string): Pair[] {
  const start = pairs.findIndex((p) => p.code === 1000 && p.value.trim() === `${name}_BEGIN`);
  if (start < 0) return [];
  const end = pairs.findIndex((p, i) => i > start && p.code === 1000 && p.value.trim() === `${name}_END`);
  return end < 0 ? [] : pairs.slice(start + 1, end);
}

function fromXdata(pairs: readonly Pair[]): DxfColumns | null {
  const info = section(pairs, "ACAD_MTEXT_COLUMN_INFO");
  if (info.length === 0) return null;
  const v = new Map<number, number>();
  const heights: number[] = [];
  for (let i = 0; i + 1 < info.length; i += 2) {
    const key = Number(info[i].value);
    const value = Number(info[i + 1].value);
    if (key === 50) {
      while (heights.length < value && i + 2 < info.length && info[i + 2].code === 1040) {
        heights.push(Number(info[i + 2].value));
        i++;
      }
    } else v.set(key, value);
  }
  const height = Number(section(pairs, "ACAD_MTEXT_DEFINED_HEIGHT").find((p) => p.code === 1040)?.value ?? 0);
  const columns = make(v.get(75) ?? 0, v.get(76) ?? 0, v.get(49) ?? 0, height, (v.get(79) ?? 0) !== 0, heights, (v.get(78) ?? 0) !== 0);
  if (!columns) return null;
  const linked = section(pairs, "ACAD_MTEXT_COLUMNS").filter((p) => p.code === 1005).map((p) => p.value.trim().toUpperCase());
  return { columns, width: Math.max(0, v.get(48) ?? 0), linked };
}

/** The columns of an MTEXT record, or null when it has none. */
export function columnsFromDxf(pairs: readonly Pair[]): DxfColumns | null {
  const { embedded } = splitEmbedded(pairs);
  if (embedded.length > 0) return fromEmbedded(embedded);
  return pairs.some((p) => p.code === 1000 && p.value.trim() === "ACAD_MTEXT_COLUMN_INFO_BEGIN") ? fromXdata(pairs) : null;
}

/** The embedded object's groups for an MTEXT with columns; `shown` is its laid-out size (all columns). */
export function columnsToDxf(
  e: { at: { x: number; y: number }; rotation: number; attachment: number; width: number },
  c: MTextColumns,
  shown: { width: number; height: number; columns: number },
): [number, number | string][] {
  const manual = c.type === "dynamic" && !c.autoHeight && !!c.heights?.length;
  const auto = c.type === "dynamic" && !manual;
  const count = c.type === "static" ? Math.max(1, c.count) : manual ? c.heights!.length : shown.columns;
  return [
    [101, "Embedded Object"],
    [70, Math.min(9, Math.max(1, Math.round(e.attachment || 1)))],
    [10, Math.cos(e.rotation)],
    [20, Math.sin(e.rotation)],
    [30, 0],
    [11, e.at.x],
    [21, e.at.y],
    [31, 0],
    [40, e.width],
    [41, manual ? 0 : (c.height ?? shown.height)],
    [42, count * e.width + (count - 1) * c.gutter],
    [43, manual ? Math.max(...c.heights!, 0) : (c.height ?? shown.height)],
    [71, c.type === "static" ? 1 : 2],
    [72, auto ? 0 : count],
    [44, e.width],
    [45, c.gutter],
    [73, auto ? 1 : 0],
    [74, c.reversed ? 1 : 0],
    ...(manual ? c.heights!.map((h): [number, number] => [46, h]) : []),
  ];
}
