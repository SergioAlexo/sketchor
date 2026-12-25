import { hexToRgb, aciToHex } from "../aci";
import { pair } from "../dxfw/write";
import { unescapeDxfText } from "../dxfText";
import type { TableRecord } from "../tables";
import { arrowBlockName, arrowKindOf } from "./dxfVars";
import { dimStyleOf } from "./style";

/**
 * D-05: MLEADERSTYLE objects, the styles of MULTILEADERs. A leader in Sketchor uses a `dimStyles` record, so a leader
 * style is one too: sizes, colours, arrow and text style are ordinary style fields, and what a dimension style has no
 * field for rides in the record's `mleader` value. The linetype handle and a content block are not kept (a style with
 * block content is written back as a text style).
 */
export interface LeaderStyleExtras {
  /** The MLEADERSTYLE's own name when the record had to take another (a DIMSTYLE of that name exists). */
  name?: string;
  /** The record exists for leaders only: no DIMSTYLE is written unless a dimension uses it. */
  only?: boolean;
  /** mm: dogleg length (43), gap between aligned leaders (46), break size (143). */
  landing?: number;
  alignSpace?: number;
  breakGap?: number;
  /** Groups without a length, as in the file. */
  props?: [number, string][];
}

interface Pair {
  code: number;
  value: string;
}
interface Rec {
  type: string;
  pairs: readonly Pair[];
}

const BYBLOCK = 0xc1000000 | 0;
const NUMBER = /^-?\d+(\.\d*)?([eE][-+]?\d+)?$/;

/** Unitless groups with the value written when the style says nothing. */
const PLAIN: Record<number, string> = {
  179: "2", 171: "1", 172: "0", 90: "2", 40: "0.0", 41: "0.0", 173: "1", 290: "1", 291: "1", 174: "1", 175: "1", 176: "0", 178: "1",
  297: "0", 94: String(BYBLOCK), 47: "1.0", 49: "1.0", 140: "1.0", 294: "1", 141: "0.0", 177: "0", 295: "0", 296: "0", 271: "0", 272: "9", 273: "9",
};
/** Kept as well, for the values a style field cannot tell apart (by layer / by block). */
const COLOR_LINE = 91;
const COLOR_TEXT = 93;
const WEIGHT = 92;

/** A raw colour: the high byte is the kind (C0 by layer, C1 by block, C2 RGB, C3 index). "" = follows the leader. */
export function colorFromRaw(raw: number): string {
  const kind = (raw >>> 24) & 0xff;
  if (kind === 0xc2) return `#${(raw & 0xffffff).toString(16).padStart(6, "0")}`;
  const aci = raw & 0xffff;
  return kind === 0xc3 && aci >= 1 && aci <= 255 ? aciToHex(aci) : "";
}
export function colorToRaw(hex: string): number | null {
  const c = hexToRgb(hex);
  return c && (0xc2 << 24) | (c[0] << 16) | (c[1] << 8) | c[2];
}

export const leaderExtras = (rec: TableRecord | undefined): LeaderStyleExtras | undefined => (rec?.mleader && typeof rec.mleader === "object" ? (rec.mleader as LeaderStyleExtras) : undefined);

/** The name a record's MLEADERSTYLE goes by. */
export const leaderStyleName = (rec: TableRecord): string => leaderExtras(rec)?.name || rec.name;

