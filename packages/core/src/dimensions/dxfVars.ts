import type { TableRecord } from "../tables";
import { aciToHex, hexToRgb, nearestAci } from "../aci";
import { arrowShape } from "./arrows";
import { ringHatch } from "./ringHatch";
import type { BlockDefinition } from "../blocks/types";
import { BYBLOCK, type Entity } from "../entities";
import { DEFAULT_DIM_STYLE, dimStyleOf, type AngleFormat, type ArrowKind, type DimStyle, type TolMode, type UnitFormat } from "./style";

/**
 * D-10: a {@link DimStyle} as the DXF DIMSTYLE variables AutoCAD reads, and
 * back. The numeric/boolean/enum variables map one to one; what DXF cannot say
 * (child styles, arrow kinds without a standard block, exact true
 * colours, text fill: DIMTFILLCLR's group 70 would collide with the record
 * flags) travels in the SKETCHOR document record (`SketchorDocData.dimStyles`), so a
 * Sketchor file loses nothing and a foreign file still gets every standard
 * variable.
 *
 * `fileUnitsPerMm` is the writer's `scale`: lengths are written in file units,
 * DIMLFAC / DIMALTF absorb the unit change so the printed number stays the same.
 */

export type DxfValue = number | string;
export type DxfPair = [code: number, value: DxfValue];

/** AutoCAD's standard arrow block names (DIMBLK). "" is the default closed filled arrow. */
const ARROW_NAMES: Partial<Record<ArrowKind, string>> = {
  closedBlank: "_CLOSEDBLANK",
  open: "_OPEN",
  open30: "_OPEN30",
  right: "_OPEN90",
  dot: "_DOT",
  dotSmall: "_DOTSMALL",
  dotBlank: "_DOTBLANK",
  tick: "_ARCHTICK",
  oblique: "_OBLIQUE",
  integral: "_INTEGRAL",
  datumFilled: "_DATUMFILLED",
  datumBlank: "_DATUMBLANK",
  boxFilled: "_BOXFILLED",
  boxBlank: "_BOXBLANK",
  origin: "_ORIGIN",
  origin2: "_ORIGIN2",
  none: "_NONE",
};
const ARROW_BY_NAME = new Map<string, ArrowKind>([...Object.entries(ARROW_NAMES).map(([k, v]) => [v!, k as ArrowKind] as const), ["_CLOSED", "closed"], ["_CLOSEDFILLED", "closed"], ["", "closed"]]);
const CLOSED = "_CLOSEDFILLED";

/** The arrow block a leader in this style points with ("" = the default closed filled arrow). */
export const leaderArrowBlock = (st: DimStyle): string => (st.leaderArrow ? ARROW_NAMES[st.leaderArrow] : st.arrowBlock || ARROW_NAMES[st.arrow]) ?? "";
/** The kind a standard arrow block stands for; undefined for any other block. */
export const arrowKindOf = (block: string | undefined): ArrowKind | undefined => (block === undefined ? undefined : ARROW_BY_NAME.get(block.trim().toUpperCase()));

/**
 * What a style names by handle since R2000: the arrow blocks of DIMBLK, DIMBLK1, DIMBLK2 (R12 named them in groups 5-7,
 * which stand for them in the pair lists here), DIMLDRBLK and the text style DIMTXSTY (codes of our own, never written).
 */
export const LEADER_ARROW = -341;
export const TEXT_STYLE = -340;
export const HANDLE_CODES: Readonly<Record<number, number>> = { 5: 342, 6: 343, 7: 344, [LEADER_ARROW]: 341, [TEXT_STYLE]: 340 };
const NAME_CODES = new Map(Object.entries(HANDLE_CODES).map(([name, handle]) => [handle, Number(name)] as const));

/** The value a named variable has when a pair list leaves it out. */
export const nameDefault = (code: number): string => (code === TEXT_STYLE ? "Standard" : CLOSED);

/** Name pairs as the handles AC1032 writes; a name the file has no record of is left out. */
export function namesToHandles(pairs: readonly DxfPair[], handle: (code: number, name: string) => string | undefined): DxfPair[] {
  return pairs.flatMap(([code, value]): DxfPair[] => {
    if (HANDLE_CODES[code] === undefined) return [[code, value]];
    const h = handle(code, String(value));
    return h ? [[HANDLE_CODES[code], h]] : [];
  });
}

/** Handle pairs as names again; `name` looks a handle up. */
export function handlesToNames(pairs: readonly { code: number; value: string }[], name: (code: number, handle: string) => string | undefined): { code: number; value: string }[] {
  return pairs.flatMap((p) => {
    const code = NAME_CODES.get(p.code);
    if (code === undefined) return [p];
    const n = name(p.code, p.value.trim().toUpperCase());
    return n === undefined ? [] : [{ code, value: n }];
  });
}

