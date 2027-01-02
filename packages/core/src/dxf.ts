import { BYBLOCK_TRANSPARENCY, transparencyFromGroup } from "./transparency";
import { shownText } from "./dimensions/context";
import { attributeFromDxf } from "./blocks/evaluate";
import { parseDxfHatch } from "./hatch/hatchDxf";
import { hatchArt } from "./hatch/render";
import type { DimensionEntity, Entity, InsertEntity, SplineEntity, ViewportEntity } from "./entities";
import { newLayout, normalizeLayout, paperKeyFor, spaceOf, type LayoutRecord } from "./layouts/types";
import type { AttributeDef, BlockDefinition } from "./blocks/types";
import { blockWouldCycle, insertMatrix } from "./blocks/evaluate";
import { invertAffine } from "./blocks/refedit";
import { mergeCustomProperties, readCustomProperties } from "./dxfCustomProps";
import { BUILTIN_LINETYPES, type LinetypeRecord } from "./linetypes";
import type { LayerRecord } from "./tables";
import { BYBLOCK, UNSET_HATCH_COLOR, layerOf, imageCorners, newEntityId, polylineSegments, scaledColumns, textCorners, transformed } from "./entities";
import type { Point } from "./geometry";
import { kindBounds, kindTessellate, kindTransform } from "./kinds/registry";
import { arcExtentPoints, arcPointAt, arcSweep, bulgeToArc, dist, rotatePoint } from "./geometry";
import { aciToHex } from "./aci";
import { transformEllipse } from "./ellipse";
import { clampedUniformKnots as clampedKnots, interpolateNurbs, isValidNurbs, type NurbsData } from "./nurbs";
import { unescapeDxfText } from "./dxfText";
import { columnsFromDxf, splitEmbedded } from "./mtext/dxfColumns";
import { binaryDxfToText } from "./dxfBinary";
import { STANDARD_TEXT_STYLE, hAlignFromCode, vAlignFromCode, type TextStyle } from "./textStyle";
import { overridesFromDstyle, readDstyleXdata, type RawPair } from "./dimensions/dxfOverrides";
import { readSortents, sortByDrawOrderTable } from "./dxfDrawOrder";
import { SKETCHOR_DICT_KEY, decodeDocData, parseEntityXdata, type BlockExtras, type SketchorDocData } from "./sketchorData";
import { restoreImages } from "./dxfImages";
import { canBeAnnotative } from "./annotative/annotative";
import { newGroupId, type Group } from "./groups";
import type { Constraint } from "./constraints";
import { sanitizeRecords, type TableRecord } from "./tables";
import { dimensionFromRecord } from "./dimensions/dxfDim";
import { adoptLeaderStyle, leaderExtras, leaderStyleName, leaderStylesFromDxf } from "./dimensions/dxfLeaderStyle";
import { arrowKindOf } from "./dimensions/dxfVars";
import { leaderFromRecord, mleaderBlockFromRecord, mleaderFromRecord } from "./dimensions/dxfLeader";
import { toleranceFromRecord } from "./dimensions/gdt";
import { LEADER_ARROW, arrowOnlyBlocks, dimStyleFromDxf, handlesToNames } from "./dimensions/dxfVars";
import { tableBlock, tableBody, tableOf, type TableSpec } from "./blocks/table";
import { scaleTable, tableFromDxf } from "./blocks/dxfTable";
import { layoutDimension } from "./dimensions/layout";
import { DEFAULT_DIM_STYLE, dimStyleOf, type DimStyle } from "./dimensions/style";
import { appsWithXdata, externalReferences, hasHeights, listNames, transparentLayers } from "./dxfLosses";
import { collectForeignObjects, type ForeignRecord } from "./foreign";
import { planDynamicImport, type DynamicImportPlan } from "./blocks/dynamicImport";
import { span } from "./profile";

/** Minimal XML text-content escape for the thumbnail SVG. */
function escapeXml(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/**
 * Minimal ASCII DXF support: enough to import and preview typical 2D
 * drawings. Handles LINE, CIRCLE, ARC, POINT, ELLIPSE, LWPOLYLINE, legacy
 * POLYLINE/VERTEX, SPLINE, and TEXT/MTEXT. Ellipses, splines, and text are
 * tessellated into line segments so they fit the current entity model —
 * they display and export correctly, just decomposed. Entities with no
 * pure-geometry equivalent (HATCH, DIMENSION, INSERT, LEADER, ...) are
 * intentionally not imported; they're still tallied and surfaced via
 * {@link DxfImportReport}'s `skipped` list rather than silently dropped.
 *
 * The same parser feeds two consumers: the in-app DXF browser (thumbnails
 * + open) and the planned native Explorer thumbnail handler.
 */

interface Pair {
  code: number;
  value: string;
}

interface RawEntity {
  type: string;
  pairs: Pair[];
}

function tokenize(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) continue;
    pairs.push({ code, value: lines[i + 1] });
  }
  return pairs;
}

/** Collects raw records from one named section (ENTITIES, BLOCKS, ...), in document order. */
function collectSectionRecords(pairs: Pair[], section: string): RawEntity[] {
  const raws: RawEntity[] = [];
  let inSection = false;
  let current: RawEntity | null = null;

  for (let i = 0; i < pairs.length; i++) {
    const { code, value } = pairs[i];
    const v = value.trim();

    if (code === 0 && v === "SECTION") {
      const name = pairs[i + 1]?.value.trim();
      inSection = name === section;
      continue;
    }
    if (code === 0 && v === "ENDSEC") {
      if (current) raws.push(current);
      current = null;
      inSection = false;
      continue;
    }
    if (!inSection) continue;

    if (code === 0) {
      if (current) raws.push(current);
      current = { type: v.toUpperCase(), pairs: [] };
    } else if (current) {
      current.pairs.push({ code, value });
    }
  }
  if (current) raws.push(current);
  return raws;
}

/** Collects raw entities from the ENTITIES section. */
function collectRawEntities(pairs: Pair[]): RawEntity[] {
  return collectSectionRecords(pairs, "ENTITIES");
}

/** A reusable block definition from the BLOCKS section — its body plus the base point that lands on an INSERT's insertion point. */
interface BlockDef {
  base: Point;
  body: RawEntity[];
}

/**
 * Parses the BLOCKS section into named, reusable definitions. A block's
 * geometry is written in its own coordinate space; `base` (the BLOCK
 * record's code 10/20) is the origin that gets placed at each INSERT's
 * insertion point.
 */
function collectBlocks(pairs: Pair[]): Map<string, BlockDef> {
  const blocks = new Map<string, BlockDef>();
  let name: string | null = null;
  let def: BlockDef | null = null;

  for (const raw of collectSectionRecords(pairs, "BLOCKS")) {
    if (raw.type === "BLOCK") {
      name = str(raw, 2, "");
      def = { base: { x: num(raw, 10), y: num(raw, 20) }, body: [] };
      if (name) blocks.set(name, def);
    } else if (raw.type === "ENDBLK") {
      name = null;
      def = null;
    } else if (def) {
      def.body.push(raw);
    }
  }
  return blocks;
}

/** The pairs following a HEADER variable's `9 $NAME` marker, up to the next variable. Empty if absent. */
function headerVar(pairs: Pair[], name: string): Pair[] {
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].code === 9 && pairs[i].value.trim() === name) {
      const out: Pair[] = [];
      for (let j = i + 1; j < pairs.length && pairs[j].code !== 9 && pairs[j].code !== 0; j++) out.push(pairs[j]);
      return out;
    }
  }
  return [];
}

/** A HEADER variable's value for one group code (e.g. 70 for `$INSUNITS`), or null if absent/unreadable. */
function headerNum(pairs: Pair[], name: string, code: number): number | null {
  const p = headerVar(pairs, name).find((x) => x.code === code);
  if (!p) return null;
  const v = parseFloat(p.value);
  return Number.isFinite(v) ? v : null;
}

/**
 * Where a DXF's unit came from, most to least trustworthy:
 * - `insunits`: the file's `$INSUNITS` names a unit.
 * - `measurement`: no `$INSUNITS` (it only exists from R2000/AC1015 on —
 *   e.g. Onshape's R14 exports never carry it) or it's 0 "unitless", so
 *   `$MEASUREMENT` decides (0 imperial → in, 1 metric → mm), as AutoCAD does.
 * - `inferred`: neither variable, but the header still carries its
 *   template's imperial or metric drawing defaults (text size, arrow size,
 *   sheet limits, alternate-unit factor) — a guess, flagged to the user.
 * - `none`: no hint at all; coordinates are read in the caller's
 *   `assumeUnits` (the numbers as written), also flagged to the user.
 * - `conflict`: the file says millimetres, but its `$DIMALTF` of 1000
 *   (primary → alternate dimension factor) only makes sense for a drawing
 *   in metres — read as metres, flagged to the user. Seen in real
 *   production files: parts that measured 0.3 mm read as mm, 12" as metres.
 */
export type DxfUnitSource = "insunits" | "measurement" | "inferred" | "none" | "conflict";

/**
 * Millimetres per unit for every `$INSUNITS` code the DXF spec defines
 * (1 in, 2 ft, 3 mi, 4 mm, 5 cm, 6 m, 7 km, 8 µin, 9 mil, 10 yd, 11 Å,
 * 12 nm, 13 µm, 14 dm, 15 dam, 16 hm, 17 Gm, 18 AU, 19 ly, 20 pc,
 * 21–24 US survey ft/in/yd/mi). 0 (unitless) has no factor.
 */
export const MM_PER_INSUNIT: Readonly<Record<number, number>> = {
  1: 25.4,
  2: 304.8,
  3: 1609344,
  4: 1,
  5: 10,
  6: 1000,
  7: 1e6,
  8: 25.4e-6,
  9: 0.0254,
  10: 914.4,
  11: 1e-7,
  12: 1e-6,
  13: 1e-3,
  14: 100,
  15: 1e4,
  16: 1e5,
  17: 1e12,
  18: 1.495978707e14,
  19: 9.4607304725808e18,
  20: 3.0856775814913673e19,
  21: 1200000 / 3937,
  22: 100000 / 3937,
  23: 3600000 / 3937,
  24: 6336000000 / 3937,
};

const near = (v: number | null, target: number): boolean =>
  v !== null && Math.abs(v - target) <= Math.abs(target) * 0.02;

/**
 * Guesses imperial (1) vs metric (4) from the stock values AutoCAD's
 * acad.dwt / acadiso.dwt templates leave in the header. Only answers when
 * every recognisable hint agrees; 0 if there are none or they conflict.
 */
function inferUnitsFromDefaults(pairs: Pair[]): number {
  let imperial = 0;
  let metric = 0;
  const vote = (v: number | null, imp: number[], met: number[]) => {
    if (imp.some((t) => near(v, t))) imperial++;
    else if (met.some((t) => near(v, t))) metric++;
  };
  vote(headerNum(pairs, "$DIMALTF", 40), [25.4], [0.03937]);
  vote(headerNum(pairs, "$DIMTXT", 40), [0.18], [2.5]);
  vote(headerNum(pairs, "$DIMASZ", 40), [0.18], [2.5]);
  vote(headerNum(pairs, "$DIMEXO", 40), [0.0625], [0.625]);
  vote(headerNum(pairs, "$TEXTSIZE", 40), [0.2], [2.5]);
  const limX = headerNum(pairs, "$LIMMAX", 10);
  const limY = headerNum(pairs, "$LIMMAX", 20);
  if (near(limX, 12) && near(limY, 9)) imperial++;
  else if (near(limX, 420) && near(limY, 297)) metric++;
  if (imperial > 0 && metric === 0) return 1;
  if (metric > 0 && imperial === 0) return 4;
  return 0;
}

/** Resolves the drawing's unit as an `$INSUNITS` code plus where it came from (see {@link DxfUnitSource}). */
function resolveUnits(pairs: Pair[]): { code: number; source: DxfUnitSource } {
  const declared = declaredUnits(pairs);
  if (declared.code === 4 && near(headerNum(pairs, "$DIMALTF", 40), 1000)) return { code: 6, source: "conflict" };
  return declared;
}

function declaredUnits(pairs: Pair[]): { code: number; source: DxfUnitSource } {
  const insUnits = headerNum(pairs, "$INSUNITS", 70);
  if (insUnits && MM_PER_INSUNIT[insUnits]) return { code: insUnits, source: "insunits" };
  const measurement = headerNum(pairs, "$MEASUREMENT", 70);
  if (measurement === 0) return { code: 1, source: "measurement" };
  if (measurement === 1) return { code: 4, source: "measurement" };
  const inferred = inferUnitsFromDefaults(pairs);
  if (inferred) return { code: inferred, source: "inferred" };
  return { code: 0, source: "none" };
}

const ORIGIN: Point = { x: 0, y: 0 };

/** D-08: puts the annotative flags, scale lists and offsets of the SKETCHOR record back on `entities`. */
function restoreAnnotative(entities: readonly Entity[], data: Pick<BlockExtras, "annotative" | "annoOffsets"> | undefined | null): void {
  if (!data?.annotative) return;
  for (const e of entities) {
    const scales = data.annotative[e.id];
    if (!Array.isArray(scales) || !canBeAnnotative(e)) continue;
    e.annotative = true;
    if (scales.length) e.annoScales = [...scales];
    const offs = data.annoOffsets?.[e.id];
    if (offs && typeof offs === "object") {
      const clean = Object.entries(offs).filter(([, v]) => v && Number.isFinite(v.x) && Number.isFinite(v.y));
      if (clean.length) e.annoOffsets = Object.fromEntries(clean.map(([k, v]) => [k, { x: v.x, y: v.y }]));
    }
  }
}

/**
 * Entities are always stored internally in millimeters (see units.ts), but a
 * DXF's coordinates are in whatever real-world unit it declares — so they're
 * rescaled to mm here, once, right after parsing. Without this, an
 * inch-based file's raw numbers would be stored as if they were already
 * millimeters: 25.4x too small, and silently wrong again on export.
 */
function scaleToMm(entities: Entity[], insUnits: number): Entity[] {
  const mmPerUnit = MM_PER_INSUNIT[insUnits];
  if (!mmPerUnit || mmPerUnit === 1) return entities;
  return entities.map((e) => scaleImported(e, mmPerUnit));
}

/** Per-dimension style overrides that are lengths (the DIMSTYLE variables `dimStyleFromDxf` converts with `len`). */
const DIM_OVERRIDE_LENGTHS = ["arrowSize", "extOffset", "baselineSpacing", "extExtend", "lineExtend", "extFixedLength", "textHeight", "centerSize", "gap"];

/**
 * File units → mm on import. A dimension's `scale` multiplies its style's sizes, and the
 * imported styles are already in mm (`collectDimStyles`), so a unit change must not touch
 * it — `transformed` would make every text and arrow 25.4x too big in an inch file. The
 * overrides read off the record are still in file units, so those are converted instead.
 */
function scaleImported(e: Entity, k: number): Entity {
  const s = scaleKept(e, k);
  if (s.type !== "dimension" || e.type !== "dimension") return s;
  const out: DimensionEntity = { ...s };
  if (e.scale === undefined) delete out.scale;
  else out.scale = e.scale;
  if (e.overrides) {
    const o: Record<string, unknown> = { ...e.overrides };
    for (const key of DIM_OVERRIDE_LENGTHS) if (typeof o[key] === "number") o[key] = (o[key] as number) * k;
    out.overrides = o as DimensionEntity["overrides"];
  }
  return out;
}

/** `e` scaled about the origin by `k`; an insert only moves (see {@link scaleKept}) — pair it with {@link scaleBlockDefinition}. */
export function scaleEntityKeepingInserts(e: Entity, k: number): Entity {
  return scaleKept(e, k);
}

/** A block definition with every length scaled by `k` (body, base point, attribute positions and heights). */
export function scaleBlockDefinition(def: BlockDefinition, k: number): BlockDefinition {
  return {
    ...def,
    basePoint: { x: def.basePoint.x * k, y: def.basePoint.y * k },
    entities: def.entities.map((e) => scaleKept(e, k)),
    attributeDefs: def.attributeDefs.map((a) => ({ ...a, at: { x: a.at.x * k, y: a.at.y * k }, height: a.height * k })),
  };
}