/** The MLEADERSTYLE objects of a file by handle, as style records named as in the file (lengths in mm, `k` mm per file unit). */
export function leaderStylesFromDxf(objects: readonly Rec[], k: number, blockName: (handle: string) => string | undefined, textStyleName: (handle: string) => string | undefined): Map<string, TableRecord> {
  const handleOf = (r: Rec) => (r.pairs.find((p) => p.code === 5)?.value ?? "").trim().toUpperCase();
  // A style is named by its dictionary entry; its own group 3 is a description.
  const names = new Map<string, string>();
  const entries = (r: Rec) => r.pairs.flatMap((p, i) => (p.code === 3 && (r.pairs[i + 1]?.code === 350 || r.pairs[i + 1]?.code === 360) ? [[p.value, r.pairs[i + 1].value.trim().toUpperCase()] as const] : []));
  const dicts = objects.filter((r) => r.type === "DICTIONARY");
  const styles = dicts.flatMap(entries).find(([name]) => name.trim().toUpperCase() === "ACAD_MLEADERSTYLE")?.[1];
  for (const d of dicts) if (styles && handleOf(d) === styles) for (const [name, h] of entries(d)) names.set(h, unescapeDxfText(name));

  const out = new Map<string, TableRecord>();
  for (const r of objects) {
    if (r.type !== "MLEADERSTYLE") continue;
    const start = r.pairs.findIndex((p) => p.code === 100 && p.value.trim() === "AcDbMLeaderStyle");
    const handle = handleOf(r);
    if (start < 0 || !handle) continue;
    const end = r.pairs.findIndex((p, i) => i > start && p.code >= 1000);
    const body = r.pairs.slice(start + 1, end < 0 ? undefined : end);
    const get = (code: number): string | undefined => body.find((p) => p.code === code)?.value.trim();
    const num = (code: number): number | undefined => {
      const v = get(code);
      return v !== undefined && NUMBER.test(v) && Number.isFinite(Number(v)) ? Number(v) : undefined;
    };
    const name = names.get(handle) || unescapeDxfText(get(3) ?? "");
    if (!name) continue;
    const size = (code: number, zero = false): number | undefined => {
      const v = num(code);
      return v !== undefined && (v > 0 || (zero && v === 0)) ? v * k : undefined;
    };
    const scale = num(142);
    const arrow = arrowKindOf(blockName((get(341) ?? "").toUpperCase()));
    const weight = num(WEIGHT);
    const raw = {
      textHeight: size(45),
      arrowSize: size(44),
      gap: size(42, true),
      scale: scale !== undefined && scale > 0 ? scale : undefined,
      leaderArrow: arrow === "closed" ? undefined : arrow,
      textStyle: textStyleName((get(342) ?? "").toUpperCase()),
      lineColor: colorFromRaw(num(COLOR_LINE) ?? BYBLOCK) || undefined,
      textColor: colorFromRaw(num(COLOR_TEXT) ?? BYBLOCK) || undefined,
      lineWeight: weight !== undefined && weight >= 0 ? weight / 100 : undefined,
      textFrame: num(292) === 1 ? true : undefined,
    };
    const props = [...Object.keys(PLAIN).map(Number), COLOR_LINE, COLOR_TEXT, WEIGHT].flatMap((code): [number, string][] => {
      const v = num(code);
      return v === undefined || v === Number(PLAIN[code] ?? NaN) ? [] : [[code, get(code)!]];
    });
    const lengths = { landing: size(43, true), alignSpace: size(46, true), breakGap: size(143, true) };
    const defined = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    out.set(handle, { name, ...defined(raw), mleader: { ...defined(lengths), ...(props.length ? { props } : {}) } } as TableRecord);
  }
  return out;
}

/** Two style records draw a leader the same. */
export function sameLeaderStyle(a: TableRecord, b: TableRecord): boolean {
  const x = dimStyleOf(a);
  const y = dimStyleOf(b);
  const near = (u: number, v: number) => Math.abs(u - v) <= 1e-5 * Math.max(Math.abs(u), Math.abs(v), 1e-9);
  return (
    (["textHeight", "arrowSize", "gap", "scale", "lineWeight"] as const).every((key) => near(x[key], y[key])) &&
    (["textStyle", "lineColor", "textColor", "textFrame"] as const).every((key) => x[key] === y[key]) &&
    (x.leaderArrow || x.arrow) === (y.leaderArrow || y.arrow)
  );
}

/**
 * Adds the file's leader style `rec` to `styles` and returns the name of the record that stands for it: the one already
 * made from it, a dimension style that draws the same, or a new one ("NAME (leader)" beside a different DIMSTYLE "NAME").
 */