/** Every arrow block a style names, standard and custom. */
export const arrowBlockNames = (st: DimStyle): string[] => dimStyleToDxf(st).flatMap(([code, v]) => (HANDLE_CODES[code] !== undefined && code !== TEXT_STYLE ? [String(v)] : []));

/** A standard arrow as the block AutoCAD draws it from: one unit long, tip at the origin, body towards -X, in the dimension's colour. */
export function standardArrowBlock(name: string): BlockDefinition | null {
  const kind = arrowKindOf(name);
  if (!name.startsWith("_") || kind === undefined) return null;
  const shape = arrowShape(kind, { x: 0, y: 0 }, { x: -1, y: 0 }, 1, DEFAULT_DIM_STYLE.arrowAngle);
  const look = { color: BYBLOCK, layer: "0" };
  const entities: Entity[] = [
    ...shape.lines.map((points, i): Entity => ({ id: `l${i}`, type: "polyline", points, closed: false, ...look })),
    ...shape.fills.map((ring, i): Entity => ({ ...ringHatch(`f${i}`, ring, "#000000"), ...look })),
  ];
  return { name, basePoint: { x: 0, y: 0 }, entities, attributeDefs: [], explodable: true, scaleUniformly: false };
}

/**
 * Blocks among `names` that serve as arrow heads and nothing else. An arrow block is measured in units of DIMASZ, not in
 * the drawing's, so in a file of another unit it must keep its numbers - which a block also placed as an insert cannot.
 */
export function arrowOnlyBlocks(names: Iterable<string>, blocks: readonly BlockDefinition[], entities: Iterable<Entity>): Set<string> {
  const out = new Set([...names].filter((n) => blocks.some((b) => b.name === n && !b.entities.some((e) => e.type === "insert"))));
  for (const e of entities) if (e.type === "insert") out.delete(e.block);
  for (const b of blocks) for (const e of b.entities) if (e.type === "insert") out.delete(e.block);
  return out;
}

const ZIN: Record<DimStyle["zeroSuppress"], number> = { none: 0, leading: 4, trailing: 8, both: 12 };
const LUNIT: Record<UnitFormat, number> = { scientific: 1, decimal: 2, engineering: 3, architectural: 4, fractional: 5 };
const AUNIT: Record<AngleFormat, number> = { degrees: 0, dms: 1, gradians: 2, radians: 3 };
const JUST: DimStyle["textJustify"][] = ["center", "ext1", "ext2", "over1", "over2"];

/**
 * DIMCLRD / DIMCLRE / DIMCLRT are ACI only: "" (follow the dimension) is
 * BYBLOCK (0, AutoCAD's default), a hex colour its nearest index. Reading,
 * 0 and 256 both mean "follow the dimension" again.
 */
const colorToAci = (c: string): number => (hexToRgb(c) ? nearestAci(c) : 0);
const aciToColor = (n: number): string => (n <= 0 || n >= 256 ? "" : aciToHex(Math.round(n)));
/** DIMLWD / DIMLWE in hundredths of a mm; negatives (-1 BYLAYER, -2 BYBLOCK, -3 default) are all "by layer" (-1) here. */
const weightToDxf = (mm: number): number => (mm >= 0 ? Math.round(mm * 100) : -1);
const weightFromDxf = (v: number): number => (v >= 0 ? v / 100 : -1);

const invert = <K extends string>(m: Record<K, number>): Map<number, K> => new Map((Object.entries(m) as [K, number][]).map(([k, v]) => [v, k]));
const ZIN_BY = invert(ZIN);
const LUNIT_BY = invert(LUNIT);
const AUNIT_BY = invert(AUNIT);