/** Scales file units to mm. An insert only moves (and its array spacing grows): its scale is a ratio, and the definitions it names are scaled the same way. */
function scaleKept(e: Entity, k: number): Entity {
  if (e.type !== "insert") return transformed(e, ORIGIN, 0, 0, 0, k);
  return {
    ...e,
    insert: { x: e.insert.x * k, y: e.insert.y * k },
    ...(e.array ? { array: { ...e.array, colSpacing: e.array.colSpacing * k, rowSpacing: e.array.rowSpacing * k } } : {}),
    ...(e.attributePositions ? { attributePositions: Object.fromEntries(Object.entries(e.attributePositions).map(([t, p]) => [t, { x: p.x * k, y: p.y * k }])) } : {}),
  };
}

/** T-45 / L-04: another CAD's drawing custom properties become sheet-set attributes (what its title-block fields read); in our own file they update the stored ones. */
function sheetSetOf(pairs: Pair[], data: SketchorDocData | null): { sheetSet?: Record<string, string> } {
  const props = mergeCustomProperties(data?.sheetSet ?? {}, readCustomProperties(pairs), data?.params ?? []);
  return Object.keys(props).length > 0 ? { sheetSet: props } : {};
}

/** B-10: the ATTRIBs of an INSERT that do not sit where the block's ATTDEF puts them, mapped back into block coordinates. */
function movedAttributes(ins: InsertEntity, block: BlockDef | undefined, world: Record<string, Point>): Record<string, Point> | null {
  if (!block || Object.keys(world).length === 0) return null;
  const inv = invertAffine(insertMatrix(ins, block.base));
  if (!inv) return null;
  const out: Record<string, Point> = {};
  for (const r of block.body) {
    if (r.type !== "ATTDEF") continue;
    const tag = str(r, 2, "");
    const w = world[tag];
    if (!w || !Number.isFinite(w.x) || !Number.isFinite(w.y)) continue;
    const local = { x: inv[0] * w.x + inv[2] * w.y + inv[4], y: inv[1] * w.x + inv[3] * w.y + inv[5] };
    const def = { x: num(r, 10), y: num(r, 20) };
    const tol = 1e-6 * Math.max(1, Math.hypot(def.x, def.y), Math.hypot(local.x, local.y));
    if (Math.hypot(local.x - def.x, local.y - def.y) > tol) out[tag] = local;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function num(raw: RawEntity, code: number, fallback = 0): number {
  const p = raw.pairs.find((x) => x.code === code);
  return p ? parseFloat(p.value) : fallback;
}

/** First string value for a group code (e.g. code 8 = layer name). */
function str(raw: RawEntity, code: number, fallback = ""): string {
  const p = raw.pairs.find((x) => x.code === code);
  if (!p) return fallback;
  const v = p.value.trim();
  // Names (block 2, layer 8) in R12 files carry backslash-U escapes for non-ASCII.
  return code === 2 || code === 8 ? unescapeDxfText(v) : v;
}

/** Every numeric value for a repeated group code, in document order (e.g. SPLINE control points). */
function allNums(raw: RawEntity, code: number): number[] {
  return raw.pairs.filter((p) => p.code === code).map((p) => parseFloat(p.value));
}

/**
 * X-04: an entity's own colour, if it declared one explicitly — true colour
 * (group 420, a packed 0xRRGGBB int, AC1018+) over the indexed one (group
 * 62) when both are present, since 420 is exact and 62 is only ever the
 * writer's nearest-palette guess for readers that don't understand 420 (see
 * `dxfw/entities.ts`). ACI 0 ("ByBlock") and 256 ("ByLayer", sometimes
 * written negative for "layer off") aren't real colours — Sketchor has no
 * per-layer colour to inherit from, so both read as "no explicit colour",
 * same as the group being absent.
 */
function rawColor(raw: RawEntity): string | undefined {
  const trueColor = raw.pairs.find((p) => p.code === 420);
  if (trueColor) {
    const n = parseInt(trueColor.value, 10);
    if (Number.isFinite(n) && n >= 0) return `#${(n & 0xffffff).toString(16).padStart(6, "0")}`;
  }
  const aci = raw.pairs.find((p) => p.code === 62);
  if (aci) {
    const n = parseInt(aci.value, 10);
    if (n >= 1 && n <= 255) return aciToHex(n);
  }
  return undefined;
}

/**
 * Z-04: an entity's own linetype name (group 6), if it declared one
 * explicitly. `BYLAYER`/`BYBLOCK` (and absence) all mean "no explicit
 * linetype" the same way an absent group 62 means "no explicit colour" —
 * Sketchor has no per-layer *or* per-block linetype to resolve a block
 * reference against at parse time, so both collapse to the same thing. A
 * name that isn't one of the nine built-ins (linetypes.ts) is kept verbatim
 * rather than dropped — the renderer falls back to drawing it solid
 * (`builtinLinetype`'s unknown-name case) but the name itself still
 * round-trips, and a future `.lin` import can give it a real pattern.
 */
function rawLinetype(raw: RawEntity): string | undefined {
  const name = str(raw, 6, "");
  return name && !/^by(layer|block)$/i.test(name) ? name : undefined;
}

/**
 * Z-04: an entity's own lineweight in mm (group 370, DXF's own unit is
 * hundredths of a millimetre). The negative sentinels -1/-2/-3 (BYLAYER/
 * BYBLOCK/DEFAULT) all mean "no explicit lineweight", same as the group
 * being absent — Sketchor has no per-layer lineweight to resolve BYLAYER
 * against at parse time either (same limitation as colour and linetype).
 */
function rawLineweight(raw: RawEntity): number | undefined {
  const lw = raw.pairs.find((p) => p.code === 370);
  if (!lw) return undefined;
  const n = parseInt(lw.value, 10);
  return Number.isFinite(n) && n >= 0 ? n / 100 : undefined;
}

/**
 * The entity's own linetype scale (group 48), or undefined for the default 1.
 * Group 48 only means this inside the `AcDbEntity` subclass, so a record with
 * subclass markers is read there and nowhere else; a marker-less (R12-style)
 * record has no other use for 48. Unit-less, so it is never rescaled with
 * the drawing's units.
 */
function rawLinetypeScale(raw: RawEntity): number | undefined {
  let inEntity = !raw.pairs.some((p) => p.code === 100);
  for (const p of raw.pairs) {
    if (p.code === 100) inEntity = p.value.trim() === "AcDbEntity";
    else if (p.code === 48 && inEntity) {
      const k = parseFloat(p.value);
      return Number.isFinite(k) && k > 0 && Math.abs(k - 1) > 1e-9 ? k : undefined;
    }
  }
  return undefined;
}

/** SV-03: group 440 inside `AcDbEntity`; BYBLOCK (-1) only counts inside a block definition. */
function rawTransparency(raw: RawEntity, byBlock: boolean): number | undefined {
  let inEntity = !raw.pairs.some((p) => p.code === 100);
  for (const p of raw.pairs) {
    if (p.code === 100) inEntity = p.value.trim() === "AcDbEntity";
    else if (p.code === 440 && inEntity) {
      const t = transparencyFromGroup(parseInt(p.value, 10) || 0);
      return t === BYBLOCK_TRANSPARENCY && !byBlock ? undefined : t;
    }
  }
  return undefined;
}

/** An entity's own colour, linetype, linetype scale, lineweight and transparency. */
function applyOwnStyle(target: Entity, raw: RawEntity, byBlock: boolean): void {
  const color = rawColor(raw) ?? (byBlock && num(raw, 62, 256) === 0 ? BYBLOCK : undefined);
  if (color) target.color = color;
  const linetype = rawLinetype(raw) ?? (byBlock && str(raw, 6, "").toUpperCase() === BYBLOCK ? BYBLOCK : undefined);
  if (linetype) target.linetype = linetype;
  const lineweight = rawLineweight(raw);
  if (lineweight !== undefined) target.lineweight = lineweight;
  const linetypeScale = rawLinetypeScale(raw);
  if (linetypeScale !== undefined) target.linetypeScale = linetypeScale;
  const transparency = rawTransparency(raw, byBlock);
  if (transparency !== undefined) target.transparency = transparency;
}

function line(a: Point, b: Point, layer?: string): Entity {
  return { id: newEntityId(), type: "line", a, b, ...(layer ? { layer } : {}) };
}

/** Builds one polyline entity from `points`, or null if there aren't enough points to draw anything. */
function polylineEntity(points: Point[], closed: boolean, bulges: number[] | undefined, layer?: string): Entity | null {
  if (points.length < 2) return null;
  const hasBulge = bulges?.some((b) => Math.abs(b) > 1e-9);
  return {
    id: newEntityId(),
    type: "polyline",
    points,
    closed,
    ...(hasBulge ? { bulges } : {}),
    ...(layer ? { layer } : {}),
  };
}

/** Emits a tessellated point run (SPLINE, ELLIPSE, a text stroke, ...) as one polyline entity — auto-closes if the first and last points coincide. */
function polyline(pts: Point[], out: Entity[], layer?: string): void {
  if (pts.length < 2) return;
  const closed = pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 1e-6;
  const points = closed ? pts.slice(0, -1) : pts;
  const entity = polylineEntity(points, closed, undefined, layer);
  if (entity) out.push(entity);
}

function arc(
  center: Point,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw: boolean,
  layer?: string,
): Entity {
  return {
    id: newEntityId(),
    type: "arc",
    center,
    radius,
    startAngle,
    endAngle,
    ccw,
    ...(layer ? { layer } : {}),
  };
}

/** DXF ARC (angles in degrees, always swept counterclockwise from code 50 to code 51). */
function dxfArc(cx: number, cy: number, r: number, a0deg: number, a1deg: number, layer?: string): Entity {
  return arc({ x: cx, y: cy }, r, (a0deg * Math.PI) / 180, (a1deg * Math.PI) / 180, true, layer);
}

/** A polyline vertex, carrying the bulge for the segment that follows it. */
interface Vertex {
  x: number;
  y: number;
  bulge: number;
}

/**
 * Parses LWPOLYLINE vertices in document order, keeping each vertex's
 * bulge (code 42) attached. `nums()` can't be used here because it would
 * decouple coordinates from their bulges.
 */
function lwpolylineVertices(raw: RawEntity): Vertex[] {
  const verts: Vertex[] = [];
  let cur: Vertex | null = null;
  for (const p of raw.pairs) {
    if (p.code === 10) {
      if (cur) verts.push(cur);
      cur = { x: parseFloat(p.value), y: 0, bulge: 0 };
    } else if (p.code === 20 && cur) {
      cur.y = parseFloat(p.value);
    } else if (p.code === 42 && cur) {
      cur.bulge = parseFloat(p.value);
    }
  }
  if (cur) verts.push(cur);
  return verts;
}

/** Builds one polyline entity from LWPOLYLINE/POLYLINE vertices, preserving each segment's bulge (curved segments stay real arcs on render/export). */
function emitPolylineWithBulges(verts: Vertex[], closed: boolean, out: Entity[], layer?: string): void {
  if (verts.length < 2) return;
  const points = verts.map((v) => ({ x: v.x, y: v.y }));
  // A vertex's bulge belongs to the segment leaving it; the last vertex's bulge only matters for the closing segment.
  const bulges = closed ? verts.map((v) => v.bulge) : verts.slice(0, -1).map((v) => v.bulge);
  const entity = polylineEntity(points, closed, bulges, layer);
  if (entity) out.push(entity);
}

/* ------------------------- SPLINE tessellation ------------------------ */

/** A standard clamped/open uniform knot vector, used when a SPLINE's own knots are missing or malformed. */
function clampedUniformKnots(count: number, degree: number): number[] {
  const numMid = Math.max(0, count + degree + 1 - 2 * (degree + 1));
  const knots: number[] = [];
  for (let i = 0; i <= degree; i++) knots.push(0);
  for (let i = 1; i <= numMid; i++) knots.push(i / (numMid + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);
  return knots;
}

/** Knot span containing `u`, via binary search (Piegl & Tiller, "The NURBS Book", A2.1). */
function findSpan(degree: number, n: number, u: number, knots: number[]): number {
  if (u >= knots[n + 1]) return n;
  if (u <= knots[degree]) return degree;
  let lo = degree;
  let hi = n + 1;
  while (u < knots[lo] || u >= knots[lo + 1]) {
    const mid = Math.floor((lo + hi) / 2);
    if (u < knots[mid]) hi = mid;
    else lo = mid;
  }
  return lo;
}

interface HomogeneousPoint {
  x: number;
  y: number;
  w: number;
}

/** Evaluates a (rational) B-spline curve at parameter `u` via de Boor's algorithm in homogeneous coordinates. */
function deBoorPoint(degree: number, knots: number[], weighted: HomogeneousPoint[], u: number): Point {
  const n = weighted.length - 1;
  const k = findSpan(degree, n, u, knots);
  const d: HomogeneousPoint[] = [];
  for (let j = 0; j <= degree; j++) d[j] = { ...weighted[k - degree + j] };
  for (let r = 1; r <= degree; r++) {
    for (let j = degree; j >= r; j--) {
      const i = k - degree + j;
      const denom = knots[i + degree - r + 1] - knots[i];
      const alpha = denom !== 0 ? (u - knots[i]) / denom : 0;
      d[j] = {
        x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
        y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
        w: (1 - alpha) * d[j - 1].w + alpha * d[j].w,
      };
    }
  }
  const res = d[degree];
  return res.w !== 0 ? { x: res.x / res.w, y: res.y / res.w } : { x: res.x, y: res.y };
}

/** A DXF SPLINE as a spline entity's data: control points when they are valid, else its fit points interpolated. */
function splineFromRaw(raw: RawEntity): Omit<SplineEntity, "id" | "type" | "layer"> | null {
  const flags = Math.round(num(raw, 70, 0));
  const xs = allNums(raw, 10);
  const ys = allNums(raw, 20);
  const count = Math.min(xs.length, ys.length);
  const fx = allNums(raw, 11);
  const fy = allNums(raw, 21);
  const fit = Array.from({ length: Math.min(fx.length, fy.length) }, (_, i) => ({ x: fx[i], y: fy[i] }));
  const closed = (flags & 3) !== 0;
  // Degree 3 with two control points is impossible; it degrades to what the points support (a line).
  const degree = Math.max(1, Math.min(11, count - 1, Math.round(num(raw, 71, 3))));
  const controlPoints = Array.from({ length: count }, (_, i) => ({ x: xs[i], y: ys[i] }));
  const knots = allNums(raw, 40);
  const weights = allNums(raw, 41);
  const candidate: NurbsData = {
    degree,
    controlPoints,
    knots: knots.length === count + degree + 1 ? knots : clampedKnots(count, degree),
    ...(weights.length === count ? { weights } : {}),
  };
  // Start/end tangents (12/13) are directions only; scale them to a handle about a third of the first/last fit leg.
  const handle = (code: number, a: Point, b: Point): { x: number; y: number } | undefined => {
    const x = num(raw, code, NaN);
    const y = num(raw, code + 10, NaN);
    const len = Math.hypot(x, y);
    if (!(len > 1e-12)) return undefined;
    const k = Math.hypot(b.x - a.x, b.y - a.y) / 3 / len;
    return { x: x * k, y: y * k };
  };
  const tangents =
    fit.length >= 2 && !closed
      ? {
          ...(handle(12, fit[0], fit[1]) ? { startTangent: handle(12, fit[0], fit[1]) } : {}),
          ...(handle(13, fit[fit.length - 2], fit[fit.length - 1]) ? { endTangent: handle(13, fit[fit.length - 2], fit[fit.length - 1]) } : {}),
        }
      : {};
  if (count >= degree + 1 && isValidNurbs(candidate)) {
    return { ...candidate, ...(fit.length >= 2 ? { fitPoints: fit, ...tangents } : {}), closed };
  }
  if (fit.length >= 2) {
    const fitted = interpolateNurbs(fit, degree, closed ? undefined : { start: tangents.startTangent, end: tangents.endTangent });
    if (fitted) return { ...fitted, fitPoints: fit, ...tangents, closed };
  }
  return null;
}

/** Tessellates a DXF SPLINE (control points, degree, knots, optional weights) to a polyline. */
function splinePoints(raw: RawEntity): Point[] {
  const xs = allNums(raw, 10);
  const ys = allNums(raw, 20);
  const count = Math.min(xs.length, ys.length);
  if (count < 2) return [];
  const degree = Math.max(1, Math.min(Math.round(num(raw, 71, 3)), count - 1));
  const weights = allNums(raw, 41);
  const ctrl = Array.from({ length: count }, (_, i) => ({ x: xs[i], y: ys[i], w: weights[i] ?? 1 }));

  let knots = allNums(raw, 40);
  if (knots.length !== count + degree + 1) knots = clampedUniformKnots(count, degree);

  const lo = knots[degree];
  const hi = knots[count];
  if (!(hi > lo)) return ctrl.map((c) => ({ x: c.x, y: c.y })); // degenerate knots: fall back to the control polygon

  const weighted = ctrl.map((c) => ({ x: c.w * c.x, y: c.w * c.y, w: c.w }));
  const steps = Math.min(200, Math.max(16, count * 12));
  const pts: Point[] = [];
  for (let i = 0; i <= steps; i++) {
    pts.push(deBoorPoint(degree, knots, weighted, lo + (hi - lo) * (i / steps)));
  }
  return pts;
}

export interface DxfImportReport {
  /** Entity types that produced geometry, with how many raw records of that type were found. */
  parsed: { type: string; count: number }[];
  /** Entity types found in the file but not imported (e.g. HATCH, DIMENSION). */
  skipped: { type: string; count: number }[];
}

export interface DxfParseResult {
  entities: Entity[];
  warnings: string[];
  report: DxfImportReport;
  /**
   * The unit the coordinates were read in, as an `$INSUNITS` code (entities
   * are already scaled from it to mm). For `unitSource: "none"` this is the
   * caller's `assumeUnits` (0 if none given — coordinates left as-is).
   */
  insUnits: number;
  /** B-07: the file's named block definitions (mm), empty when exploded. Anonymous `*` blocks are expanded where used. */
  blocks: BlockDefinition[];
  /** How {@link insUnits} was decided — anything but `insunits`/`measurement` is a guess worth showing the user. */
  unitSource: DxfUnitSource;
  /** D-01: the file's STYLE table as text styles (heights in mm); empty when it only has Standard defaults. */
  textStyles: TextStyle[];
  /** D-10: the DIMSTYLE table as `dimStyles` records (lengths in mm), with the exact records of a Sketchor-written file where present. */
  dimStyles: TableRecord[];
  /** X-05/X-08: groups (from the SKETCHOR record, else DXF GROUP objects), and the constraints / `params` records a Sketchor-written file carries. Entity ids match `entities`. */
  groups: Group[];
  constraints: Constraint[];
  params: TableRecord[];
  configurations?: TableRecord[];
  patterns?: TableRecord[];
  features?: TableRecord[];
  sketches?: TableRecord[];
  /** X-09: unmodelled entities kept verbatim for re-save. */
  foreign: ForeignRecord[];
  /** X-04: the LAYER table as layer records (colour, on/off, locked, default linetype and lineweight); layers with only defaults are left out. */
  layers: LayerRecord[];
  /** Z-04: LTYPE table records that are not built in (patterns in mm), for the `linetypes` table. */
  linetypes: LinetypeRecord[];
  /**
   * L-07: the file's paper-space layouts (mm, in tab order) and what is drawn on them (`space` set, viewports included).
   * `entities` is model space only, so thumbnails, fit and every caller that has no sheets are unaffected.
   */
  layouts: LayoutRecord[];
  paperEntities: Entity[];
  /** L-04: the sheet set's shared attributes from a Sketchor-written file. */
  sheetSet?: Record<string, string>;
  /** X-04: colour-book names by colour. */
  colorNames?: Record<string, string>;
  /** D-08: annotation scale settings from a Sketchor-written file (entity flags are already set on the entities). */
  annotation?: { scale?: string; scales?: string[]; allVisible?: boolean };
}

/** Font file name (group 3) → a `TextStyle.font` value: `.shx` → `shx:<name>`, `.ttf`/`.otf` → `ttf:<family>`, anything else the stroke font. */
export function fontFromStyleFile(file: string): string {
  const f = file.trim().replace(/^.*[\\/]/, "");
  const m = /^(.*)\.(shx|ttf|otf|ttc)$/i.exec(f);
  if (!m || !m[1]) return "sketchor-stroke";
  return m[2].toLowerCase() === "shx" ? (m[1].toLowerCase() === "txt" ? "sketchor-stroke" : `shx:${m[1].toLowerCase()}`) : `ttf:${m[1]}`;
}

/** D-10: does the record's own measurement (group 42; mm/file units, or radians/degrees for angles) match the geometry its definition points describe? True when the file gives none. */
function dimensionAgrees(e: Omit<DimensionEntity, "id">, measure: number | null): boolean {
  if (measure === null) return true;
  const lay = layoutDimension({ id: "_", ...e }, DEFAULT_DIM_STYLE, { pts: e.defPoints });
  if (!Number.isFinite(lay.measure)) return false;
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(a), Math.abs(b));
  const angular = e.kind === "angular2l" || e.kind === "angular3p";
  return angular ? close(lay.measure, measure) || close((lay.measure * 180) / Math.PI, measure) : close(lay.measure, measure);
}

/**
 * D-10 / L-07: the style side of a dimension another program wrote. `over` are its DSTYLE overrides (file units,
 * `modelK` mm each). `paperK` is set on a sheet: mm per plot unit there. The DIMSTYLE's numbers count in the units of the
 * space the dimension sits in, but its record was read in the model's, so the difference goes into `scale` and the
 * measurement factors. A leader's text height and arrow size are read off its record as drawn, so they are taken back
 * to style sizes, which `scale` and DIMSCALE multiply.
 */
function applyForeignDimStyle(e: DimensionEntity, base: TableRecord | undefined, over: RawPair[], modelK: number, paperK = modelK): void {
  const f = paperK / modelK;
  const o: Partial<DimStyle> = overridesFromDstyle(base, over, modelK);
  const own = dimStyleOf(base);
  const st = dimStyleOf(base, o);
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-5 * Math.abs(b);
  if (Math.abs(f - 1) > 1e-9) {
    if (same(st.scale * f, own.scale)) delete o.scale;
    else e.scale = f;
    if (e.kind !== "leader" && e.kind !== "tolerance") {
      for (const key of ["lengthFactor", "altFactor"] as const) {
        const v = st[key] / f;
        if (same(v, own[key])) delete o[key];
        else o[key] = v;
      }
    }
  }
  const drawn: Partial<DimStyle> = { ...e.overrides };
  const total = dimStyleOf(base, o).scale * (e.scale ?? 1);
  if (Math.abs(total - 1) > 1e-9) for (const key of ["textHeight", "arrowSize"] as const) if (drawn[key] !== undefined) drawn[key] = drawn[key]! / total;
  const next = { ...drawn, ...o };
  if (Object.keys(next).length) e.overrides = next;
}

/** A handle among a MULTILEADER's own groups, which follow its CONTEXT_DATA (that has the same codes for other things). */
function mleaderHandle(raw: RawEntity, code: number): string {
  const end = raw.pairs.findIndex((p) => p.code === 301);
  return (raw.pairs.find((p, i) => i > end && p.code === code)?.value ?? "").trim().toUpperCase();
}
const mleaderStyleHandle = (raw: RawEntity): string => mleaderHandle(raw, 340);
const mleaderArrowHandle = (raw: RawEntity): string => mleaderHandle(raw, 342);

/** D-10: the DIMSTYLE table as `dimStyles` records, lengths in mm (`k` mm per file unit). A bare default Standard carries no information. */
function collectDimStyles(pairs: Pair[], k: number, nameOf: (code: number, handle: string) => string | undefined): TableRecord[] {
  const out: TableRecord[] = [];
  const records = collectSectionRecords(pairs, "TABLES");
  const ours = records.some((r) => r.type === "APPID" && str(r, 2, "") === "SKETCHOR");
  for (const r of records) {
    if (r.type !== "DIMSTYLE") continue;
    const name = str(r, 2, "");
    if (!name) continue;
    // Our writer leaves a style the drawing has no record of without variables; that is no statement about units, as it is in another program's file.
    const bare = ours && r.pairs.every((p) => [2, 70, 100, 105, 330].includes(p.code));
    out.push(bare ? { name } : dimStyleFromDxf(name, handlesToNames(r.pairs, nameOf), k));
  }
  return out;
}

/** The STYLE table (TABLES section) as {@link TextStyle}s, scaled by `k` (mm per file unit). */
/**
 * X-04: the LAYER table. Colour: true colour (420) over ACI (62); ACI 7 (white/black) is the automatic colour and
 * stays absent. A negative 62 or the frozen flag means hidden, flag 4 locked; linetype (6) unless CONTINUOUS, and
 * lineweight (370, hundredths of a mm) when positive. A layer with nothing but defaults is not returned.
 */
function collectLayers(pairs: Pair[]): LayerRecord[] {
  const out: LayerRecord[] = [];
  const seen = new Set<string>();
  for (const r of collectSectionRecords(pairs, "TABLES")) {
    if (r.type !== "LAYER") continue;
    const name = str(r, 2, "");
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const aci = Math.round(num(r, 62, 7));
    const flags = Math.round(num(r, 70, 0));
    const tc = r.pairs.find((p) => p.code === 420);
    const tcn = tc ? parseInt(tc.value, 10) : NaN;
    const color = Number.isFinite(tcn) && tcn >= 0 ? `#${(tcn & 0xffffff).toString(16).padStart(6, "0")}` : Math.abs(aci) >= 1 && Math.abs(aci) <= 255 && Math.abs(aci) !== 7 ? aciToHex(Math.abs(aci)) : undefined;
    const lt = str(r, 6, "");
    const lw = num(r, 370, -3);
    const rec: LayerRecord = {
      name,
      visible: !(aci < 0 || (flags & 1) !== 0),
      ...((flags & 4) !== 0 ? { locked: true } : {}),
      ...(color ? { color } : {}),
      ...(lt && !/^(continuous|bylayer|byblock)$/i.test(lt) ? { linetype: lt } : {}),
      ...(lw > 0 ? { lineweight: lw / 100 } : {}),
    };
    if (Object.keys(rec).length > 2 || !rec.visible) out.push(rec);
  }
  return out;
}

/** Z-04: the LTYPE table's custom linetypes (not the built-ins, BYLAYER/BYBLOCK or complex records without dashes), patterns scaled to mm. */
function collectLinetypes(pairs: Pair[], k: number): LinetypeRecord[] {
  const out: LinetypeRecord[] = [];
  const seen = new Set<string>();
  for (const r of collectSectionRecords(pairs, "TABLES")) {
    if (r.type !== "LTYPE") continue;
    const name = str(r, 2, "").trim();
    const upper = name.toUpperCase();
    if (!name || upper in BUILTIN_LINETYPES || upper === "BYLAYER" || upper === "BYBLOCK" || seen.has(upper)) continue;
    const pattern = r.pairs.filter((p) => p.code === 49).map((p) => parseFloat(p.value) * k).filter(Number.isFinite);
    if (pattern.length === 0) continue;
    seen.add(upper);
    const description = str(r, 3, "");
    out.push({ name, ...(description ? { description } : {}), pattern });
  }
  return out;
}

function collectTextStyles(pairs: Pair[], k: number): TextStyle[] {
  const out: TextStyle[] = [];
  for (const r of collectSectionRecords(pairs, "TABLES")) {
    if (r.type !== "STYLE") continue;
    const name = str(r, 2, "");
    if (!name || name.startsWith("*")) continue;
    const flags = Math.round(num(r, 71, 0));
    const wf = num(r, 41, 1);
    const style: TextStyle = {
      name,
      font: fontFromStyleFile(str(r, 3, "")),
      height: Math.max(0, num(r, 40, 0)) * k,
      widthFactor: wf > 0 ? wf : 1,
      oblique: num(r, 50, 0),
      backwards: (flags & 2) !== 0,
      upsideDown: (flags & 4) !== 0,
    };
    // A bare Standard with every default carries no information.
    if (name === "Standard" && JSON.stringify({ ...style, name: "" }) === JSON.stringify({ ...STANDARD_TEXT_STYLE, name: "" })) continue;
    out.push(style);
  }
  return out;
}

export interface DxfParseOptions {
  /** B-07: "keep" (default) turns BLOCKS into block definitions and INSERT into `insert` entities; "explode" expands every INSERT in place (what a thumbnail wants). */
  blocks?: "keep" | "explode";
  /**
   * `$INSUNITS` code to read the file in when it gives no unit hint at all
   * (e.g. the unit the user is already working in, so the numbers show up
   * exactly as written). Default 0: coordinates are taken as millimetres.
   */
  assumeUnits?: number;
}

/**
 * Places a block's entity into world space for one INSERT:
 * `world = insertion + Rz(rotation) · S(sx, sy) · (blockPoint − base)`.
 * Always assigns a fresh id, so the same definition can be stamped many times.
 *
 * Non-uniform scaling of a circle/arc is really an ellipse, which the entity
 * model can't express — those fall back to the geometric-mean radius and warn.
 * A negative scale on one axis mirrors, which flips an arc's sweep direction.
 */
function placeEntity(
  entity: Entity,
  base: Point,
  insertion: Point,
  sx: number,
  sy: number,
  rotation: number,
  warn: (msg: string) => void,
): Entity {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const map = (p: Point): Point => {
    const x = (p.x - base.x) * sx;
    const y = (p.y - base.y) * sy;
    return { x: insertion.x + x * cos - y * sin, y: insertion.y + x * sin + y * cos };
  };
  const mirrored = sx * sy < 0;
  const radiusScale = Math.sqrt(Math.abs(sx * sy));
  const id = newEntityId();

  switch (entity.type) {
    case "line":
      return { ...entity, id, a: map(entity.a), b: map(entity.b) };
    case "point":
      return { ...entity, id, p: map(entity.p) };
    case "polyline":
      // Bulge is a signed ratio of the included angle: mirroring reverses the
      // sweep, so each bulge flips sign; scaling leaves the angle unchanged.
      return {
        ...entity,
        id,
        points: entity.points.map(map),
        ...(entity.bulges ? { bulges: mirrored ? entity.bulges.map((b) => -b) : entity.bulges } : {}),
      };
    case "circle": {
      if (Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9) {
        warn("a block was inserted with non-uniform scale — its circles/arcs are approximated as circular");
      }
      return { ...entity, id, center: map(entity.center), radius: entity.radius * radiusScale };
    }
    case "arc": {
      if (Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9) {
        warn("a block was inserted with non-uniform scale — its circles/arcs are approximated as circular");
      }
      // Re-derive the endpoints through the same map, so rotation and any
      // mirroring land correctly without special-casing each reflection axis.
      const center = map(entity.center);
      const startPt = map(arcPointAt(entity.center, entity.radius, entity.startAngle));
      const endPt = map(arcPointAt(entity.center, entity.radius, entity.endAngle));
      return {
        ...entity,
        id,
        center,
        radius: entity.radius * radiusScale,
        startAngle: Math.atan2(startPt.y - center.y, startPt.x - center.x),
        endAngle: Math.atan2(endPt.y - center.y, endPt.x - center.x),
        ccw: mirrored ? !entity.ccw : entity.ccw,
      };
    }
    case "ellipse": {
      // The insert map is affine, and an ellipse stays an ellipse under any affine map — including non-uniform scale.
      const a = cos * sx;
      const b = sin * sx;
      const c = -sin * sy;
      const d = cos * sy;
      const g = transformEllipse(entity, [a, b, c, d, insertion.x - (a * base.x + c * base.y), insertion.y - (b * base.x + d * base.y)]);
      return g ? { ...entity, ...g, id } : { ...entity, id };
    }
    case "hatch": {
      const a = cos * sx;
      const b = sin * sx;
      const c = -sin * sy;
      const d = cos * sy;
      const t = kindTransform(entity, [a, b, c, d, insertion.x - (a * base.x + c * base.y), insertion.y - (b * base.x + d * base.y)]);
      if (!t) warn("a block was inserted with non-uniform scale — a hatch inside it was left unscaled");
      return { ...(t ?? entity), id };
    }
    case "insert": {
      const a = cos * sx;
      const b = sin * sx;
      const c = -sin * sy;
      const d = cos * sy;
      return { ...(kindTransform(entity, [a, b, c, d, insertion.x - (a * base.x + c * base.y), insertion.y - (b * base.x + d * base.y)]) ?? entity), id };
    }
    case "spline":
      return {
        ...entity,
        id,
        controlPoints: entity.controlPoints.map(map),
        ...(entity.fitPoints ? { fitPoints: entity.fitPoints.map(map) } : {}),
      };
    case "text":
      return { ...entity, id, at: map(entity.at), height: entity.height * radiusScale, rotation: entity.rotation + rotation };
    case "mtext":
      return { ...entity, id, at: map(entity.at), height: entity.height * radiusScale, width: entity.width * Math.abs(sx), rotation: entity.rotation + rotation, ...(entity.columns ? { columns: scaledColumns(entity.columns, Math.abs(sx)) } : {}) };
    case "dimension": {
      // Same map as above as a matrix; a shearing insert leaves the dimension unmoved (its parts are not recomputed here).
      const a = cos * sx;
      const b = sin * sx;
      const c = -sin * sy;
      const d = cos * sy;
      const placed = kindTransform(entity, [a, b, c, d, insertion.x - (a * base.x + c * base.y), insertion.y - (b * base.x + d * base.y)]) ?? entity;
      const { refs: _r, target: _t, targets: _ts, ...rest } = placed as typeof entity;
      return { ...rest, id } as Entity;
    }
    case "viewport":
      // Paper-space windows do not belong in blocks; keep it where it is rather than lose it.
      return { ...entity, id };
    case "image":
      return {
        ...entity,
        id,
        insert: map(entity.insert),
        width: entity.width * Math.abs(sx),
        height: entity.height * Math.abs(sy),
        rotation: entity.rotation + rotation,
      };
  }
}

/** Nested INSERTs are legal; this caps how deep instantiation will follow them. */
const MAX_BLOCK_DEPTH = 8;

interface ConvertContext {
  blocks: Map<string, BlockDef>;
  /** B-07: named INSERTs become `insert` entities instead of being expanded in place. */
  keep?: boolean;
  warnings: string[];
  depth: number;
  /** Block names currently being instantiated, to break self-referential definitions. */
  stack: ReadonlySet<string>;
  /**
   * The layer of the INSERT that's instantiating these records, if any.
   * Entities drawn on layer "0" inside a block inherit the INSERT's layer —
   * standard DXF behavior, and what makes block geometry respect the layer
   * it was placed on.
   */
  insertLayer?: string;
  /** X-04: these records are a block definition's body, where colour / linetype BYBLOCK mean the insert's. */
  definition?: boolean;
  /** HATCH sources (330 handles) to resolve once every entity has its handle: hatch entity id -> handles. */
  hatchSources?: Map<string, string[]>;
  /** H-08: entity handle -> sort handle, for block bodies (the spaces are sorted once their entities are final). */
  sortents?: ReadonlyMap<string, string>;
  /** Top-level entity handle (group 5) -> entity id, for the hatch sources above. */
  handleToId?: Map<string, string>;
  /** X-08: ids already restored from SKETCHOR XDATA in this scope; absent = don't restore ids (inserts being expanded). */
  usedIds?: Set<string>;
  /** X-09: top-level records no case modelled, collected to be kept verbatim. */
  foreign?: RawEntity[];
  /** B-26: AutoCAD dynamic blocks found in the file; an INSERT of one of their `*U` states becomes a live instance. */
  dynImport?: DynamicImportPlan;
  /** D-10: the records of dimensions carrying `ACAD` XDATA (style overrides), by entity id; applied once the styles are known. */
  dstyle?: Map<string, RawEntity["pairs"]>;
  /** D-05: the records of the MULTILEADERs read, by entity id. */
  mleaders?: Map<string, RawEntity>;
  /** D-05: how a MULTILEADER names its block content (BLOCK_RECORD and ATTDEF handles), and what each leader's became (entity ids, by the leader's). */
  calloutNames?: { blocks: ReadonlyMap<string, string>; attdefs: ReadonlyMap<string, string> };
  callouts?: Map<string, string[]>;
  /** D-12: the drawing's TABLESTYLEs by handle, and the tables read so far (file units) by the block name each was given. */
  tableStyles?: Map<string, RawEntity>;
  tables?: Map<string, TableSpec>;
}

/** An MTEXT record's text: the 250-character chunks of group 3, then group 1. */
const mtextContent = (r: RawEntity): string => r.pairs.filter((p) => p.code === 3).map((p) => p.value).join("") + str(r, 1, "");

/**
 * Converts a run of raw DXF records into entities. Used for the ENTITIES
 * section and, recursively, for each block body an INSERT instantiates.
 */
function convertRecords(raws: RawEntity[], ctx: ConvertContext): Entity[] {
  const entities: Entity[] = [];
  const warnings = ctx.warnings;

  // Records an INSERT has claimed (its ATTRIBs and SEQEND) — not converted on their own.
  const claimed = new Set<number>();
  // D-10: a LEADER owns its annotation (group 340 names an MTEXT/TEXT by handle): that record is the leader's content, not a second entity.
  const leaderText = new Map<number, RawEntity>();
  if (raws.some((r) => r.type === "LEADER")) {
    const byHandle = new Map<string, number>();
    raws.forEach((r, i) => {
      if (r.type === "MTEXT" || r.type === "TEXT") byHandle.set(str(r, 5, "").toUpperCase(), i);
    });
    raws.forEach((r, i) => {
      if (r.type !== "LEADER") return;
      const ti = byHandle.get(str(r, 340, "").toUpperCase());
      if (ti === undefined || claimed.has(ti)) return;
      claimed.add(ti);
      leaderText.set(i, raws[ti]);
    });
  }
  // D-04: up to AutoCAD 2013 the columns of an MTEXT are records of their own; they are the first one's text, not more entities.
  const columnParts = new Map<number, RawEntity[]>();
  if (raws.some((r) => r.type === "MTEXT" && r.pairs.some((p) => p.code === 1005))) {
    const at = new Map<string, number>();
    raws.forEach((r, i) => {
      if (r.type === "MTEXT") at.set(str(r, 5, "").toUpperCase(), i);
    });
    raws.forEach((r, i) => {
      if (r.type !== "MTEXT" || claimed.has(i)) return;
      const linked = columnsFromDxf(r.pairs)?.linked.map((h) => at.get(h)) ?? [];
      const parts = linked.filter((k): k is number => k !== undefined && k !== i && !claimed.has(k));
      if (parts.length < linked.length) warnings.push("a multi-column text names a column the file does not have - its other columns were kept");
      if (parts.length === 0) return;
      for (const k of parts) claimed.add(k);
      columnParts.set(i, parts.map((k) => raws[k]));
    });
  }
  for (let ri = 0; ri < raws.length; ri++) {
    if (claimed.has(ri)) continue;
    const raw = raws[ri];
    const rawLayer = str(raw, 8, "0") || "0";
    const layer = rawLayer === "0" && ctx.insertLayer ? ctx.insertLayer : rawLayer;
    const beforeCount = entities.length;
    let boundaryHandles: string[] | undefined;
    let calloutParts: Entity[] | undefined;
    switch (raw.type) {
      case "ATTRIB": {
        // A loose attribute (or one met while exploding): its value becomes visible text.
        const value = unescapeDxfText(str(raw, 1, ""));
        if (value && (num(raw, 70, 0) & 1) === 0) {
          entities.push({
            id: newEntityId(),
            type: "text",
            layer,
            at: { x: num(raw, 10), y: num(raw, 20) },
            text: value,
            height: num(raw, 40, 2.5) || 2.5,
            rotation: (num(raw, 50, 0) * Math.PI) / 180,
          });
        }
        break;
      }
      case "ATTDEF":
        break;
      case "LINE":
        entities.push(
          line(
            { x: num(raw, 10), y: num(raw, 20) },
            { x: num(raw, 11), y: num(raw, 21) },
            layer,
          ),
        );
        break;
      case "CIRCLE": {
        const r = num(raw, 40);
        if (r > 0) {
          entities.push({
            id: newEntityId(),
            type: "circle",
            layer,
            center: { x: num(raw, 10), y: num(raw, 20) },
            radius: r,
          });
        }
        break;
      }
      case "ARC": {
        const r = num(raw, 40);
        if (r > 0) {
          entities.push(dxfArc(num(raw, 10), num(raw, 20), r, num(raw, 50), num(raw, 51), layer));
        }
        break;
      }
      case "POINT": {
        entities.push({ id: newEntityId(), type: "point", layer, p: { x: num(raw, 10), y: num(raw, 20) } });
        break;
      }
      case "SOLID":
      case "TRACE":
      case "3DFACE": {
        // X-03: filled quad / triangle / 3D face, as its outline (DXF stores corners 1,2,4,3 for SOLID/TRACE, 1,2,3,4 for 3DFACE).
        const c = (k: number): Point => ({ x: num(raw, 10 + k), y: num(raw, 20 + k) });
        const corners = raw.type === "3DFACE" ? [c(0), c(1), c(2), c(3)] : [c(0), c(1), c(3), c(2)];
        const pts = corners.filter((p, i) => i === 0 || Math.hypot(p.x - corners[i - 1].x, p.y - corners[i - 1].y) > 1e-9);
        if (pts.length > 1 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-9) pts.pop();
        if (pts.length >= 3) entities.push({ id: newEntityId(), type: "polyline", layer, points: pts, closed: true });
        break;
      }
      case "ELLIPSE": {
        // A real ellipse entity (C-03). DXF stores the major-axis endpoint relative to the centre, the
        // minor/major ratio, and parametric start/end (counterclockwise, 0..2π for a full one).
        const major = { x: num(raw, 11), y: num(raw, 21) };
        const ratio = num(raw, 40, 1);
        if (Math.hypot(major.x, major.y) < 1e-9 || !(ratio > 0)) break;
        const start = num(raw, 41, 0);
        let end = num(raw, 42, 2 * Math.PI);
        if (end <= start) end += 2 * Math.PI * Math.ceil((start - end) / (2 * Math.PI) + 1e-12);
        // Writers round angles (6 decimals is common): a sweep within that of a full turn is a full ellipse.
        if (end - start > 2 * Math.PI - 1e-5) end = start + 2 * Math.PI;
        entities.push({
          id: newEntityId(),
          type: "ellipse",
          layer,
          center: { x: num(raw, 10), y: num(raw, 20) },
          // A ratio above 1 means the "major" axis was really the minor: swap the roles (turn 90°, invert).
          ...(ratio > 1
            ? { majorAxis: { x: -major.y * ratio, y: major.x * ratio }, ratio: 1 / ratio, start: start - Math.PI / 2, end: end - Math.PI / 2 }
            : { majorAxis: major, ratio, start, end }),
        });
        break;
      }
      case "LWPOLYLINE": {
        const verts = lwpolylineVertices(raw);
        const closed = (num(raw, 70) & 1) === 1;
        emitPolylineWithBulges(verts, closed, entities, layer);
        break;
      }
      case "SPLINE": {
        // A real spline (C-03); only a curve with no usable control or fit data falls back to the old polyline.
        const spline = splineFromRaw(raw);
        if (spline) entities.push({ id: newEntityId(), type: "spline", layer, ...spline });
        else polyline(splinePoints(raw), entities, layer);
        break;
      }
      case "HATCH": {
        const parsed = parseDxfHatch(raw.pairs, warnings);
        if (!parsed) {
          warnings.push("a HATCH without a readable boundary was skipped");
          break;
        }
        const id = newEntityId();
        const paint = parsed.paint.kind === "solid" ? { kind: "solid" as const, color: rawColor(raw) ?? UNSET_HATCH_COLOR } : parsed.paint;
        entities.push({
          id,
          type: "hatch",
          layer,
          loops: parsed.loops,
          paint,
          style: parsed.style,
          ...(parsed.transparency !== undefined ? { transparency: parsed.transparency } : {}),
          ...(parsed.backgroundColor ? { backgroundColor: parsed.backgroundColor } : {}),
        });
        if (parsed.associative) boundaryHandles = parsed.sourceHandles;
        break;
      }
      case "MTEXT": {
        // D-04: keep the inline codes (formatting, stacks, wrapping); the entity lays them out.
        // The embedded object (columns) reuses group codes, so the record's own values are read without it.
        const own: RawEntity = { ...raw, pairs: splitEmbedded(raw.pairs).own };
        const cols = columnsFromDxf(raw.pairs);
        const code = unescapeDxfText(mtextContent(own) + (columnParts.get(ri) ?? []).map(mtextContent).join(""));
        if (!code) break;
        const hasDir = own.pairs.some((p) => p.code === 11) && !own.pairs.some((p) => p.code === 50);
        const style = str(own, 7, "");
        const spacing = num(own, 44, 1);
        const att = Math.round(num(own, 71, 1));
        entities.push({
          id: newEntityId(),
          type: "mtext",
          layer,
          at: { x: num(own, 10), y: num(own, 20) },
          width: cols?.width || Math.max(0, num(own, 41, 0)),
          attachment: att >= 1 && att <= 9 ? att : 1,
          text: code,
          height: num(own, 40, 2.5) || 2.5,
          rotation: hasDir ? Math.atan2(num(own, 21), num(own, 11)) : (num(own, 50, 0) * Math.PI) / 180,
          ...(style && style !== "Standard" ? { style } : {}),
          ...(cols ? { columns: cols.columns } : {}),
          ...(spacing > 0 && spacing !== 1 ? { lineSpacing: spacing } : {}),
          ...((Math.round(num(own, 90, 0)) & 3) !== 0
            ? { background: { ...(Math.round(num(own, 90, 0)) & 1 && own.pairs.some((p) => p.code === 421) ? { color: `#${(Math.round(num(own, 421, 0)) & 0xffffff).toString(16).padStart(6, "0")}` } : {}), ...(num(own, 45, 0) > 0 ? { scale: num(own, 45) } : {}) } }
            : {}),
        });
        break;
      }
      case "TEXT": {
        const at = { x: num(raw, 10), y: num(raw, 20) };
        const height = num(raw, 40, 2.5) || 2.5;
        const rotation = (num(raw, 50, 0) * Math.PI) / 180;
        const raw1 = str(raw, 1, "");
        const content = unescapeDxfText(raw1);
        if (content) {
          const style = str(raw, 7, "");
          const hc = Math.round(num(raw, 72, 0));
          const vc = Math.round(num(raw, 73, 0));
          const halign = hAlignFromCode(hc);
          const valign = vAlignFromCode(vc);
          const wf = num(raw, 41, 1);
          const ob = num(raw, 51, 0);
          // With a non-default alignment the real insertion point is group 11.
          const place = (halign || valign) && raw.pairs.some((p) => p.code === 11) ? { x: num(raw, 11), y: num(raw, 21) } : at;
          entities.push({
            id: newEntityId(),
            type: "text",
            layer,
            at: place,
            text: content,
            height,
            rotation,
            ...(style && style !== "Standard" ? { style } : {}),
            ...(halign ? { halign } : {}),
            ...(valign ? { valign } : {}),
            ...(wf > 0 && wf !== 1 ? { widthFactor: wf } : {}),
            ...(ob ? { oblique: ob } : {}),
          });
        }
        break;
      }
      case "INSERT": {
        let name = str(raw, 2, "");
        const block = ctx.blocks.get(name);
        // B-25: an INSERT of an anonymous `*U` block that Sketchor wrote names its dynamic block and values in XDATA — re-open it live (the `*U` geometry is what other readers show).
        const dynX = ctx.keep && name.startsWith("*U") ? parseEntityXdata(raw.pairs) : null;
        let dynamicName: string | null = dynX?.block && ctx.blocks.has(dynX.block) && !dynX.block.startsWith("*") ? dynX.block : null;
        let dynParams = dynX?.params;
        // B-26: an AutoCAD dynamic block's `*U` state — re-open as a live instance when its objects and values map, else the `*U` geometry stays a static insert.
        if (!dynamicName && ctx.keep && ctx.dynImport && name.startsWith("*U")) {
          const rep = ctx.dynImport.represent(name, raw.pairs, (m) => warnings.push(m));
          if (rep && ctx.blocks.has(rep.block)) {
            dynamicName = rep.block;
            dynParams = rep.params;
          }
        }
        if (dynamicName) name = dynamicName;
        if (ctx.keep && (block || dynamicName) && (dynamicName || !name.startsWith("*"))) {
          // B-07: keep the reference. Anonymous (`*U`, `*X`...) blocks are still expanded below.
          const attributes: Record<string, string> = {};
          const attribAt: Record<string, Point> = {};
          if (num(raw, 66, 0) === 1) {
            for (let k = ri + 1; k < raws.length; k++) {
              if (raws[k].type === "ATTRIB") {
                claimed.add(k);
                attributes[str(raws[k], 2, "")] = attributeFromDxf(unescapeDxfText(str(raws[k], 1, "")));
                attribAt[str(raws[k], 2, "")] = { x: num(raws[k], 10), y: num(raws[k], 20) };
              } else {
                if (raws[k].type === "SEQEND") claimed.add(k);
                break;
              }
            }
          }
          const cols = Math.max(1, Math.round(num(raw, 70, 1)) || 1);
          const rows = Math.max(1, Math.round(num(raw, 71, 1)) || 1);
          const ins: InsertEntity = {
            id: newEntityId(),
            type: "insert",
            block: name,
            insert: { x: num(raw, 10), y: num(raw, 20) },
            scale: { x: num(raw, 41, 1) || 1, y: num(raw, 42, 1) || 1 },
            rotation: (num(raw, 50, 0) * Math.PI) / 180,
            attributes,
            ...(dynamicName && dynParams ? { params: dynParams } : {}),
            ...(rawLayer !== "0" ? { layer: rawLayer } : {}),
            ...(cols > 1 || rows > 1 ? { array: { cols, rows, colSpacing: num(raw, 44, 0), rowSpacing: num(raw, 45, 0) } } : {}),
          };
          // B-10: an ATTRIB moved away from its ATTDEF keeps its own spot (block coordinates, file units until scaled).
          const moved = movedAttributes(ins, ctx.blocks.get(name), attribAt);
          if (moved) ins.attributePositions = moved;
          entities.push(ins);
          break;
        }
        if (!block) {
          warnings.push(`a block reference points at a missing block definition ('${name}')`);
          break;
        }
        if (ctx.stack.has(name)) {
          warnings.push(`block '${name}' inserts itself — skipped to avoid infinite nesting`);
          break;
        }
        if (ctx.depth >= MAX_BLOCK_DEPTH) {
          warnings.push(`blocks nested deeper than ${MAX_BLOCK_DEPTH} levels were not expanded`);
          break;
        }

        const insertion = { x: num(raw, 10), y: num(raw, 20) };
        const sx = num(raw, 41, 1) || 1;
        const sy = num(raw, 42, 1) || 1;
        const rotation = (num(raw, 50, 0) * Math.PI) / 180;
        // A single INSERT can stamp a rectangular array of copies.
        const cols = Math.max(1, Math.round(num(raw, 70, 1)) || 1);
        const rows = Math.max(1, Math.round(num(raw, 71, 1)) || 1);
        const colSpacing = num(raw, 44, 0);
        const rowSpacing = num(raw, 45, 0);

        // Convert the body once, then stamp transformed copies (fresh ids each).
        const body = convertRecords(block.body, {
          ...ctx,
          depth: ctx.depth + 1,
          stack: new Set([...ctx.stack, name]),
          insertLayer: layer,
          usedIds: undefined,
        });
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        for (let c = 0; c < cols; c++) {
          for (let r = 0; r < rows; r++) {
            // Array offsets are along the INSERT's own rotated axes.
            const ox = c * colSpacing;
            const oy = r * rowSpacing;
            const at = {
              x: insertion.x + ox * cos - oy * sin,
              y: insertion.y + ox * sin + oy * cos,
            };
            for (const e of body) {
              entities.push(placeEntity(e, block.base, at, sx, sy, rotation, (m) => warnings.push(m)));
            }
          }
        }
        break;
      }
      case "LEADER":
      case "MULTILEADER": {
        // D-10: real leaders come in as `leader` dimensions (recomputed from the vertices), their annotation text folded in.
        let content = "";
        const t = leaderText.get(ri);
        if (t) content = unescapeDxfText(t.type === "MTEXT" ? t.pairs.filter((p) => p.code === 3).map((p) => p.value).join("") + str(t, 1, "") : str(t, 1, ""));
        const d = raw.type === "LEADER" ? leaderFromRecord(raw, content, t?.type === "MTEXT" ? num(t, 41, 0) : 0) : mleaderFromRecord(raw);
        if (d) {
          calloutParts = raw.type === "MULTILEADER" ? leaderBlockParts(raw, rawLayer, ctx) : undefined;
          const content = calloutParts?.length === 1 && calloutParts[0].type === "insert" ? { contentInsert: calloutParts[0].id } : {};
          entities.push({ id: newEntityId(), ...d, ...content, ...(layer && layer !== "0" ? { layer } : {}) } as Entity);
        } else {
          warnings.push(`unsupported entity: ${raw.type}`);
          if (ctx.depth === 0) ctx.foreign?.push(raw);
        }
        break;
      }
      case "ACAD_TABLE": {
        // D-12: a table comes in as a table block (cells stay editable). When its cells cannot be used, or the caller
        // wants plain geometry, it is what its anonymous block draws.
        const name = str(raw, 2, "");
        const art = ctx.blocks.get(name);
        const table = !ctx.keep && art ? null : tableFromDxf(raw, art?.body ?? [], (h) => ctx.tableStyles?.get(h));
        if (table) {
          const place = { at: table.at, rotation: table.rotation };
          if (ctx.keep && ctx.tables) {
            let block = "TABLE1";
            for (let i = 2; ctx.blocks.has(block) || ctx.tables.has(block); i++) block = `TABLE${i}`;
            ctx.tables.set(block, table.spec);
            entities.push({ id: newEntityId(), type: "insert", block, insert: place.at, scale: { x: 1, y: 1 }, rotation: place.rotation, attributes: {}, ...(rawLayer !== "0" ? { layer: rawLayer } : {}) } as InsertEntity);
          } else for (const e of tableBody(table.spec)) entities.push(placeEntity({ ...e, layer }, ORIGIN, place.at, 1, 1, place.rotation, (m) => warnings.push(m)));
          break;
        }
        const drawn = art
          ? convertRecords([{ type: "INSERT", pairs: raw.pairs.filter((p, i) => i < 200 && (p.code === 8 || p.code === 2 || p.code === 10 || p.code === 20)) }], { ...ctx, usedIds: undefined, handleToId: undefined, keep: false })
          : [];
        if (drawn.length > 0) {
          if (ctx.keep) warnings.push("a table's cells could not be read - it was opened as lines and text");
          entities.push(...drawn);
          break;
        }
        warnings.push(`unsupported entity: ${raw.type}`);
        if (ctx.depth === 0) ctx.foreign?.push(raw);
        break;
      }
      case "TOLERANCE": {
        // D-06: a feature control frame comes in as a `tolerance` dimension.
        const d = toleranceFromRecord(raw.pairs);
        if (d) entities.push({ id: newEntityId(), ...d, ...(layer && layer !== "0" ? { layer } : {}) } as Entity);
        else {
          warnings.push(`unsupported entity: ${raw.type}`);
          if (ctx.depth === 0) ctx.foreign?.push(raw);
        }
        break;
      }
      case "DIMENSION": {
        // D-10: a DIMENSION of a kind we model comes in as a real dimension, recomputed from its definition points and style. When the file's own measurement (group 42) disagrees with what those points give, the point layout was misread — fall through to the `*D` block, which holds exactly what the file's author drew.
        if (ctx.keep) {
          const d = dimensionFromRecord(raw, 1);
          if (d && dimensionAgrees(d.entity, d.measure)) {
            entities.push({ id: newEntityId(), ...d.entity, ...(layer && layer !== "0" ? { layer } : {}) } as Entity);
            break;
          }
        }
        // F-04: with blocks expanded (thumbnails), a DIMENSION is drawn from the anonymous `*D` block that
        // holds its already-laid-out lines, arrows and text, at world position (no INSERT transform).
        const dimBlock = ctx.keep ? undefined : ctx.blocks.get(str(raw, 2, ""));
        if (dimBlock && !ctx.stack.has(str(raw, 2, "")) && ctx.depth < MAX_BLOCK_DEPTH) {
          const body = convertRecords(dimBlock.body, {
            ...ctx,
            depth: ctx.depth + 1,
            stack: new Set([...ctx.stack, str(raw, 2, "")]),
            insertLayer: layer,
            usedIds: undefined,
          });
          for (const e of body) entities.push(placeEntity(e, dimBlock.base, dimBlock.base, 1, 1, 0, (m) => warnings.push(m)));
          break;
        }
        warnings.push(`unsupported entity: ${raw.type}`);
        if (ctx.depth === 0) ctx.foreign?.push(raw);
        break;
      }
      // POLYLINE / VERTEX / SEQEND are handled in the legacy second pass below.
      default:
        if (!KNOWN_IGNORED.has(raw.type)) {
          warnings.push(`unsupported entity: ${raw.type}`);
          if (ctx.depth === 0) ctx.foreign?.push(raw);
        }
    }
    // Restore a Sketchor-written name, and the entity's own colour/linetype/
    // lineweight, onto the one entity this record produced (ELLIPSE/SPLINE/
    // INSERT can expand into several — none of these belong unambiguously to
    // just one of them, so all are dropped there, same as the name).
    if (entities.length === beforeCount + 1) {
      const handle = str(raw, 5, "");
      const target = entities[entities.length - 1];
      const x = parseEntityXdata(raw.pairs);
      if (x.name) target.name = x.name;
      if (x.fill) target.fill = x.fill;
      if (x.construction) target.construction = true;
      if (x.field && (target.type === "text" || target.type === "mtext")) target.text = x.field;
      if (x.drawOrder !== undefined) target.drawOrder = x.drawOrder;
      // X-08: the entity's own id comes back, so constraints/groups saved by id still resolve. A duplicate (an entity copied in another CAD app carries the same XDATA) keeps its fresh id.
      if (x.id && ctx.usedIds && !ctx.usedIds.has(x.id)) {
        ctx.usedIds.add(x.id);
        target.id = x.id;
      }
      // After the id is settled: hatch sources, groups and the draw-order table look entities up by handle.
      if (handle && ctx.handleToId && ctx.depth === 0) ctx.handleToId.set(handle.toUpperCase(), target.id);
      if (boundaryHandles) ctx.hatchSources?.set(target.id, boundaryHandles);
      applyOwnStyle(target, raw, !!ctx.definition && ctx.depth === 0);
      if (target.type === "dimension" && raw.pairs.some((p) => p.code === 1001 && p.value.trim().toUpperCase() === "ACAD")) ctx.dstyle?.set(target.id, raw.pairs);
      if (raw.type === "MULTILEADER" && target.type === "dimension") ctx.mleaders?.set(target.id, raw);
      if (calloutParts?.length) ctx.callouts?.set(target.id, calloutParts.map((e) => e.id));
    }
    if (calloutParts) entities.push(...calloutParts);
  }

  // Second pass for legacy POLYLINE/VERTEX sequences.
  stitchLegacyPolylines(raws, entities, ctx.insertLayer, !!ctx.definition && ctx.depth === 0);

  return entities;
}

/**
 * D-05: what a MULTILEADER with block content shows beside its lines: one insert with the attribute values, or, for an
 * anonymous block (or when blocks are being expanded), the block's parts. Undefined when its content is no block.
 */
function leaderBlockParts(raw: RawEntity, layer: string, ctx: ConvertContext): Entity[] | undefined {
  const content = ctx.calloutNames && mleaderBlockFromRecord(raw);
  if (!content) return undefined;
  const name = ctx.calloutNames!.blocks.get(content.block);
  if (!name) {
    ctx.warnings.push("a leader names a block the file does not have - it was opened without its content");
    return undefined;
  }
  const pairs: Pair[] = [[8, layer], [2, name], [10, content.at.x], [20, content.at.y], [41, content.scale.x], [42, content.scale.y], [50, (content.rotation * 180) / Math.PI]].map(([code, value]) => ({ code: code as number, value: String(value) }));
  const parts = convertRecords([{ type: "INSERT", pairs }], { ...ctx, usedIds: undefined, handleToId: undefined, foreign: undefined });
  const [first] = parts;
  if (parts.length === 1 && first.type === "insert") {
    for (const a of content.attribs) {
      const tag = ctx.calloutNames!.attdefs.get(a.handle);
      if (tag) first.attributes[tag] = attributeFromDxf(unescapeDxfText(a.value));
    }
    if (content.color) first.color = content.color;
  }
  return parts;
}

/**
 * The leaders of a Sketchor-written file get their content insert back under its own id and with what the record has no
 * place for (name, layer, dynamic values...); where it sits and what it says stays as the record has it now.
 */
function restoreCallouts(list: Entity[], saved: SketchorDocData["callouts"], callouts: Map<string, string[]>): void {
  if (!saved) return;
  const used = new Set(list.map((e) => e.id));
  for (const leader of list) {
    const x = saved[leader.id] as Partial<InsertEntity> | undefined;
    if (!x || leader.type !== "dimension" || !callouts.has(leader.id)) continue;
    const i = list.findIndex((e) => e.id === leader.contentInsert);
    const now = list[i];
    if (now?.type !== "insert" || typeof x.id !== "string" || typeof x.block !== "string" || used.has(x.id)) continue;
    const { space } = now as { space?: string };
    list[i] = { ...now, ...x, id: x.id, type: "insert", block: x.block, insert: now.insert, scale: now.scale, rotation: now.rotation, attributes: now.attributes, ...(space ? { space } : {}) } as InsertEntity;
    used.add(x.id);
    leader.contentInsert = x.id;
    callouts.set(leader.id, [x.id]);
  }
}

/** H-09: an associative HATCH follows its boundary objects only when every one of them came through, as an entity beside it. */
function linkHatchSources(list: readonly Entity[], hatchSources: ReadonlyMap<string, string[]>, handleToId: ReadonlyMap<string, string>): void {
  let present: Set<string> | null = null;
  for (const e of list) {
    const handles = e.type === "hatch" ? hatchSources.get(e.id) : undefined;
    if (!handles?.length || e.type !== "hatch") continue;
    present ??= new Set(list.map((x) => x.id));
    const ids = handles.map((h) => handleToId.get(h.toUpperCase()));
    if (!ids.every((x): x is string => !!x && present!.has(x))) continue;
    e.associative = true;
    e.sources = ids;
  }
}

export function parseDxf(text: string, options: DxfParseOptions = {}): DxfParseResult {
  return span("dxf.parse", () => parseDxfTimed(text, options));
}

function parseDxfTimed(text: string, options: DxfParseOptions = {}): DxfParseResult {
  const warnings: string[] = [];
  if (text.startsWith("AutoCAD Binary DXF")) {
    // X-11: a caller that decoded the bytes as text (one char per byte) can still be read; otherwise the bytes are gone.
    const bytes = new Uint8Array(text.length);
    let ok = true;
    for (let i = 0; i < text.length && ok; i++) {
      const c = text.charCodeAt(i);
      if (c > 255) ok = false;
      else bytes[i] = c;
    }
    if (ok) text = binaryDxfToText(bytes);
    else warnings.push("binary DXF arrived as text and could not be recovered — open it from its file bytes or re-save as ASCII DXF");
  }
  const allPairs = tokenize(text);
  const resolved = resolveUnits(allPairs);
  const insUnits = resolved.source === "none" ? (options.assumeUnits ?? 0) : resolved.code;
  const allRaws = collectRawEntities(allPairs);
  // L-07: records flagged `67 1` are paper space (a legacy POLYLINE's VERTEX/SEQEND records follow their parent).
  const raws: RawEntity[] = [];
  const paperRaws: RawEntity[] = [];
  let inPaper = false;
  for (const r of allRaws) {
    if (r.type !== "VERTEX" && r.type !== "SEQEND") inPaper = num(r, 67, 0) === 1;
    (inPaper ? paperRaws : raws).push(r);
  }
  const blocks = collectBlocks(allPairs);
  const keep = (options.blocks ?? "keep") === "keep";

  const hatchSources = new Map<string, string[]>();
  const handleToId = new Map<string, string>();
  const usedIds = new Set<string>();
  const foreignRaws: RawEntity[] = [];
  // B-26: AutoCAD dynamic blocks. The plan only needs the tables and objects to say which `*U` states are live; the specs are finished once the definitions (and their entity ids) exist.
  const dynPlan = keep ? planDynamicImport(collectSectionRecords(allPairs, "TABLES"), collectSectionRecords(allPairs, "OBJECTS"), MM_PER_INSUNIT[insUnits] || 1) : undefined;
  const bodyHandles = new Map<string, string>();
  // H-08: DRAWORDER as other programs (and the AC1032 writer) keep it.
  const sortents = readSortents(collectSectionRecords(allPairs, "OBJECTS"));
  const dstyle = new Map<string, RawEntity["pairs"]>();
  const mleaders = new Map<string, RawEntity>();
  const tables = new Map<string, TableSpec>();
  const tableStyles = new Map(collectSectionRecords(allPairs, "OBJECTS").filter((r) => r.type === "TABLESTYLE").map((r) => [str(r, 5, "").toUpperCase(), r] as const));
  const recordNames = (type: string) => new Map(collectSectionRecords(allPairs, "TABLES").filter((x) => x.type === type).map((x) => [str(x, 5, "").toUpperCase(), str(x, 2, "")] as const));
  const callouts = new Map<string, string[]>();
  const calloutNames = allPairs.some((p) => p.code === 0 && p.value.trim() === "MULTILEADER")
    ? { blocks: recordNames("BLOCK_RECORD"), attdefs: new Map([...blocks.values()].flatMap((b) => b.body.filter((x) => x.type === "ATTDEF").map((x) => [str(x, 5, "").toUpperCase(), str(x, 2, "")] as const))) }
    : undefined;
  const converted = convertRecords(raws, { tables, tableStyles, blocks, warnings, depth: 0, stack: new Set(), keep, hatchSources, handleToId, usedIds, foreign: foreignRaws, dynImport: dynPlan, dstyle, mleaders, calloutNames, callouts });
  linkHatchSources(converted, hatchSources, handleToId);
  const entities = scaleToMm(converted, insUnits);
  const paper = importPaperSpace(allPairs, paperRaws, blocks, { tables, tableStyles, blocks, warnings, depth: 0, stack: new Set(), keep, hatchSources, handleToId, usedIds, dynImport: dynPlan, dstyle, mleaders, calloutNames, callouts }, insUnits, sheetInDrawingUnits(allPairs));
  linkHatchSources(paper.entities, hatchSources, handleToId);
  /** X-09: what the anonymous block an unmodelled record names draws, in mm. */
  const foreignBody = (raw: RawEntity, units: number): ForeignRecord["body"] => {
    const name = str(raw, 2, "");
    const def = /DIMENSION$/.test(raw.type) && name.startsWith("*") ? blocks.get(name) : undefined;
    if (!def) return undefined;
    const u = MM_PER_INSUNIT[units] || 1;
    const drawn = convertRecords(def.body, { blocks, warnings: [], depth: 1, stack: new Set([name]), keep: false }).map((e) => (u === 1 ? e : scaleImported(e, u)));
    const good = drawn.filter((e) => saneNumbers(e));
    return good.length > 0 ? { basePoint: { x: def.base.x * u, y: def.base.y * u }, entities: good } : undefined;
  };
  const blockDefs = keep ? buildBlockDefinitions(blocks, { tables, tableStyles, blocks, warnings, depth: 0, stack: new Set(), keep, handleToId: bodyHandles, sortents, dynImport: dynPlan, calloutNames }, insUnits, allPairs, foreignBody) : [];
  for (const [name, spec] of tables) blockDefs.push(tableBlock(name, scaleTable(spec, MM_PER_INSUNIT[insUnits] || 1)));
  if (dynPlan) {
    for (const [name, spec] of dynPlan.specs(bodyHandles)) {
      const d = blockDefs.find((x) => x.name === name);
      if (d) d.dynamic = spec;
    }
    warnings.push(...dynPlan.warnings);
  }
  const objects = collectSectionRecords(allPairs, "OBJECTS");
  const objectNames = dictionaryNames(objects);
  const saved = readSketchorData(objects, objectNames, warnings);
  // Before the groups and dimensions are matched up by id.
  restoreCallouts(entities, saved?.callouts, callouts);
  restoreCallouts(paper.entities, saved?.callouts, callouts);
  const sketchor = { data: saved, groups: readGroups(objects, objectNames, saved, handleToId, new Set([...entities, ...paper.entities].map((e) => e.id))) };
  // D-05: a leader and its block, one object in the program that wrote them, stay together.
  const grouped = new Set(sketchor.groups.flatMap((g) => g.members));
  for (const [leader, parts] of callouts) {
    if (saved?.dims?.[leader] || [leader, ...parts].some((id) => grouped.has(id))) continue;
    sketchor.groups.push({ id: newGroupId(), name: "Callout", members: [leader, ...parts] });
  }
  if (sketchor.data?.blocks) {
    for (const d of blockDefs) {
      const x = sketchor.data.blocks[d.name];
      if (!x) continue;
      if (x.explodable !== undefined) d.explodable = x.explodable;
      if (x.scaleUniformly !== undefined) d.scaleUniformly = x.scaleUniformly;
      if (x.description) d.description = x.description;
      if (x.units !== undefined) d.units = x.units;
      if (x.dynamic !== undefined) d.dynamic = x.dynamic;
      if (x.constraints) d.constraints = x.constraints;
      restoreAnnotative(d.entities, x);
      restoreImages(d.entities, x.images, sketchor.data.pictures);
      if (x.table && typeof x.table === "object") {
        const t = tableOf({ ...d, table: x.table as TableSpec });
        if (t) d.table = t;
      }
    }
  }

  // D-10: a Sketchor-written file restores each dimension's exact fields (associations, driving value, overrides) and the full style records.
  if (sketchor.data?.dims) {
    const present = new Set([...entities, ...paper.entities].map((e) => e.id));
    for (const e of [...entities, ...paper.entities]) {
      const x = e.type === "dimension" ? sketchor.data.dims[e.id] : undefined;
      if (!x) continue;
      // A leader's record also fills fields from the file's own numbers (text height, hookline, ...); the exact record is the whole truth, so those start empty.
      if (e.type === "dimension" && e.kind === "leader") {
        delete e.overrides;
        delete e.landing;
        delete e.textWidth;
        delete e.leaderSpline;
        delete e.branches;
        delete e.textOverride;
        delete e.style;
      }
      if (e.type === "dimension" && !("angle" in x)) delete e.angle;
      const content = e.type === "dimension" ? e.contentInsert : undefined;
      Object.assign(e, x);
      if (e.type === "dimension") {
        if (content) e.contentInsert = content;
        else if (e.contentInsert && !present.has(e.contentInsert)) delete e.contentInsert;
      }
    }
  }
  const styleTables = collectSectionRecords(allPairs, "TABLES");
  const namesOf = (type: string) => new Map(styleTables.filter((r) => r.type === type).map((r) => [str(r, 5, "").toUpperCase(), str(r, 2, "")] as const));
  const blockRecords = namesOf("BLOCK_RECORD");
  const fontNames = namesOf("STYLE");
  /** What a dimension variable points at by handle: DIMTXSTY a text style, the others an arrow block. */
  const dimVarName = (code: number, handle: string) => (code === 340 ? fontNames : blockRecords).get(handle);
  const dimStyles = collectDimStyles(allPairs, MM_PER_INSUNIT[insUnits] || 1, dimVarName);
  for (const exact of sketchor.data?.dimStyles ?? []) {
    const i = dimStyles.findIndex((r) => r.name === exact.name);
    if (i >= 0) dimStyles[i] = exact;
    else dimStyles.push(exact);
  }
  // D-10: another program's per-dimension overrides, and sizes in the units of the space they sit in. A Sketchor record for the dimension is the exact truth and wins.
  const foreignDims = [...entities, ...paper.entities].filter((e): e is DimensionEntity => e.type === "dimension" && !sketchor.data?.dims?.[e.id]);
  // D-05: MLEADERSTYLEs as style records: those a MULTILEADER uses, and any other the author made. A Sketchor-written file's
  // own (made from a style that is here already) add nothing.
  const leaderStyles = leaderStylesFromDxf(collectSectionRecords(allPairs, "OBJECTS"), MM_PER_INSUNIT[insUnits] || 1, (h) => blockRecords.get(h), (h) => fontNames.get(h));
  const leaderStyleUsed = new Map<string, string>();
  for (const e of foreignDims) {
    const handle = mleaders.has(e.id) ? mleaderStyleHandle(mleaders.get(e.id)!) : "";
    const rec = leaderStyles.get(handle);
    if (rec) leaderStyleUsed.set(handle, (e.style = adoptLeaderStyle(dimStyles, rec)));
  }
  for (const [handle, rec] of leaderStyles) {
    if (leaderStyleUsed.has(handle) || /^(standard|annotative)$/i.test(rec.name)) continue;
    if (sketchor.data && dimStyles.some((r) => r.name === rec.name || leaderStyleName(r) === rec.name)) continue;
    adoptLeaderStyle(dimStyles, rec);
  }
  for (const e of foreignDims) {
    const raw = dstyle.get(e.id);
    const over = raw ? readDstyleXdata(raw, dimVarName) : [];
    const base = dimStyles.find((r) => r.name === (e.style || "Standard"));
    applyForeignDimStyle(e, base, over, MM_PER_INSUNIT[insUnits] || 1, paper.dimUnits.get(e.id));
    const ml = mleaders.get(e.id);
    if (e.kind === "leader" && !ml) {
      // DIMLDRBLK heads leaders only, while a style's leader arrow here is on radial dimensions too: it stays with the leader.
      const style = styleTables.find((r) => r.type === "DIMSTYLE" && str(r, 2, "") === (e.style || "Standard"));
      const head = [...over, ...handlesToNames(style?.pairs ?? [], dimVarName)].find((p) => p.code === LEADER_ARROW);
      // Left out it is the closed filled arrow; R12 (no subclass markers) had no such variable.
      const kind = head ? arrowKindOf(head.value) : style?.pairs.some((p) => p.code === 100) ? "closed" : undefined;
      const st = dimStyleOf(base, e.overrides);
      if (kind && kind !== (st.leaderArrow || (st.arrowBlock ? "" : st.arrow))) e.overrides = { ...e.overrides, leaderArrow: kind };
    }
    if (!ml || !e.style || !leaderExtras(base)) continue;
    // The record states every value it is drawn with; only those that differ from the style are the leader's own.
    const st = dimStyleOf(base);
    const own: Partial<DimStyle> = { ...e.overrides };
    for (const key of ["textHeight", "arrowSize"] as const) if (own[key] !== undefined && Math.abs(own[key]! - st[key]) <= 1e-5 * st[key]) delete own[key];
    const arrow = arrowKindOf(blockRecords.get(mleaderArrowHandle(ml))) ?? "closed";
    if (arrow !== (st.leaderArrow || st.arrow)) own.leaderArrow = arrow;
    if (Object.keys(own).length > 0) e.overrides = own;
    else delete e.overrides;
  }
  settleArrowBlocks(blockDefs, dimStyles, [...entities, ...paper.entities], MM_PER_INSUNIT[insUnits] || 1, !!sketchor.data);
  // X-08: an associative hatch gets its boundary back when every boundary entity is still in the file.
  if (sketchor.data?.hatches) {
    const present = new Set([...entities, ...paper.entities].map((e) => e.id));
    for (const e of [...entities, ...paper.entities]) {
      const sources = e.type === "hatch" ? sketchor.data.hatches[e.id] : undefined;
      if (e.type === "hatch" && Array.isArray(sources) && sources.length && sources.every((s) => present.has(s))) {
        e.associative = true;
        e.sources = [...sources];
      }
    }
  }
  restoreImages(entities, sketchor.data?.images, sketchor.data?.pictures);
  restoreImages(paper.entities, sketchor.data?.images, sketchor.data?.pictures);
  // SK-14: the formulas behind a curve.
  if (sketchor.data?.equations) {
    for (const e of entities) {
      const q = e.type === "spline" ? sketchor.data.equations[e.id] : undefined;
      if (e.type === "spline" && q && [q.x, q.y, q.from, q.to].every((s) => typeof s === "string") && Number.isInteger(q.samples)) e.equation = { x: q.x, y: q.y, from: q.from, to: q.to, samples: q.samples };
    }
  }
  // D-08: annotative flags by entity id.
  restoreAnnotative(entities, sketchor.data);
  // L-07: a Sketchor-written file restores each layout record and viewport exactly (plot style, attributes, overrides, mm-precise numbers).
  for (const exact of sketchor.data?.layouts ?? []) {
    const i = paper.layouts.findIndex((l) => l.name === exact.name);
    if (i >= 0) paper.layouts[i] = normalizeLayout(exact);
  }
  if (sketchor.data?.viewports) {
    for (const e of paper.entities) {
      const x = e.type === "viewport" ? sketchor.data.viewports[e.id] : undefined;
      if (x) Object.assign(e, x);
    }
  }

  // A damaged file must not put a shape with no real position in the drawing: it breaks zoom-to-fit and every export.
  let unusable = 0;
  const usable = (list: Entity[]): Entity[] => {
    const kept = list.filter((e) => saneNumbers(e));
    unusable += list.length - kept.length;
    return kept;
  };
  const layers = collectLayers(allPairs);
  fillByLayer([...entities, ...paper.entities, ...blockDefs.flatMap((d) => d.entities)], layers);
  const sane = usable(entities);
  const sanePaper = usable(paper.entities);
  const saneBlocks = blockDefs.map((d) => (d.entities.every((e) => saneNumbers(e)) ? d : { ...d, entities: usable(d.entities) }));
  if (unusable) warnings.push(`${unusable} damaged ${unusable === 1 ? "shape" : "shapes"} with impossible coordinates skipped`);

  // What is left behind without a shape going missing (dxfLosses.ts).
  const omitted: string[] = [];
  const foreignObjects = keepForeignObjects(allPairs, omitted);
  if (omitted.length > 0) warnings.push(`data another program keeps in the file was left out: ${listNames(omitted)}`);
  const unread = new Set<RawEntity>([...foreignRaws, ...paper.foreign.flatMap((f) => f.raws)]);
  const drawn = [...allRaws, ...[...blocks.values()].flatMap((b) => b.body)].filter((r) => !unread.has(r) && (SUPPORTED_TYPES.has(r.type) || r.type === "POLYLINE"));
  const apps = appsWithXdata(drawn);
  if (apps.length > 0) warnings.push(`data other programs attached to shapes is not kept: ${listNames(apps)}`);
  const faded = transparentLayers(collectSectionRecords(allPairs, "TABLES"));
  if (faded.length > 0) warnings.push(`see-through layers are shown opaque: ${listNames(faded)}`);
  if (hasHeights([...drawn, ...allRaws.filter((r) => r.type === "VERTEX")])) warnings.push("the drawing has heights (Z) - it is shown flat, and saving it writes every height as zero");
  for (const x of externalReferences(collectSectionRecords(allPairs, "BLOCKS"))) warnings.push(`an external reference is not loaded: '${x.name}' (${x.path})`);

  return {
    entities: sortByDrawOrderTable(sane, handleToId, sortents),
    blocks: saneBlocks,
    dimStyles: dimStyles.filter((r) => !(r.name === "Standard" && Object.keys(r).length === 1)),
    warnings: dedupe(warnings),
    report: buildImportReport(allRaws, new Set([...foreignRaws, ...paper.foreign.flatMap((f) => f.raws)].map((r) => r.type))),
    insUnits,
    unitSource: resolved.source,
    textStyles: collectTextStyles(allPairs, MM_PER_INSUNIT[insUnits] || 1),
    linetypes: collectLinetypes(allPairs, MM_PER_INSUNIT[insUnits] || 1),
    layers,
    foreign: [
      ...keepForeign(foreignRaws, allPairs, insUnits, foreignBody),
      ...paper.foreign.flatMap((f, i) => keepForeign(f.raws, allPairs, f.units, foreignBody, `foreign-p${i + 1}`).map((r) => ({ ...r, space: f.space }))),
      ...foreignObjects,
    ],
    groups: sketchor.groups,
    constraints: sketchor.data?.constraints ?? [],
    params: sketchor.data?.params ?? [],
    ...(sketchor.data?.configurations ? { configurations: sketchor.data.configurations } : {}),
    ...(sketchor.data?.patterns ? { patterns: sketchor.data.patterns } : {}),
    ...(sketchor.data?.features ? { features: sanitizeRecords(sketchor.data.features) } : {}),
    ...(sketchor.data?.sketches ? { sketches: sanitizeRecords(sketchor.data.sketches) } : {}),
    layouts: paper.layouts,
    // Each sheet has its own order.
    paperEntities: [...new Set(sanePaper.map((e) => spaceOf(e)))].flatMap((sheet) => sortByDrawOrderTable(sanePaper.filter((e) => spaceOf(e) === sheet), handleToId, sortents)),
    ...sheetSetOf(allPairs, sketchor.data),
    ...colorNamesOf(allPairs),
    ...(sketchor.data?.annotation ? { annotation: sketchor.data.annotation } : {}),
  };
}

/**
 * D-03: the blocks dimension arrows are drawn from. AutoCAD's standard ones are arrow kinds here, not blocks of the
 * drawing (unless something places one); a block of the drawing's own is measured in arrow sizes, not in file units
 * (`k` mm), so it gets its numbers back - and one that is also placed as an insert, which has a size in mm, is no arrow (in a file of ours, `own`, the style says so itself).
 */
function settleArrowBlocks(blocks: BlockDefinition[], styles: TableRecord[], entities: readonly Entity[], k: number, own: boolean): void {
  const all = [...entities, ...blocks.flatMap((b) => b.entities)];
  const placed = new Set(all.flatMap((e) => (e.type === "insert" ? [e.block] : [])));
  for (let i = blocks.length - 1; i >= 0; i--) if (blocks[i].name.startsWith("_") && arrowKindOf(blocks[i].name) && !placed.has(blocks[i].name)) blocks.splice(i, 1);
  if (k === 1) return;
  const dims = all.filter((e): e is DimensionEntity => e.type === "dimension");
  const holders = [...styles, ...styles.flatMap((r) => Object.values((r.children as object | undefined) ?? {})), ...dims.map((e) => e.overrides)] as ({ arrowBlock?: string } | undefined)[];
  const heads = arrowOnlyBlocks(holders.flatMap((h) => h?.arrowBlock || []), blocks, entities);
  blocks.forEach((b, i) => {
    if (heads.has(b.name)) blocks[i] = scaleBlockDefinition(b, 1 / k);
  });
  if (!own) for (const h of holders) if (h?.arrowBlock && !heads.has(h.arrowBlock)) delete h.arrowBlock;
}

/** X-04: a solid hatch without a colour of its own shows its layer's (the fill keeps its colour in its paint). */
function fillByLayer(list: readonly Entity[], layers: readonly LayerRecord[]): void {
  const colorOf = new Map(layers.map((l) => [l.name, l.color] as const));
  for (const e of list) {
    if (e.type !== "hatch" || e.paint.kind !== "solid" || e.color !== undefined || e.paint.color !== UNSET_HATCH_COLOR) continue;
    const color = colorOf.get(layerOf(e));
    if (color) e.paint = { kind: "solid", color };
  }
}

/** X-04: colour-book names (group 430 beside the 420 true colour) of layers and entities, by colour. */
function colorNamesOf(pairs: Pair[]): { colorNames?: Record<string, string> } {
  const names = new Map<string, string>();
  let drawing = false;
  let rgb = NaN;
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    if (p.code === 0) {
      rgb = NaN;
      if (p.value.trim() === "SECTION") drawing = /^(TABLES|BLOCKS|ENTITIES)$/.test(pairs[i + 1]?.value.trim() ?? "");
    } else if (!drawing) continue;
    else if (p.code === 420) rgb = parseInt(p.value, 10);
    else if (p.code === 430 && rgb >= 0 && p.value.trim()) {
      const hex = `#${(rgb & 0xffffff).toString(16).padStart(6, "0")}`;
      if (!names.has(hex)) names.set(hex, p.value.trim());
    }
  }
  return names.size > 0 ? { colorNames: Object.fromEntries(names) } : {};
}

/** Every number in an entity is finite and small enough that arithmetic on it stays finite. */
function saneNumbers(value: unknown, depth = 0): boolean {
  if (typeof value === "number") return Math.abs(value) < 1e12; // false for NaN too
  if (!value || typeof value !== "object" || depth > 8) return true;
  return Object.values(value).every((v) => saneNumbers(v, depth + 1));
}

/** X-09: other applications' root-dictionary data (XRECORD / DICTIONARY trees) as `foreign` records with `objects`. */
function keepForeignObjects(pairs: Pair[], omitted: string[]): ForeignRecord[] {
  return collectForeignObjects(collectSectionRecords(pairs, "OBJECTS"), [SKETCHOR_DICT_KEY], omitted).map((objects, i) => ({
    name: `foreign-obj-${i + 1}`,
    type: "OBJECTS",
    layer: "0",
    pairs: [],
    units: 0,
    objects,
  }));
}

/** X-09: raw unsupported records (+ their CLASSES entries) as `foreign` table records. */
function keepForeign(raws: RawEntity[], pairs: Pair[], insUnits: number, bodyOf: (raw: RawEntity, units: number) => ForeignRecord["body"] = () => undefined, prefix = "foreign"): ForeignRecord[] {
  if (raws.length === 0) return [];
  const classes = new Map<string, [number, string][]>();
  for (const c of collectSectionRecords(pairs, "CLASSES")) {
    if (c.type === "CLASS") classes.set(str(c, 1, "").toUpperCase(), c.pairs.map((p) => [p.code, p.value] as [number, string]));
  }
  const withClass = new Set<string>();
  // Only well-formed record names: a corrupt file's misaligned groups must not be written back as "0 \`10".
  const valid = raws.filter((r) => /^(?=.*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_$]*$/.test(r.type));
  return valid.slice(0, 50000).map((raw, i) => {
    const rec: ForeignRecord = {
      name: `${prefix}-${i + 1}`,
      type: raw.type,
      layer: str(raw, 8, "0") || "0",
      pairs: raw.pairs.map((p) => [p.code, p.value] as [number, string]),
      units: insUnits,
    };
    const body = bodyOf(raw, insUnits);
    if (body) rec.body = body;
    const cls = classes.get(raw.type.toUpperCase());
    if (cls && !withClass.has(raw.type)) {
      withClass.add(raw.type);
      rec.cls = cls;
    }
    return rec;
  });
}

/**
 * OBJECTS section: the SKETCHOR_DATA XRECORD (X-08) and GROUP objects (X-05).
 * Exact groups from the XRECORD win (they keep ids and nesting); otherwise
 * each non-anonymous DXF GROUP with 2+ importable members becomes a group.
 * Members are checked against `entityIds`, so a group never names a ghost.
 */

/** The value of the last `code` pair (LAYOUT objects repeat group 1/330: plot settings first, the layout itself after). */
function lastStr(raw: RawEntity, code: number, fallback = ""): string {
  for (let i = raw.pairs.length - 1; i >= 0; i--) if (raw.pairs[i].code === code) return raw.pairs[i].value.trim();
  return fallback;
}

/**
 * L-07: LAYOUT objects -> layout records, and the paper-space records of each (ENTITIES `67 1` for the layout that owns
 * `*Paper_Space`, the `*Paper_Space<n>` BLOCKS bodies for the rest) -> entities with `space` set, VIEWPORTs -> viewport entities.
 * Paper numbers are in the layout's plot units (group 72) and come out in mm; a viewport's model numbers use the file's units.
 * `drawingUnitPaper`: a file from Sketchor's older writer, which put the sheet itself in the file's units.
 */
function importPaperSpace(
  pairs: Pair[],
  paperRaws: RawEntity[],
  blocks: Map<string, BlockDef>,
  ctx: ConvertContext,
  insUnits: number,
  drawingUnitPaper: boolean,
): { layouts: LayoutRecord[]; entities: Entity[]; dimUnits: Map<string, number>; foreign: { space: string; units: number; raws: RawEntity[] }[] } {
  const modelK = MM_PER_INSUNIT[insUnits] || 1;
  const tables = collectSectionRecords(pairs, "TABLES");
  const recordName = new Map<string, string>();
  const layerName = new Map<string, string>();
  for (const r of tables) {
    if (r.type === "BLOCK_RECORD") recordName.set(str(r, 5, "").toUpperCase(), str(r, 2, ""));
    else if (r.type === "LAYER") layerName.set(str(r, 5, "").toUpperCase(), str(r, 2, ""));
  }
  type Info = { name: string; tab: number; source: string | null; raw: RawEntity };
  const infos: Info[] = [];
  for (const r of collectSectionRecords(pairs, "OBJECTS")) {
    if (r.type !== "LAYOUT") continue;
    const name = lastStr(r, 1, "");
    const tab = num(r, 71, 0);
    if (!name || name.toLowerCase() === "model" || tab === 0) continue;
    infos.push({ name, tab, source: recordName.get(lastStr(r, 330, "").toUpperCase()) ?? null, raw: r });
  }
  infos.sort((a, b) => a.tab - b.tab);
  if (infos.length === 0 && paperRaws.length === 0) return { layouts: [], entities: [], dimUnits: new Map(), foreign: [] };
  if (infos.length === 0) infos.push({ name: "Layout1", tab: 1, source: "*Paper_Space", raw: { type: "LAYOUT", pairs: [] } });

  const layouts: LayoutRecord[] = [];
  const entities: Entity[] = [];
  /** X-09: what is on each sheet that Sketchor has no entity for, with the sheet's unit. */
  const foreign: { space: string; units: number; raws: RawEntity[] }[] = [];
  /** mm per unit of the sheet a dimension sits on, by entity id. */
  const dimUnits = new Map<string, number>();
  const taken = new Set<string>();
  const sourceOf = (info: Info, index: number): RawEntity[] => (info.source && info.source.toLowerCase() !== "*paper_space" ? (blocks.get(info.source)?.body ?? []) : index === 0 || info.source ? paperRaws : []);
  // The placeholder LAYOUT every AC1032 file carries (no paper size, nothing on it) is not a sheet.
  const real = infos.filter((info, index) => sourceOf(info, index).length > 0 || num(info.raw, 44, 0) > 0 || info.raw.pairs.length === 0);
  real.forEach((info, index) => {
    let name = info.name;
    for (let i = 2; taken.has(name); i++) name = `${info.name} (${i})`;
    taken.add(name);
    const inch = num(info.raw, 72, 1) === 0;
    const kp = inch ? 25.4 : 1; // PLOTSETTINGS numbers
    const ke = drawingUnitPaper ? modelK : kp; // what is drawn on the sheet
    const rotated = num(info.raw, 73, 0) % 2 === 1;
    let w = num(info.raw, 44, 0);
    let h = num(info.raw, 45, 0);
    if (!(w > 0 && h > 0)) {
      w = 297;
      h = 210;
    } else if (rotated) [w, h] = [h, w];
    const base = newLayout(name);
    const flags = num(info.raw, 70, 0);
    const sheetStyle = str(info.raw, 7, "").toLowerCase();
    const size = paperKeyFor(w, h);
    const portrait = h > w;
    const layout: LayoutRecord = {
      ...base,
      paper: {
        size,
        w: inch ? w / 25.4 : w,
        h: inch ? h / 25.4 : h,
        units: inch ? "in" : "mm",
        orientation: portrait ? "portrait" : "landscape",
      },
      margins: {
        left: num(info.raw, 40, 0) / kp,
        bottom: num(info.raw, 41, 0) / kp,
        right: num(info.raw, 42, 0) / kp,
        top: num(info.raw, 43, 0) / kp,
      },
      plotSettings: {
        scaleLineweights: (flags & 64) !== 0,
        plotStyle: sheetStyle.includes("mono") ? "monochrome" : sheetStyle.includes("gray") ? "grayscale" : "as displayed",
        center: (flags & 4) !== 0,
        plotArea: num(info.raw, 74, 5) === 1 ? "extents" : "layout",
      },
    };
    if (info.raw.pairs.length === 0) layout.margins = { ...base.margins };
    layouts.push(layout);

    const source = sourceOf(info, infos.indexOf(info));
    // A clipped VIEWPORT names a polyline (340) as its window: that record is the window, not a drawing entity.
    const clipHandles = new Set(source.filter((r) => r.type === "VIEWPORT").map((r) => str(r, 340, "").toUpperCase()).filter(Boolean));
    const clipRaw = new Map<string, RawEntity>();
    const content: RawEntity[] = [];
    for (const r of source) {
      const handle = str(r, 5, "").toUpperCase();
      if (r.type === "VIEWPORT") continue;
      if (handle && clipHandles.has(handle)) clipRaw.set(handle, r);
      else content.push(r);
    }
    const unread: RawEntity[] = [];
    const converted = convertRecords(content, { ...ctx, foreign: unread });
    if (unread.length > 0) foreign.push({ space: name, units: drawingUnitPaper ? insUnits : inch ? 1 : 4, raws: unread });
    for (const raw of converted) {
      let e = ke === 1 ? raw : scaleImported(raw, ke);
      // The definition was scaled by the model's factor and the placement by the sheet's: the insert's scale carries the difference.
      const k = ke / modelK;
      if (e.type === "insert" && Math.abs(k - 1) > 1e-12) e = { ...e, scale: { x: e.scale.x * k, y: e.scale.y * k } };
      if (e.type === "dimension") dimUnits.set(e.id, ke);
      entities.push({ ...e, space: name } as Entity);
    }
    for (const r of source) {
      if (r.type !== "VIEWPORT") continue;
      const id = num(r, 69, 0);
      if (id === 1) continue; // the sheet's own overall viewport
      const vp = viewportFromRaw(r, ke, modelK, layerName, clipRaw, ctx, name);
      if (vp) entities.push(vp);
    }
  });
  return { layouts, entities, dimUnits, foreign };
}

/** One VIEWPORT record -> a viewport entity in mm (paper numbers x `kp`, model numbers x `modelK`); null when it has no usable size. */
function viewportFromRaw(raw: RawEntity, kp: number, modelK: number, layerName: Map<string, string>, clipRaw: Map<string, RawEntity>, ctx: ConvertContext, space: string): Entity | null {
  const width = num(raw, 40, 0) * kp;
  const height = num(raw, 41, 0) * kp;
  const viewHeight = num(raw, 45, 0) * modelK;
  if (!(width > 0 && height > 0 && viewHeight > 0)) return null;
  const flags = num(raw, 90, 0);
  const frozen = raw.pairs.filter((p) => p.code === 331).map((p) => layerName.get(p.value.trim().toUpperCase())).filter((x): x is string => !!x);
  const layer = str(raw, 8, "0") || "0";
  // The view centre (12) is measured from the target (17) in the twisted view's axes (L-07).
  const degrees = num(raw, 51, 0) % 360;
  const twist = Math.abs(degrees) > 1e-6 && Math.abs(Math.abs(degrees) - 360) > 1e-6 ? (degrees * Math.PI) / 180 : 0;
  const inView = { x: num(raw, 12), y: num(raw, 22) };
  const at = twist ? rotatePoint(inView, ORIGIN, -twist) : inView;
  const [dx, dy, dz] = [num(raw, 16, 0), num(raw, 26, 0), num(raw, 36, 1)];
  if (Math.hypot(dx, dy) > 1e-6 * Math.abs(dz) || dz < 0) ctx.warnings.push(`a viewport on sheet '${space}' looks at the model from the side - it is shown from above`);
  const e: ViewportEntity = {
    id: newEntityId(),
    type: "viewport",
    ...(layer !== "0" ? { layer } : {}),
    space,
    center: { x: num(raw, 10) * kp, y: num(raw, 20) * kp },
    width,
    height,
    viewCenter: { x: (at.x + num(raw, 17, 0)) * modelK, y: (at.y + num(raw, 27, 0)) * modelK },
    scale: height / viewHeight,
    ...(twist ? { twist } : {}),
    ...(flags & 16384 ? { locked: true } : {}),
    ...(frozen.length ? { frozenLayers: [...new Set(frozen)] } : {}),
  };
  const clip = clipRaw.get(str(raw, 340, "").toUpperCase());
  if (clip && (clip.type === "LWPOLYLINE" || clip.type === "POLYLINE")) {
    const pts = lwpolylineVertices(clip).map((v) => ({ x: v.x * kp, y: v.y * kp }));
    if (pts.length >= 3) e.clip = pts;
  }
  const x = parseEntityXdata(raw.pairs);
  if (x.name) e.name = x.name;
  if (x.id && ctx.usedIds && !ctx.usedIds.has(x.id)) {
    ctx.usedIds.add(x.id);
    e.id = x.id;
  }
  const color = rawColor(raw);
  if (color) e.color = color;
  const handle = str(raw, 5, "");
  if (handle && ctx.handleToId) ctx.handleToId.set(handle.toUpperCase(), e.id);
  return e;
}

/** The SKETCHOR_DATA record of the OBJECTS section (X-08), if the file has a readable one. */
function readSketchorData(objs: readonly RawEntity[], nameOf: ReadonlyMap<string, string>, warnings: string[]): SketchorDocData | null {
  let data: SketchorDocData | null = null;
  for (const r of objs) {
    if (r.type !== "XRECORD" || nameOf.get(str(r, 5, "").toUpperCase()) !== SKETCHOR_DICT_KEY) continue;
    data = decodeDocData(r.pairs.filter((p) => p.code === 1).map((p) => p.value));
    if (!data) warnings.push("the SKETCHOR data record is unreadable — groups and constraints were not restored");
  }
  return data;
}

/** Object handle -> the key a DICTIONARY files it under. */
function dictionaryNames(objs: readonly RawEntity[]): Map<string, string> {
  const nameOf = new Map<string, string>();
  for (const r of objs) {
    if (r.type !== "DICTIONARY") continue;
    for (let i = 0; i < r.pairs.length - 1; i++) {
      if (r.pairs[i].code === 3 && r.pairs[i + 1].code === 350) nameOf.set(r.pairs[i + 1].value.trim().toUpperCase(), r.pairs[i].value);
    }
  }
  return nameOf;
}

/** L-07: written by Sketchor before paper space moved to plot units, so the sheet's numbers are in the file's units. */
function sheetInDrawingUnits(pairs: Pair[]): boolean {
  const objs = collectSectionRecords(pairs, "OBJECTS");
  const data = readSketchorData(objs, dictionaryNames(objs), []);
  return !!data?.layouts && data.paperUnits !== "plot";
}

function readGroups(
  objs: readonly RawEntity[],
  nameOf: ReadonlyMap<string, string>,
  data: SketchorDocData | null,
  handleToId: Map<string, string>,
  entityIds: Set<string>,
): Group[] {
  if (data?.groups) {
    const groups = data.groups
      .map((g) => ({ ...g, members: g.members.filter((m) => entityIds.has(m) || data!.groups!.some((o) => o.id === m)) }))
      .filter((g) => g.members.length > 0);
    return groups;
  }
  const groups: Group[] = [];
  for (const r of objs) {
    if (r.type !== "GROUP" || (num(r, 70, 0) & 1) === 1) continue;
    const ids = r.pairs.filter((p) => p.code === 340).map((p) => handleToId.get(p.value.trim().toUpperCase())).filter((x): x is string => !!x);
    const unique = [...new Set(ids)];
    if (unique.length < 2) continue;
    groups.push({ id: newGroupId(), name: nameOf.get(str(r, 5, "").toUpperCase()) || str(r, 300, "") || "Group", members: unique });
  }
  return groups;
}

/** Named (non-`*`) BLOCKs → definitions in mm: ATTDEFs become attribute defs, nested INSERTs stay inserts, self-nesting is cut with a warning. */
function buildBlockDefinitions(blocks: Map<string, BlockDef>, ctx: ConvertContext, insUnits: number, pairs: Pair[] = [], bodyOf?: (raw: RawEntity, units: number) => ForeignRecord["body"]): BlockDefinition[] {
  const k = MM_PER_INSUNIT[insUnits] || 1;
  const defs = new Map<string, BlockDefinition>();
  for (const [name, raw] of blocks) {
    if (name.startsWith("*")) continue;
    const attributeDefs: AttributeDef[] = raw.body
      .filter((r) => r.type === "ATTDEF")
      .map((r) => {
        const flags = num(r, 70, 0);
        const prompt = str(r, 3, "");
        const def = attributeFromDxf(unescapeDxfText(str(r, 1, "")));
        return {
          tag: str(r, 2, ""),
          at: { x: num(r, 10) * k, y: num(r, 20) * k },
          height: (num(r, 40, 2.5) || 2.5) * k,
          rotation: (num(r, 50, 0) * Math.PI) / 180,
          ...(prompt ? { prompt } : {}),
          ...(def ? { default: def } : {}),
          ...(str(r, 7, "") && str(r, 7, "").toLowerCase() !== "standard" ? { textStyle: str(r, 7, "") } : {}),
          flags: { invisible: (flags & 1) !== 0, constant: (flags & 2) !== 0, verify: (flags & 4) !== 0, preset: (flags & 8) !== 0, ...(def.includes("\n") ? { multiline: true } : {}) },
        } satisfies AttributeDef;
      })
      .filter((a) => a.tag !== "");
    const body = raw.body.filter((r) => r.type !== "ATTDEF");
    const unknown: RawEntity[] = [];
    const hatchSources = new Map<string, string[]>();
    const handles = new Map<string, string>();
    // Ids inside a definition are local to it; its constraints, dynamic actions and annotative flags name them.
    const read = convertRecords(body, { ...ctx, stack: new Set([name]), depth: 0, foreign: unknown, usedIds: new Set(), definition: true, hatchSources, handleToId: handles }).map((e) => (k === 1 ? e : scaleImported(e, k)));
    linkHatchSources(read, hatchSources, handles);
    const entities = sortByDrawOrderTable(read, handles, ctx.sortents ?? new Map());
    for (const [h, id] of handles) ctx.handleToId?.set(h, id);
    const foreign = keepForeign(unknown, pairs, insUnits, bodyOf);
    defs.set(name, {
      name,
      basePoint: { x: raw.base.x * k, y: raw.base.y * k },
      entities,
      attributeDefs,
      explodable: true,
      scaleUniformly: false,
      ...(foreign.length > 0 ? { foreign } : {}),
    });
  }
  // A cyclic or absurdly deep nesting would make the evaluator draw nothing for it: drop the nested references and say so.
  const host = { getRecord: (_t: string, n: string) => defs.get(n), tablesRevision: 0 };
  for (const [name, def] of defs) {
    if (blockWouldCycle(host, name, def.entities)) {
      ctx.warnings.push(`block '${name}' nests itself — its nested block references were dropped`);
      defs.set(name, { ...def, entities: def.entities.filter((e) => e.type !== "insert") });
    }
  }
  return [...defs.values()];
}

const SUPPORTED_TYPES = new Set([
  "LINE",
  "CIRCLE",
  "ARC",
  "ELLIPSE",
  "LWPOLYLINE",
  "SPLINE",
  "TEXT",
  "MTEXT",
  "POLYLINE",
  "POINT",
  "INSERT",
  "SOLID",
  "TRACE",
  "3DFACE",
  "LEADER",
  "MULTILEADER",
  "HATCH",
]);

/** Types that come in only when their record makes sense; one that did not lists the type as skipped. */
const SOMETIMES_READ = new Set(["DIMENSION", "TOLERANCE", "ACAD_TABLE"]);

/** Tallies raw DXF entity types into parsed/skipped buckets for the import report. */
function buildImportReport(raws: RawEntity[], unread: ReadonlySet<string>): DxfImportReport {
  const counts = new Map<string, number>();
  for (const raw of raws) {
    // Records that aren't drawable geometry in the first place (POLYLINE's own
    // VERTEX/SEQEND sub-records, paper-space VIEWPORTs) aren't losses, so they
    // don't belong in either bucket.
    if (raw.type === "POLYLINE" ? false : KNOWN_IGNORED.has(raw.type)) continue;
    counts.set(raw.type, (counts.get(raw.type) ?? 0) + 1);
  }
  const parsed: { type: string; count: number }[] = [];
  const skipped: { type: string; count: number }[] = [];
  for (const [type, count] of counts) {
    (SUPPORTED_TYPES.has(type) || (SOMETIMES_READ.has(type) && !unread.has(type)) ? parsed : skipped).push({ type, count });
  }
  parsed.sort((a, b) => a.type.localeCompare(b.type));
  skipped.sort((a, b) => b.count - a.count);
  return { parsed, skipped };
}

/**
 * Records that carry no drawable geometry, so they're skipped without a
 * warning. POLYLINE/VERTEX/SEQEND are handled by the legacy second pass;
 * VIEWPORT and paper-space layout records describe *how* a drawing is
 * presented on a sheet, not what it contains.
 */
const KNOWN_IGNORED = new Set(["SEQEND", "POLYLINE", "VERTEX", "VIEWPORT", "ATTRIB", "ATTDEF"]);

function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}