export function adoptLeaderStyle(styles: TableRecord[], rec: TableRecord): string {
  const made = styles.find((r) => leaderExtras(r) && leaderStyleName(r) === rec.name);
  if (made) return made.name;
  const i = styles.findIndex((r) => r.name === rec.name);
  if (i >= 0 && sameLeaderStyle(styles[i], rec)) {
    styles[i] = { ...styles[i], mleader: rec.mleader };
    return rec.name;
  }
  let name = rec.name;
  for (let n = 1; styles.some((r) => r.name === name); n++) name = `${rec.name} (leader${n > 1 ? ` ${n}` : ""})`;
  styles.push({ ...rec, name, mleader: { ...leaderExtras(rec), ...(name !== rec.name ? { name: rec.name } : {}), only: true } });
  return name;
}

/** The ACAD_MLEADERSTYLE dictionary and one MLEADERSTYLE per entry of `styles`, as OBJECTS text (`scale` = file units per mm). */
export function mleaderStyleObjects(
  dict: string,
  rootDict: string,
  styles: readonly { handle: string; record: TableRecord }[],
  scale: number,
  blockHandle: (name: string) => string | undefined,
  textStyleHandle: (name: string) => string | undefined,
): string {
  const used = new Set<string>();
  let entries = "";
  let objects = "";
  // Styles read from a file keep their names; others make way.
  for (const { handle, record } of [...styles].sort((a, b) => Number(!leaderExtras(a.record)) - Number(!leaderExtras(b.record)))) {
    const wanted = leaderStyleName(record);
    let name = wanted;
    for (let i = 2; used.has(name.toUpperCase()); i++) name = `${wanted} (${i})`;
    used.add(name.toUpperCase());
    entries += `3\n${name}\n350\n${handle}\n`;

    const st = dimStyleOf(record);
    const x = leaderExtras(record) ?? {};
    const props = new Map((Array.isArray(x.props) ? x.props : []).filter((p) => Array.isArray(p) && NUMBER.test(String(p[1]))).map(([c, v]) => [c, String(v)] as const));
    const plain = (code: number) => `${code}\n${props.get(code) ?? PLAIN[code]}\n`;
    const color = (code: number, hex: string) => {
      const kept = props.get(code);
      return `${code}\n${colorToRaw(hex) ?? (kept !== undefined && colorFromRaw(Number(kept)) === "" ? kept : BYBLOCK)}\n`;
    };
    const length = (code: number, v: number | undefined, fallback: number) => pair(code, (typeof v === "number" && v >= 0 && Number.isFinite(v) ? v : fallback) * scale);
    const keptWeight = Number(props.get(WEIGHT));
    const weight = st.lineWeight >= 0 ? Math.round(st.lineWeight * 100) : keptWeight < 0 ? keptWeight : -2;
    const arrow = blockHandle(arrowBlockName(st.leaderArrow || st.arrow));
    const font = textStyleHandle(st.textStyle);
    objects +=
      `0\nMLEADERSTYLE\n5\n${handle}\n102\n{ACAD_REACTORS\n330\n${dict}\n102\n}\n330\n${dict}\n100\nAcDbMLeaderStyle\n` +
      plain(179) + `170\n2\n` + plain(171) + plain(172) + plain(90) + plain(40) + plain(41) + plain(173) +
      color(COLOR_LINE, st.lineColor) + `92\n${weight}\n` +
      plain(290) + length(42, st.gap, 0) + plain(291) + length(43, x.landing, 2 * st.arrowSize) +
      `3\n${name}\n` + (arrow ? `341\n${arrow}\n` : "") + length(44, st.arrowSize, 0) + `300\n\n` + (font ? `342\n${font}\n` : "") +
      plain(174) + plain(175) + plain(176) + plain(178) + color(COLOR_TEXT, st.textColor) + length(45, st.textHeight, 0) +
      `292\n${st.textFrame ? 1 : 0}\n` + plain(297) + length(46, x.alignSpace, st.arrowSize) +
      plain(94) + plain(47) + plain(49) + plain(140) + plain(294) + plain(141) + plain(177) + pair(142, st.scale) +
      plain(295) + plain(296) + length(143, x.breakGap, 1.5 * st.arrowSize) + plain(271) + plain(272) + plain(273);
  }
  return `0\nDICTIONARY\n5\n${dict}\n330\n${rootDict}\n100\nAcDbDictionary\n281\n1\n` + entries + objects;
}