/** The style as DIMSTYLE group pairs; arrow blocks and the text style by name (see {@link HANDLE_CODES}), left out when they are the default. */
export function dimStyleToDxf(style: DimStyle, fileUnitsPerMm = 1): DxfPair[] {
  const s = fileUnitsPerMm;
  const out: DxfPair[] = [];
  const split = (a: string, b: string): string => (a || b ? `${a}<>${b}` : "");
  const post = split(style.prefix, style.suffix);
  if (post) out.push([3, post]);
  const apost = split(style.altPrefix, style.altSuffix);
  if (apost) out.push([4, apost]);
  const both = style.arrowBlock || ARROW_NAMES[style.arrow] || CLOSED;
  const named = (kind: ArrowKind | ""): string => (kind ? ARROW_NAMES[kind] ?? CLOSED : both);
  // DIMSAH: the two ends have heads of their own.
  const separate = style.arrow1 !== "" || style.arrow2 !== "";
  if (both !== CLOSED) out.push([5, both]);
  if (separate) out.push([6, named(style.arrow1)], [7, named(style.arrow2)]);
  if (named(style.leaderArrow) !== CLOSED) out.push([LEADER_ARROW, named(style.leaderArrow)]);
  if (style.textStyle && style.textStyle !== "Standard") out.push([TEXT_STYLE, style.textStyle]);
  // DIMTSZ puts a tick at both ends whatever the blocks are.
  const tickSize = !separate && !style.arrowBlock && (style.arrow === "tick" || style.arrow === "oblique") ? style.arrowSize * s : 0;
  out.push(
    [40, style.scale],
    [41, style.arrowSize * s],
    [42, style.extOffset * s],
    [43, style.baselineSpacing * s],
    [44, style.extExtend * s],
    [45, style.round],
    [46, style.lineExtend * s],
    [47, style.tolPlus],
    [48, style.tolMinus],
    [49, style.extFixedLength * s],
    [50, (style.jogAngle * Math.PI) / 180],
    [140, style.textHeight * s],
    [141, (style.centerMark === "none" ? 0 : style.centerMark === "line" ? -1 : 1) * style.centerSize * s],
    [142, tickSize],
    [143, style.altFactor / s],
    [144, style.lengthFactor / s],
    [146, style.tolScale],
    [147, (style.textFrame ? -1 : 1) * style.gap * s],
    [148, style.altRound],
    [71, style.tolMode === "symmetric" || style.tolMode === "deviation" ? 1 : 0],
    [72, style.tolMode === "limits" ? 1 : 0],
    [73, style.textHorizontal ? 1 : 0],
    [74, style.textHorizontal ? 1 : 0],
    [75, style.suppressExt1 ? 1 : 0],
    [76, style.suppressExt2 ? 1 : 0],
    [77, style.textBelow ? 4 : style.textAbove ? 1 : 0],
    [78, ZIN[style.zeroSuppress]],
    [170, style.alt ? 1 : 0],
    [171, style.altDecimals],
    [173, separate ? 1 : 0],
    [174, style.textInside ? 1 : 0],
    [175, style.suppressOutsideLine ? 1 : 0],
    [176, colorToAci(style.lineColor)],
    [177, colorToAci(style.extColor)],
    [178, colorToAci(style.textColor)],
    [179, style.angleDecimals],
    [271, style.decimals],
    [272, style.tolDecimals],
    [275, AUNIT[style.angleFormat]],
    [277, LUNIT[style.unitFormat]],
    [278, (style.decimalSep || ".").charCodeAt(0)],
    [279, style.textMove],
    [280, Math.max(0, JUST.indexOf(style.textJustify))],
    [281, style.suppressLine1 ? 1 : 0],
    [282, style.suppressLine2 ? 1 : 0],
    [283, style.tolJustify],
    [289, style.fit],
    [290, style.extFixedLength > 0 ? 1 : 0],
    [371, weightToDxf(style.lineWeight)],
    [372, weightToDxf(style.extWeight)],
  );
  return out;
}

/**
 * DIMSTYLE group pairs as a style record. `mmPerFileUnit` converts lengths
 * back, and the factors that multiply a measured length (DIMLFAC, DIMALTF) the
 * other way, so an inch drawing's dimensions still print inches; absent variables keep the default. `tolMode` follows AutoCAD's pair
 * DIMTOL/DIMLIM (a symmetric tolerance is DIMTP = DIMTM).
 */