function stitchLegacyPolylines(raws: RawEntity[], entities: Entity[], insertLayer?: string, byBlock = false): void {
  let verts: Vertex[] | null = null;
  let head: RawEntity | null = null;
  let closed = false;
  let layer = "0";
  const flush = () => {
    if (verts && verts.length > 1) {
      const from = entities.length;
      emitPolylineWithBulges(verts, closed && verts.length > 2, entities, layer);
      if (head) for (const e of entities.slice(from)) applyOwnStyle(e, head, byBlock);
    }
    verts = null;
    closed = false;
  };
  for (const raw of raws) {
    if (raw.type === "POLYLINE") {
      flush();
      verts = [];
      head = raw;
      closed = (num(raw, 70) & 1) === 1;
      const own = str(raw, 8, "0") || "0";
      layer = own === "0" && insertLayer ? insertLayer : own;
    } else if (raw.type === "VERTEX" && verts) {
      verts.push({ x: num(raw, 10), y: num(raw, 20), bulge: num(raw, 42) });
    } else if (raw.type === "SEQEND") {
      flush();
    }
  }
  flush();
}

/* ---------------- bounds + headless SVG rendering ---------------- */

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOf(entities: Entity[]): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const acc = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };
  for (const e of entities) {
    if (e.type === "line") {
      acc(e.a.x, e.a.y);
      acc(e.b.x, e.b.y);
    } else if (e.type === "circle") {
      acc(e.center.x - e.radius, e.center.y - e.radius);
      acc(e.center.x + e.radius, e.center.y + e.radius);
    } else if (e.type === "point") {
      acc(e.p.x, e.p.y);
    } else if (e.type === "arc") {
      for (const p of arcExtentPoints(e.center, e.radius, e.startAngle, e.endAngle, e.ccw)) {
        acc(p.x, p.y);
      }
    } else if (e.type === "text") {
      for (const p of textCorners(e)) acc(p.x, p.y);
    } else if (e.type === "image") {
      for (const p of imageCorners(e)) acc(p.x, p.y);
    } else if (e.type !== "polyline") {
      // A kind outside the built-in seven: its own bounds (or its tessellation's).
      const kb = kindBounds(e);
      if (kb) {
        acc(kb.minX, kb.minY);
        acc(kb.maxX, kb.maxY);
      }
    } else {
      for (const seg of polylineSegments(e)) {
        acc(seg.a.x, seg.a.y);
        acc(seg.b.x, seg.b.y);
        const bulgeArc = bulgeToArc(seg.a, seg.b, seg.bulge);
        if (bulgeArc) {
          for (const p of arcExtentPoints(bulgeArc.center, bulgeArc.radius, bulgeArc.startAngle, bulgeArc.endAngle, bulgeArc.ccw)) {
            acc(p.x, p.y);
          }
        }
      }
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

export interface ThumbnailOptions {
  size?: number;
  stroke?: string;
  background?: string;
  padding?: number;
}

/**
 * Renders entities to a standalone SVG string that fits a `size` box.
 * Pure string output — safe under strict CSP and runnable in Node, so the
 * same code produces browser thumbnails and (later) Explorer bitmaps.
 */
export function entitiesToSvg(entities: Entity[], opts: ThumbnailOptions = {}): string {
  const size = opts.size ?? 128;
  const stroke = opts.stroke ?? "#dfe1e5";
  const background = opts.background ?? "#1e1f22";
  const pad = opts.padding ?? Math.round(size * 0.08);

  const b = boundsOf(entities);
  const body: string[] = [];

  if (b) {
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    const scale = Math.min((size - pad * 2) / w, (size - pad * 2) / h);
    const drawW = w * scale;
    const drawH = h * scale;
    const offX = (size - drawW) / 2;
    const offY = (size - drawH) / 2;
    // World Y up -> SVG Y down.
    const sx = (x: number) => offX + (x - b.minX) * scale;
    const sy = (y: number) => offY + (b.maxY - y) * scale;
    const f = (n: number) => Math.round(n * 100) / 100;

    for (const e of entities) {
      if (e.type === "line") {
        body.push(
          `<line x1="${f(sx(e.a.x))}" y1="${f(sy(e.a.y))}" x2="${f(sx(e.b.x))}" y2="${f(sy(e.b.y))}"/>`,
        );
      } else if (e.type === "circle") {
        body.push(
          `<circle cx="${f(sx(e.center.x))}" cy="${f(sy(e.center.y))}" r="${f(e.radius * scale)}" fill="none"/>`,
        );
      } else if (e.type === "point") {
        body.push(`<circle cx="${f(sx(e.p.x))}" cy="${f(sy(e.p.y))}" r="1.5" fill="${stroke}"/>`);
      } else if (e.type === "text") {
        body.push(
          `<text x="${f(sx(e.at.x))}" y="${f(sy(e.at.y))}" font-size="${f(e.height * scale)}" fill="${stroke}">${escapeXml(shownText(e.text))}</text>`,
        );
      } else if (e.type === "image") {
        // A placeholder box, not the embedded pixels — this is a small,
        // fast preview thumbnail, not worth inflating with a base64 blob.
        const c = imageCorners(e).map((p) => ({ x: f(sx(p.x)), y: f(sy(p.y)) }));
        body.push(
          `<path d="M${c[0].x} ${c[0].y} L${c[1].x} ${c[1].y} L${c[2].x} ${c[2].y} L${c[3].x} ${c[3].y} Z M${c[0].x} ${c[0].y} L${c[2].x} ${c[2].y} M${c[1].x} ${c[1].y} L${c[3].x} ${c[3].y}" fill="none"/>`,
        );
      } else if (e.type === "arc") {
        // Tessellated for display only — the document keeps the arc as one entity.
        const sweep = arcSweep(e.startAngle, e.endAngle, e.ccw);
        const steps = Math.min(64, Math.max(2, Math.ceil((sweep / (2 * Math.PI)) * 64)));
        const d: string[] = [];
        for (let i = 0; i <= steps; i++) {
          const t = e.ccw
            ? e.startAngle + sweep * (i / steps)
            : e.startAngle - sweep * (i / steps);
          const p = arcPointAt(e.center, e.radius, t);
          d.push(`${i === 0 ? "M" : "L"}${f(sx(p.x))} ${f(sy(p.y))}`);
        }
        body.push(`<path d="${d.join(" ")}" fill="none"/>`);
      } else if (e.type === "hatch") {
        // F-04: thumbnails tint the region (even-odd, so islands stay empty) instead of drawing every pattern line.
        const art = hatchArt(e);
        if (art && art.rings.length) {
          const d = art.rings.map((ring) => ring.map((q, i) => `${i === 0 ? "M" : "L"}${f(sx(q.x))} ${f(sy(q.y))}`).join(" ") + " Z").join(" ");
          body.push(`<path d="${d}" fill="${stroke}" fill-opacity="0.28" fill-rule="evenodd" stroke="none"/>`);
        }
      } else if (e.type !== "polyline") {
        // A kind outside the built-in seven: its tessellation, drawn as open paths.
        for (const run of kindTessellate(e)) {
          if (run.length < 2) continue;
          body.push(`<path d="${run.map((p, i) => `${i === 0 ? "M" : "L"}${f(sx(p.x))} ${f(sy(p.y))}`).join(" ")}" fill="none"/>`);
        }
      } else {
        // Tessellated for display only — the document keeps each segment's true geometry (line or bulge-arc).
        const d: string[] = [];
        polylineSegments(e).forEach((seg, i) => {
          if (i === 0) d.push(`M${f(sx(seg.a.x))} ${f(sy(seg.a.y))}`);
          const bulgeArc = bulgeToArc(seg.a, seg.b, seg.bulge);
          if (!bulgeArc) {
            d.push(`L${f(sx(seg.b.x))} ${f(sy(seg.b.y))}`);
            return;
          }
          const sweep = arcSweep(bulgeArc.startAngle, bulgeArc.endAngle, bulgeArc.ccw);
          const steps = Math.min(32, Math.max(2, Math.ceil((sweep / (2 * Math.PI)) * 64)));
          for (let s = 1; s <= steps; s++) {
            const t = bulgeArc.ccw
              ? bulgeArc.startAngle + sweep * (s / steps)
              : bulgeArc.startAngle - sweep * (s / steps);
            const p = arcPointAt(bulgeArc.center, bulgeArc.radius, t);
            d.push(`L${f(sx(p.x))} ${f(sy(p.y))}`);
          }
        });
        if (e.closed) d.push("Z");
        body.push(`<path d="${d.join(" ")}" fill="none"/>`);
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" fill="${background}"/>` +
    `<g stroke="${stroke}" stroke-width="1" fill="none" stroke-linecap="round">${body.join("")}</g>` +
    `</svg>`
  );
}

/** Convenience: DXF text straight to a thumbnail SVG string. */
export function dxfToSvg(text: string, opts: ThumbnailOptions = {}): string {
  return entitiesToSvg(parseDxf(text, { blocks: "explode" }).entities, opts);
}