export function dimStyleFromDxf(name: string, pairs: readonly { code: number; value: string }[], mmPerFileUnit = 1): TableRecord {
  const k = mmPerFileUnit;
  const raw = new Map<number, string>();
  for (const p of pairs) if (!raw.has(p.code)) raw.set(p.code, p.value);
  const num = (code: number): number | undefined => {
    const v = raw.get(code);
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const rec: Record<string, unknown> = { name };
  const set = (key: string, v: unknown) => {
    if (v !== undefined) rec[key] = v;
  };
  const len = (code: number, key: string) => {
    const v = num(code);
    if (v !== undefined) set(key, v * k);
  };
  const split = (v: string | undefined, a: string, b: string) => {
    if (v === undefined) return;
    const i = v.indexOf("<>");
    if (i < 0) rec[a] = v;
    else {
      rec[a] = v.slice(0, i);
      rec[b] = v.slice(i + 2);
    }
  };
  split(raw.get(3), "prefix", "suffix");
  split(raw.get(4), "altPrefix", "altSuffix");
  const custom = (code: number): string => (raw.has(code) && arrowKindOf(raw.get(code)) === undefined ? raw.get(code)!.trim() : "");
  const separate = num(173);
  set("arrow", arrowKindOf(raw.get(5)));
  // One block of the drawing's own can stand for the style; a second one at the other end has no field and keeps the style's.
  const block = separate === 1 ? custom(6) || custom(7) : custom(5);
  if (block) rec.arrowBlock = block;
  if (separate !== 0) {
    for (const [code, key] of [[6, "arrow1"], [7, "arrow2"]] as const) {
      const kind = arrowKindOf(raw.get(code)) ?? (separate === 1 && !raw.has(code) ? "closed" : undefined);
      set(key, kind);
    }
  }
  const font = raw.get(TEXT_STYLE)?.trim();
  if (font) rec.textStyle = font;
  // DIMTSZ > 0 means tick marks regardless of the block names.
  const tsz = num(142);
  if (tsz !== undefined && tsz > 0) {
    rec.arrow = rec.arrow === "oblique" ? "oblique" : "tick";
    rec.arrow1 = undefined;
    rec.arrow2 = undefined;
    set("arrowSize", tsz * k);
  }
  set("scale", num(40));
  if (!(tsz !== undefined && tsz > 0)) len(41, "arrowSize");
  len(42, "extOffset");
  len(43, "baselineSpacing");
  len(44, "extExtend");
  set("round", num(45));
  len(46, "lineExtend");
  len(49, "extFixedLength");
  if (num(290) === 0) rec.extFixedLength = 0;
  const jog = num(50);
  if (jog !== undefined) set("jogAngle", (jog * 180) / Math.PI);
  len(140, "textHeight");
  const cen = num(141);
  if (cen !== undefined) {
    set("centerMark", cen === 0 ? "none" : cen < 0 ? "line" : "mark");
    if (cen !== 0) set("centerSize", Math.abs(cen) * k);
  }
  const altf = num(143);
  if (altf !== undefined && altf !== 0) set("altFactor", altf / k);
  const lfac = num(144);
  if (lfac !== undefined && lfac !== 0) set("lengthFactor", lfac / k);
  else if (k !== 1) set("lengthFactor", 1 / k); // DIMLFAC 1 (or absent) prints file units, and our lengths are mm
  set("tolScale", num(146));
  const gap = num(147);
  if (gap !== undefined) {
    set("gap", Math.abs(gap) * k);
    set("textFrame", gap < 0);
  }
  set("altRound", num(148));
  const tp = num(47);
  const tm = num(48);
  const tol = num(71);
  const lim = num(72);
  if (tol !== undefined || lim !== undefined) {
    let mode: TolMode = "none";
    if (lim === 1) mode = "limits";
    else if (tol === 1) mode = tp !== undefined && tm !== undefined && tp === tm ? "symmetric" : "deviation";
    set("tolMode", mode);
  }
  set("tolPlus", tp);
  set("tolMinus", tm);
  const tih = num(73);
  const toh = num(74);
  if (tih !== undefined || toh !== undefined) set("textHorizontal", tih === 1 || toh === 1);
  const flag = (code: number, key: string) => {
    const v = num(code);
    if (v !== undefined) set(key, v !== 0);
  };
  flag(75, "suppressExt1");
  flag(76, "suppressExt2");
  const tad = num(77);
  if (tad !== undefined) {
    set("textAbove", tad === 1 || tad === 2 || tad === 3);
    set("textBelow", tad === 4);
  }
  const zin = num(78);
  if (zin !== undefined) set("zeroSuppress", ZIN_BY.get(zin & 12) ?? "none");
  flag(170, "alt");
  set("altDecimals", num(171));
  flag(174, "textInside");
  flag(175, "suppressOutsideLine");
  set("angleDecimals", num(179));
  set("decimals", num(271));
  set("tolDecimals", num(272));
  const au = num(275);
  if (au !== undefined) set("angleFormat", AUNIT_BY.get(au));
  const lu = num(277);
  if (lu !== undefined) set("unitFormat", LUNIT_BY.get(lu));
  const sep = num(278);
  if (sep !== undefined && sep > 0) set("decimalSep", String.fromCharCode(sep));
  set("textMove", num(279));
  const just = num(280);
  if (just !== undefined) set("textJustify", JUST[just]);
  flag(281, "suppressLine1");
  flag(282, "suppressLine2");
  set("tolJustify", num(283));
  set("fit", num(289));
  const color = (code: number, key: string) => {
    const v = num(code);
    if (v !== undefined) set(key, aciToColor(v));
  };
  color(176, "lineColor");
  color(177, "extColor");
  color(178, "textColor");
  const weight = (code: number, key: string) => {
    const v = num(code);
    if (v !== undefined) set(key, weightFromDxf(v));
  };
  weight(371, "lineWeight");
  weight(372, "extWeight");
  // Keep only what the style model accepts (unknown enum values etc. fall back to defaults in dimStyleOf).
  const cleaned: Record<string, unknown> = { name };
  for (const [key, v] of Object.entries(rec)) if (v !== undefined && key !== "name") cleaned[key] = v;
  return cleaned as TableRecord;
}

/** A style fully resolved from a table record, for comparing round trips. */
export const resolvedStyle = (rec: TableRecord): DimStyle => dimStyleOf(rec);
