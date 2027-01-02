import { explodeDimensionsKeepingTransparency } from "../transparency";
import { customPropertiesHeader, documentCustomProperties } from "../dxfCustomProps";
import { foreignClassText, foreignEntityText, foreignFactor, foreignObjectsText, type ForeignObjects, type ForeignRecord } from "../foreign";
import { drawOrderOf, inDrawOrder } from "../drawOrder";
import { sortentsText } from "../dxfDrawOrder";
import { usedClassesText } from "./classes";
import { explodeDimension } from "../dimensions/explode";
import { dimStyleFor, layoutOf } from "../dimensions/resolve";
import { dimTextAt } from "../dimensions/layout";
import { dimensionRecordText, hasDimensionRecord } from "../dimensions/dxfDim";
import { dimStyleToDxf } from "../dimensions/dxfVars";
import { toleranceRecordText } from "../dimensions/gdt";
import { hasLeaderRecord, isPlainLeader, leaderDxfInfo, leaderRecordText, leaderTextPlacement, mleaderRecordText, type LeaderBlockContent, type LeaderDxfInfo } from "../dimensions/dxfLeader";
import { TEXT_STYLE, arrowBlockNames, arrowOnlyBlocks, leaderArrowBlock, namesToHandles, standardArrowBlock } from "../dimensions/dxfVars";
import { leaderExtras, mleaderStyleObjects } from "../dimensions/dxfLeaderStyle";
import { DIM_STYLE_PRESETS, DEFAULT_DIM_STYLE, dimStyleOf, dimStyleRecord, type DimStyle } from "../dimensions/style";
import { activeDimHost, styleOnlyHost } from "../dimensions/context";
import { STANDARD_TEXT_STYLE, type TextStyle } from "../textStyle";
import type { DimensionEntity, Entity, InsertEntity, PolylineEntity, ViewportEntity } from "../entities";
import type { LayoutRecord } from "../layouts/types";
import { layoutObjectText, overallViewportText, paperBlockName, viewportEntityText, type LayoutWritePlan, type ViewportWriteInfo } from "./layouts";
import { BYBLOCK, layerOf } from "../entities";
import type { BlockDefinition } from "../blocks/types";
import { MM_PER_INSUNIT, scaleBlockDefinition, scaleEntityKeepingInserts } from "../dxf";
import { insertAttribRecords } from "../blocks/attributes";
import { attributeToDxf } from "../blocks/evaluate";
import { planDynamicExport } from "../blocks/dynamicExport";
import { blockDefinitions2018, insertEntity2018, planBlockHandles, type BlockHandles } from "./blocks";
import { boundsOf } from "../dxf";
import { BUILTIN_LINETYPES, CONTINUOUS, builtinLinetype } from "../linetypes";
import { HandleAllocator } from "./handles";
import { colorBookGroup, withColorNames, entityDxf2018, entityHead, hatchEntity2018, mtextEntity2018 } from "./entities";
import { HATCH_BACKGROUND_APP, sourceLoops } from "../hatch/hatchDxf";
import { entityXdataText } from "../sketchorData";
import { imageRefs } from "../dxfImages";
import { dstyleXdata } from "../dimensions/dxfOverrides";
import { n, pair, unitsAndExtentsHeader } from "./write";
import type { Group } from "../groups";
import type { Constraint } from "../constraints";
import type { LayerRecord, TableRecord } from "../tables";
import { hexToRgb, nearestAci } from "../aci";
import { SKETCHOR_DICT_KEY, encodeDocData, type BlockExtras, type SketchorDocData } from "../sketchorData";
import { span } from "../profile";

/**
 * X-01: a modern DXF writer (AC1032 — "DXF 2018"), alongside the R12 writer
 * in `dxfExport.ts`. R12 is still what CAM/laser shops want (flat geometry,
 * no handles); AC1032 is what the rest of the CAD world expects to open
 * without a "recovery" prompt — handles on every record, owner pointers,
 * subclass markers, and the TABLES/BLOCKS/OBJECTS skeleton AutoCAD and
 * every DXF library (ODA, ezdxf, LibreCAD) assume exists.
 *
 * Structural choices, and why:
 * - VPORT/VIEW/UCS tables are written with zero entries — legal DXF (a
 *   reader without an active viewport just uses its own default), and every
 *   byte of a VPORT record's layout is detail no consumer here needs.
 * - LAYOUT objects are the minimal pair every AC1032 file needs (Model +
 *   one paper layout) so `$ACTIVELAYOUT`-aware readers don't choke; no
 *   PLOTSETTINGS/viewport entity is written since Sketchor has no paper
 *   space geometry yet (that's L-01..L-09).
 * - Every entity carries `SKETCHOR` XDATA with its sketch-code name (see
 *   sketchtext.ts) under a registered APPID, so round-tripping through this
 *   writer — unlike R12 — keeps L1/C1/... names instead of renumbering.
 */

const STANDARD_HANDLES = [
  "vportTable",
  "ltypeTable",
  "layerTable",
  "styleTable",
  "viewTable",
  "ucsTable",
  "appidTable",
  "dimstyleTable",
  "blockRecordTable",
  "standardStyle",
  "acadAppid",
  "sketchorAppid",
  "hatchAppid",
  "standardDimstyle",
  "modelSpaceBlockRecord",
  "paperSpaceBlockRecord",
  "modelSpaceBlockBegin",
  "modelSpaceBlockEnd",
  "paperSpaceBlockBegin",
  "paperSpaceBlockEnd",
  "rootDict",
  "groupDict",
  "layoutDict",
  "modelLayout",
  "layout1Layout",
  "sketchorXrecord",
] as const;
type HandleKey = (typeof STANDARD_HANDLES)[number];

interface Plan {
  alloc: HandleAllocator;
  h: Record<HandleKey, string>;
  layerHandles: Map<string, string>;
  linetypeHandles: Map<string, string>;
  blocks: Map<string, BlockHandles>;
  /** STYLE records by name; only what {@link textStyleHandle} was asked for so far. */
  textStyles: Map<string, string>;
}

function textStyleHandle(plan: Plan, name: string): string {
  if (name === "Standard") return plan.h.standardStyle;
  const h = plan.textStyles.get(name) ?? plan.alloc.alloc();
  plan.textStyles.set(name, h);
  return h;
}

function buildPlan(layers: string[], linetypes: readonly string[], blockDefs: readonly BlockDefinition[]): Plan {
  const alloc = new HandleAllocator();
  const h = {} as Record<HandleKey, string>;
  for (const key of STANDARD_HANDLES) h[key] = alloc.alloc();
  const layerHandles = new Map(layers.map((name) => [name, alloc.alloc()] as const));
  const ltypeNames = [CONTINUOUS, ...linetypes.filter((l) => l !== CONTINUOUS)];
  const linetypeHandles = new Map(ltypeNames.map((name) => [name, alloc.alloc()] as const));
  const blocks = planBlockHandles(blockDefs, () => alloc.alloc());
  return { alloc, h, layerHandles, linetypeHandles, blocks, textStyles: new Map() };
}

function table(name: string, handle: string, entries: string[], extraHeader = ""): string {
  return (
    `0\nTABLE\n2\n${name}\n5\n${handle}\n330\n0\n100\nAcDbSymbolTable\n${extraHeader}70\n${entries.length}\n` +
    entries.join("") +
    `0\nENDTAB\n`
  );
}

function symbolRecordHead(type: string, handle: string, owner: string, subclass: string): string {
  return `0\n${type}\n5\n${handle}\n330\n${owner}\n100\nAcDbSymbolTableRecord\n100\n${subclass}\n`;
}

/** Z-04: an AC1032 `LTYPE` table entry for `name` — the same pattern data as R12's `ltypeEntry` (dxfExport.ts), just with a handle/owner/subclass marker instead of R12's bare groups. */
function ltypeEntry(h: string, owner: string, name: string, scale = 1): string {
  const def = builtinLinetype(name);
  // A custom (document) pattern is in mm like the geometry, so it goes to file units with it; built-ins keep their historic output.
  const k = name.toUpperCase() in BUILTIN_LINETYPES ? 1 : scale;
  const pattern = def.pattern.map((v) => v * k);
  const total = pattern.reduce((a, b) => a + Math.abs(b), 0);
  const elements = pattern.map((v) => pair(49, v)).join("");
  // The entity's own name, even when the pattern is unknown here (solid): the reference must stay resolvable.
  return (
    symbolRecordHead("LTYPE", h, owner, "AcDbLinetypeTableRecord") +
    `2\n${name}\n70\n0\n3\n${def.description}\n72\n65\n73\n${def.pattern.length}\n40\n${n(total)}\n${elements}`
  );
}

function styleEntry(h: string, owner: string, s: TextStyle = STANDARD_TEXT_STYLE): string {
  const file = s.font.startsWith("shx:") ? `${s.font.slice(4)}.shx` : s.font.startsWith("ttf:") ? `${s.font.slice(4)}.ttf` : "txt";
  const flags = (s.backwards ? 2 : 0) | (s.upsideDown ? 4 : 0);
  return (
    symbolRecordHead("STYLE", h, owner, "AcDbTextStyleTableRecord") +
    `2\n${s.name}\n70\n0\n` + pair(40, s.height) + pair(41, s.widthFactor) + pair(50, s.oblique) + `71\n${flags}\n` + pair(42, 2.5) + `3\n${file}\n4\n\n`
  );
}

function appidEntry(h: string, owner: string, name: string): string {
  return symbolRecordHead("APPID", h, owner, "AcDbRegAppTableRecord") + `2\n${name}\n70\n0\n`;
}

/** One DIMSTYLE record (D-10): the style's DIMVARs in AutoCAD's group codes. */
function dimstyleEntry(h: string, owner: string, name: string, vars: [number, number | string][] = []): string {
  // DIMSTYLE table entries are the one DXF record that uses group 105 for
  // its handle instead of 5 — a documented quirk, not a typo.
  // Groups 70-139 and 170+ are integers; 3-7 are text; the rest are reals.
  const text = vars
    .map(([code, v]) => (typeof v === "string" ? `${code}\n${v}\n` : (code >= 70 && code < 140) || code >= 170 ? `${code}\n${Math.round(v)}\n` : pair(code, v)))
    .join("");
  return (
    `0\nDIMSTYLE\n105\n${h}\n330\n${owner}\n100\nAcDbSymbolTableRecord\n100\nAcDbDimStyleTableRecord\n` +
    `2\n${name}\n70\n0\n` +
    text
  );
}

function layerEntry(h: string, owner: string, name: string, rec?: LayerRecord): string {
  // X-04: colour (nearest ACI + exact true colour), off = negative ACI, locked = flag 4, default linetype / lineweight.
  const aci = rec?.color ? nearestAci(rec.color) : 7;
  const rgb = rec?.color ? hexToRgb(rec.color) : null;
  const flags = rec?.locked ? 4 : 0;
  return (
    symbolRecordHead("LAYER", h, owner, "AcDbLayerTableRecord") +
    `2\n${name}\n70\n${flags}\n62\n${rec && rec.visible === false ? -aci : aci}\n` +
    (rgb ? `420\n${(rgb[0] << 16) | (rgb[1] << 8) | rgb[2]}\n` + colorBookGroup(rec!.color!) : "") +
    `6\n${rec?.linetype ?? "Continuous"}\n` +
    (rec?.lineweight !== undefined && rec.lineweight >= 0 ? `370\n${Math.round(rec.lineweight * 100)}\n` : "")
  );
}

/** `xdict`: the record's extension dictionary, when something (H-08's draw order) hangs from it. */
function blockRecordEntry(h: string, owner: string, name: string, xdict?: string): string {
  const head = symbolRecordHead("BLOCK_RECORD", h, owner, "AcDbBlockTableRecord");
  return (xdict ? head.replace(`5\n${h}\n`, `5\n${h}\n102\n{ACAD_XDICTIONARY\n360\n${xdict}\n102\n}\n`) : head) + `2\n${name}\n`;
}

function header(insUnits: number, bounds: { minX: number; minY: number; maxX: number; maxY: number }, seed: string, dimStyle = "Standard", extra = ""): string {
  return (
    `0\nSECTION\n2\nHEADER\n` +
    `9\n$ACADVER\n1\nAC1032\n` +
    `9\n$ACADMAINTVER\n70\n0\n` +
    `9\n$DWGCODEPAGE\n3\nANSI_1252\n` +
    `9\n$HANDSEED\n5\n${seed}\n` +
    unitsAndExtentsHeader(insUnits, bounds) +
    `9\n$LTSCALE\n40\n1.0\n` +
    `9\n$CLAYER\n8\n0\n` +
    `9\n$TEXTSTYLE\n7\nStandard\n` +
    `9\n$CMLSTYLE\n2\nStandard\n` +
    `9\n$DIMSTYLE\n2\n${dimStyle}\n` +
    extra +
    `0\nENDSEC\n`
  );
}

function tablesSection(plan: Plan, layers: string[], blockDefs: readonly BlockDefinition[], textStyles: readonly TextStyle[] = [], dimStyles: readonly { name: string; vars: [number, number | string][] }[] = [], layoutPlans: readonly LayoutWritePlan[] = [], scale = 1, layerRecords?: readonly LayerRecord[], xdicts: ReadonlyMap<string, string> = new Map()): string {
  const blockRecord = (h: string, name: string) => blockRecordEntry(h, plan.h.blockRecordTable, name, xdicts.get(h));
  const { h, layerHandles, linetypeHandles } = plan;
  const layerEntries = layers.map((name) => layerEntry(layerHandles.get(name)!, h.layerTable, name, layerRecords?.find((r) => r.name === name)));
  const ltypeEntries = [...linetypeHandles].map(([name, handle]) => ltypeEntry(handle, h.ltypeTable, name, scale));
  return (
    `0\nSECTION\n2\nTABLES\n` +
    table("VPORT", h.vportTable, []) +
    table("LTYPE", h.ltypeTable, ltypeEntries) +
    table("LAYER", h.layerTable, layerEntries) +
    table("STYLE", h.styleTable, [
      styleEntry(h.standardStyle, h.styleTable, textStyles.find((s) => s.name === "Standard")),
      ...textStyles.filter((s) => s.name !== "Standard").map((s) => styleEntry(textStyleHandle(plan, s.name), h.styleTable, s)),
    ]) +
    table("VIEW", h.viewTable, []) +
    table("UCS", h.ucsTable, []) +
    table("APPID", h.appidTable, [
      appidEntry(h.acadAppid, h.appidTable, "ACAD"),
      appidEntry(h.sketchorAppid, h.appidTable, "SKETCHOR"),
      appidEntry(h.hatchAppid, h.appidTable, HATCH_BACKGROUND_APP),
    ]) +
    table("DIMSTYLE", h.dimstyleTable, [
      dimstyleEntry(h.standardDimstyle, h.dimstyleTable, "Standard", dimStyles.find((d) => d.name === "Standard")?.vars),
      ...dimStyles.filter((d) => d.name !== "Standard").map((d) => dimstyleEntry(plan.alloc.alloc(), h.dimstyleTable, d.name, d.vars)),
    ], `100\nAcDbDimStyleTable\n71\n${dimStyles.length}\n`) +
    table("BLOCK_RECORD", h.blockRecordTable, [
      blockRecord(h.modelSpaceBlockRecord, "*Model_Space"),
      blockRecord(h.paperSpaceBlockRecord, "*Paper_Space"),
      ...layoutPlans.filter((l) => l.index > 0).map((l) => blockRecord(l.record, l.blockName)),
      ...blockDefs.map((d) => blockRecord(plan.blocks.get(d.name)!.record, d.name)),
    ]) +
    `0\nENDSEC\n`
  );
}

function blockBeginEnd(beginH: string, endH: string, recordH: string, name: string, body = ""): string {
  return (
    `0\nBLOCK\n5\n${beginH}\n330\n${recordH}\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockBegin\n` +
    `2\n${name}\n70\n0\n10\n0.0\n20\n0.0\n30\n0.0\n3\n${name}\n1\n\n` +
    body +
    `0\nENDBLK\n5\n${endH}\n330\n${recordH}\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockEnd\n`
  );
}

function blocksSection(plan: Plan, userBlocks: string, layoutPlans: readonly LayoutWritePlan[] = [], layoutBodies: readonly string[] = []): string {
  const { h } = plan;
  return (
    `0\nSECTION\n2\nBLOCKS\n` +
    blockBeginEnd(h.modelSpaceBlockBegin, h.modelSpaceBlockEnd, h.modelSpaceBlockRecord, "*Model_Space") +
    blockBeginEnd(h.paperSpaceBlockBegin, h.paperSpaceBlockEnd, h.paperSpaceBlockRecord, "*Paper_Space") +
    // L-07: the sheets after the first keep their entities inside their own `*Paper_Space<n>` block, as AutoCAD does.
    layoutPlans.filter((l) => l.index > 0).map((l) => blockBeginEnd(l.begin, l.end, l.record, l.blockName, layoutBodies[l.index] ?? "")).join("") +
    userBlocks +
    `0\nENDSEC\n`
  );
}

function layoutObject(h: string, ownerDict: string, name: string, blockRecord: string, tabOrder: number): string {
  return (
    `0\nLAYOUT\n5\n${h}\n330\n${ownerDict}\n100\nAcDbPlotSettings\n` +
    `1\n\n100\nAcDbLayout\n1\n${name}\n70\n1\n71\n${tabOrder}\n` +
    `12\n0.0\n22\n0.0\n32\n0.0\n14\n0.0\n24\n0.0\n34\n0.0\n15\n0.0\n25\n0.0\n35\n0.0\n330\n${blockRecord}\n`
  );
}

/** X-05: one DXF GROUP object per Sketchor group (nested groups list their flattened entities, since DXF groups cannot nest). Names are made unique, as the ACAD_GROUP dictionary requires. */
function groupObjects(plan: Plan, groups: readonly Group[], flat: (g: Group) => string[], handleOf: Map<string, string>, groupHandles: Map<string, string>): { dict: string; objects: string } {
  const used = new Set<string>();
  let dict = "";
  let objects = "";
  for (const g of groups) {
    const members = flat(g).map((id) => handleOf.get(id)).filter((x): x is string => !!x);
    if (members.length === 0) continue;
    const base = (g.name || "Group").replace(/[<>/\\":;?*|,=`\r\n]/g, "_");
    let name = base;
    for (let i = 2; used.has(name.toUpperCase()); i++) name = `${base} (${i})`;
    used.add(name.toUpperCase());
    const h = groupHandles.get(g.id)!;
    dict += `3\n${name}\n350\n${h}\n`;
    objects +=
      `0\nGROUP\n5\n${h}\n330\n${plan.h.groupDict}\n100\nAcDbGroup\n300\n\n70\n0\n71\n1\n` +
      members.map((m) => `340\n${m}\n`).join("");
  }
  return { dict, objects };
}

function objectsSection(plan: Plan, groupsPart: { dict: string; objects: string }, data: SketchorDocData | null, mleader: { dict: string; text: string } | null = null, layoutPlans: readonly LayoutWritePlan[] = [], inchUnits = false, foreignObjects: readonly ForeignObjects[] = [], more = ""): string {
  const { h } = plan;
  const taken = new Set(["ACAD_GROUP", "ACAD_LAYOUT", "ACAD_MLEADERSTYLE", SKETCHOR_DICT_KEY]);
  const kept = foreignObjects
    .filter((o) => {
      const k = o.entry.toUpperCase();
      if (taken.has(k)) return false;
      taken.add(k);
      return true;
    })
    .map((o) => ({ o, ...foreignObjectsText(o, () => plan.alloc.alloc(), h.rootDict) }));
  const root =
    `0\nDICTIONARY\n5\n${h.rootDict}\n330\n0\n100\nAcDbDictionary\n281\n1\n` +
    `3\nACAD_GROUP\n350\n${h.groupDict}\n3\nACAD_LAYOUT\n350\n${h.layoutDict}\n` +
    (mleader ? `3\nACAD_MLEADERSTYLE\n350\n${mleader.dict}\n` : "") +
    (data ? `3\n${SKETCHOR_DICT_KEY}\n350\n${h.sketchorXrecord}\n` : "") +
    kept.map((k) => `3\n${k.o.entry}\n${k.o.hardOwner ? 360 : 350}\n${k.handle}\n`).join("");
  const xrecord = data
    ? `0\nXRECORD\n5\n${h.sketchorXrecord}\n330\n${h.rootDict}\n100\nAcDbXrecord\n280\n1\n` + encodeDocData(data).map((c) => `1\n${c}\n`).join("")
    : "";
  const groupDict = `0\nDICTIONARY\n5\n${h.groupDict}\n330\n${h.rootDict}\n100\nAcDbDictionary\n281\n1\n` + groupsPart.dict;
  const layoutDict =
    `0\nDICTIONARY\n5\n${h.layoutDict}\n330\n${h.rootDict}\n100\nAcDbDictionary\n281\n1\n` +
    `3\nModel\n350\n${h.modelLayout}\n` +
    (layoutPlans.length > 0 ? layoutPlans.map((l) => `3\n${l.layout.name}\n350\n${l.object}\n`).join("") : `3\nLayout1\n350\n${h.layout1Layout}\n`);
  return (
    `0\nSECTION\n2\nOBJECTS\n` +
    root +
    groupDict +
    layoutDict +
    layoutObject(h.modelLayout, h.layoutDict, "Model", h.modelSpaceBlockRecord, 0) +
    (layoutPlans.length > 0
      ? layoutPlans.map((l) => layoutObjectText(l, h.layoutDict, inchUnits)).join("")
      : layoutObject(h.layout1Layout, h.layoutDict, "Layout1", h.paperSpaceBlockRecord, 1)) +
    groupsPart.objects +
    (mleader?.text ?? "") +
    more +
    xrecord +
    kept.map((k) => k.text).join("") +
    `0\nENDSEC\n`
  );
}

/** D-08: the annotative flags, scale lists and per-scale offsets of `entities` for the SKETCHOR record (keys absent when there are none). */
function annotativeData(entities: readonly Entity[]): Pick<BlockExtras, "annotative" | "annoOffsets"> {
  const annotative: Record<string, string[]> = {};
  const annoOffsets: Record<string, Record<string, { x: number; y: number }>> = {};
  for (const e of entities) {
    if (!("annotative" in e) || !e.annotative) continue;
    annotative[e.id] = e.annoScales ? [...e.annoScales] : [];
    if (e.annoOffsets && Object.keys(e.annoOffsets).length) annoOffsets[e.id] = { ...e.annoOffsets };
  }
  return { ...(Object.keys(annotative).length ? { annotative } : {}), ...(Object.keys(annoOffsets).length ? { annoOffsets } : {}) };
}

/**
 * D-05: leaders whose content is an insert beside them: both go into one MULTILEADER. An insert that is an array, or that a
 * second leader claims too, stays an INSERT.
 */
function planCallouts(spaces: readonly (readonly Entity[])[], known: ReadonlySet<string>): { insertOf: Map<string, InsertEntity>; absorbed: Set<string> } {
  const insertOf = new Map<string, InsertEntity>();
  const absorbed = new Set<string>();
  for (const list of spaces) {
    const leaders = list.filter((e): e is DimensionEntity => e.type === "dimension" && !!e.contentInsert && hasLeaderRecord(e));
    if (!leaders.length) continue;
    const byId = new Map(list.map((e) => [e.id, e] as const));
    for (const l of leaders) {
      const ins = byId.get(l.contentInsert!);
      if (ins?.type !== "insert" || absorbed.has(ins.id) || !known.has(ins.block) || (ins.array && (ins.array.cols > 1 || ins.array.rows > 1))) continue;
      insertOf.set(l.id, ins);
      absorbed.add(ins.id);
    }
  }
  return { insertOf, absorbed };
}

const handleRef = (key: string): string => `\u0001${key}\u0001`;
const HANDLE_REF = /\u0001([^\u0001]*)\u0001/g;

/** Entity types that are one record which can bound a hatch. */
const BOUNDARY_TYPES = new Set<Entity["type"]>(["line", "circle", "arc", "ellipse", "spline", "polyline", "insert"]);

/**
 * H-09: the associative hatches whose boundary objects are all written next to them, as handle placeholders:
 * `sources` = per hatch and loop, its objects (group 330); `reactors` = per object, the hatches to tell when it changes.
 */
function planHatchTies(spaces: readonly (readonly [owner: string, list: readonly Entity[]])[], drawn: (e: Entity) => boolean): { sources: Map<string, string[][]>; reactors: Map<string, string[]> } {
  const sources = new Map<string, string[][]>();
  const reactors = new Map<string, string[]>();
  for (const [owner, list] of spaces) {
    if (!list.some((e) => e.type === "hatch" && e.associative)) continue;
    const byId = new Map(list.map((e) => [e.id, e] as const));
    for (const h of list) {
      if (h.type !== "hatch" || !h.associative || h.boundaryLost || !h.sources?.length) continue;
      const found = [...new Set(h.sources)].map((id) => byId.get(id));
      if (!found.every((s): s is Entity => !!s && BOUNDARY_TYPES.has(s.type) && !(s.type === "line" && s.infinite) && drawn(s))) continue;
      const perLoop: string[][] = h.loops.map(() => []);
      const loopOf = sourceLoops(h, found);
      found.forEach((s, i) => {
        const key = `${owner}|${s.id}`;
        perLoop[loopOf[i]].push(handleRef(key));
        reactors.set(key, [...(reactors.get(key) ?? []), handleRef(`${owner}|${h.id}`)]);
      });
      sources.set(`${owner}|${h.id}`, perLoop);
    }
  }
  return { sources, reactors };
}

export interface DxfWriteOptions2018 {
  /** `$INSUNITS` code (0 unitless, 1 in, 2 ft, 4 mm, 5 cm, 6 m). Default 0. */
  insUnits?: number;
  /** Factor applied to every coordinate/radius before writing — see `entitiesToDxf`'s doc in dxfExport.ts. Default 1. */
  scale?: number;
  /** B-08: the drawing's block definitions (mm, like the entities). Inserts naming one are written as INSERTs; without them (or for an unknown name) inserts are the caller's to flatten. */
  blocks?: readonly BlockDefinition[];
  /** D-01: the drawing's `textStyles` records, written as STYLE table entries (TEXT group 7 names them). */
  textStyles?: readonly TextStyle[];
  /** D-10: the drawing's `dimStyles` records (DIMSTYLE table entries; the full record also rides in the SKETCHOR data) and the current one (`$DIMSTYLE`). */
  dimStyles?: readonly TableRecord[];
  currentDimStyle?: string;
  /** X-09: unmodelled entities from an imported DXF, written back under new handles; in another unit only the types whose lengths are known ({@link foreignFactor}) are, rescaled. */
  foreign?: readonly ForeignRecord[];
  /** X-04: the drawing's layer records (colour, on/off, locked, default linetype / lineweight) for the LAYER table. */
  layerRecords?: readonly LayerRecord[];
  /** X-05/X-08: the drawing's groups (written as DXF GROUP objects and, exactly, in the SKETCHOR record), constraints and `params` table. Not scaled: constraint values stay in mm. */
  groups?: readonly Group[];
  constraints?: readonly Constraint[];
  params?: readonly TableRecord[];
  configurations?: readonly TableRecord[];
  patterns?: readonly TableRecord[];
  features?: readonly TableRecord[];
  sketches?: readonly TableRecord[];
  /**
   * L-07: the drawing's layouts with the entities drawn on each (paper-space coordinates, mm like everything else).
   * Each becomes a LAYOUT object, a `*Paper_Space` block and VIEWPORT entities; `entitiesIn` stays model space.
   */
  layouts?: readonly { layout: LayoutRecord; entities: readonly Entity[] }[];
  /** X-04: colour-book names by colour (`settings.colorNames`), written as group 430 on whatever has that colour. */
  colorNames?: Readonly<Record<string, string>>;
  /** L-04: the sheet set's shared attributes (`settings.sheetSet`), carried in the SKETCHOR record. */
  sheetSet?: Record<string, string>;
  /** D-08: the drawing's annotation scale settings, carried in the SKETCHOR record (the entity flags are read off the entities). */
  annotation?: { scale?: string; scales?: string[]; allVisible?: boolean };
}

/**
 * Writes entities as AC1032 ("DXF 2018"). See the module doc above for the
 * structural choices. Entity names round-trip via `SKETCHOR` XDATA; R12
 * export (`dxfExport.ts`) still drops them, since R12 predates XDATA's
 * modern use and CAM shops reading it don't want the extra data anyway.
 */
export function entitiesToDxf2018(entitiesIn: Entity[], options: DxfWriteOptions2018 = {}): string {
  return span("dxf.write", () => withColorNames(options.colorNames, () => entitiesToDxf2018Timed(entitiesIn, options)));
}

function entitiesToDxf2018Timed(entitiesIn: Entity[], options: DxfWriteOptions2018 = {}): string {
  const { insUnits = 0, scale = 1 } = options;
  // D-10: dimensions with a DXF record type (linear, aligned, angular, radial, diametric, ordinate) are written as DIMENSION plus an anonymous `*D<n>` block holding their laid-out parts, so readers that do not recompute still draw our rendering; the rest (arc length, jogged) go in as their parts.
  const dimHost = activeDimHost();
  /** The `*D` blocks (mm) with the unit factor of the space their dimension is drawn in. */
  const dimBlocks: { def: BlockDefinition; unit: number }[] = [];
  /** File units per mm where a dimension sits (the sheet's plot units on paper), and its own `scale` before the entities are rescaled. */
  const dimPlace = new Map<string, { unit: number; scale: number }>();
  const dimInfo = new Map<string, { block: string; style: string; textAt: { x: number; y: number }; measure: number }>();
  const leaderInfo = new Map<string, LeaderDxfInfo>();
  // D-06: a feature control frame is a real TOLERANCE record (the value is the DIMSTYLE it names).
  const tolStyle = new Map<string, string>();
  /** Replaces what has no record type by its parts, and measures the rest in the units (`unit` per mm) of the space it is drawn in. */
  const withDimensionRecords = (list: readonly Entity[], unit: number): Entity[] => {
    const out: Entity[] = [];
    // H-08: file order is what other CAD paints by (handles ascend with it).
    for (const e of inDrawOrder(list)) {
      if (e.type !== "dimension") {
        out.push(e);
        continue;
      }
      if (e.kind === "tolerance" && e.defPoints.length >= 1) {
        tolStyle.set(e.id, e.style || "Standard");
      } else if (hasLeaderRecord(e)) {
        // D-10: a leader is a real LEADER (plain) or MULTILEADER (branches / balloon) record; its numbers are measured here, in file units.
        leaderInfo.set(e.id, leaderDxfInfo(e, dimHost, unit));
      } else if (hasDimensionRecord(e)) {
        const layout = layoutOf(e, dimHost);
        const block = `*D${dimBlocks.length + 1}`;
        dimBlocks.push({ unit, def: { name: block, basePoint: { x: 0, y: 0 }, entities: explodeDimension(e, dimHost), attributeDefs: [], explodable: true, scaleUniformly: false } });
        const lengthy = e.kind !== "angular2l" && e.kind !== "angular3p";
        const at = dimTextAt(layout) ?? e.defPoints[e.defPoints.length - 1];
        dimInfo.set(e.id, { block, style: e.style || "Standard", textAt: { x: at.x * unit, y: at.y * unit }, measure: layout.measure * (lengthy ? unit : 1) });
      } else {
        out.push(...explodeDimensionsKeepingTransparency([e]));
        continue;
      }
      dimPlace.set(e.id, { unit, scale: e.scale && e.scale > 0 ? e.scale : 1 });
      out.push(e);
    }
    return out;
  };
  const entities = withDimensionRecords(entitiesIn, scale);
  const callouts = planCallouts([entitiesIn, ...(options.layouts ?? []).map((l) => l.entities)], new Set((options.blocks ?? []).map((b) => b.name)));
  // L-07: paper is measured in plot units (inches for an inch or foot drawing, else mm) whatever the model is measured in,
  // so paper-space entities are scaled by `paperScale`, not `scale`. A paper insert's own scale makes up the difference,
  // because the block definition it names is written in file units; a paper dimension's DIMSCALE and DIMLFAC do the same
  // for its DIMSTYLE. (A viewport keeps its mm values and is converted where it is written.)
  const paperInch = insUnits === 1 || insUnits === 2;
  const paperScale = paperInch ? 1 / 25.4 : 1;
  const paperLists = (options.layouts ?? []).map((l) => ({ layout: l.layout, entities: withDimensionRecords(l.entities, paperScale) }));
  // X-09: unmodelled records. Paper ones are in the sheet's plot unit; an anonymous block one draws from is written again as a new `*D`.
  const paperUnits = paperInch ? 1 : 4;
  const foreignBlock = new Map<ForeignRecord, string>();
  const writable = (list: readonly ForeignRecord[], units: number, unit: number): { rec: ForeignRecord; factor: number }[] =>
    list.flatMap((rec) => {
      const factor = foreignFactor(rec, units, MM_PER_INSUNIT);
      if (factor === null) return [];
      if (rec.body) {
        const name = `*D${dimBlocks.length + 1}`;
        foreignBlock.set(rec, name);
        dimBlocks.push({ unit, def: { name, basePoint: rec.body.basePoint, entities: rec.body.entities, attributeDefs: [], explodable: true, scaleUniformly: false } });
      }
      return [{ rec, factor }];
    });
  const foreignEntities = (options.foreign ?? []).filter((f) => !f.objects);
  const foreign = writable(foreignEntities.filter((f) => f.space === undefined), insUnits, scale);
  const paperForeign = (options.layouts ?? []).map((l) => writable(foreignEntities.filter((f) => f.space === l.layout.name), paperUnits, paperScale));
  // B-25: non-default instances of dynamic blocks point at anonymous *U<n> blocks holding what they show.
  const dynExport = planDynamicExport(options.blocks ?? [], [...entities, ...(options.layouts ?? []).flatMap((l) => l.entities)]);
  // Those inside block bodies ride their definition (and each `*U` state of a dynamic one).
  const blockForeign = new Map([...(options.blocks ?? []), ...dynExport.blocks].map((d) => [d.name, writable(d.foreign ?? [], insUnits, scale)] as const));
  const allForeign = [...foreign, ...paperForeign.flat(), ...[...blockForeign.values()].flat()].map((f) => f.rec);
  const blockHost = styleOnlyHost(dimHost);
  const inUnits = (d: BlockDefinition, unit: number) => (unit !== 1 ? scaleBlockDefinition(d, unit) : d);
  /** The style a dimension is written against, for the variables its overrides change. */
  const baseStyle = (name: string): TableRecord | undefined => {
    const preset = DIM_STYLE_PRESETS.find((p) => p.name === name);
    return options.dimStyles?.find((r) => r.name === name) ?? (preset ? dimStyleRecord(preset) : undefined);
  };
  // D-03: arrow heads are blocks named by the DIMSTYLEs and overrides, one unit long whatever the file's unit is.
  const drawnDims = [...entitiesIn, ...(options.layouts ?? []).flatMap((l) => l.entities)].filter((e): e is DimensionEntity => e.type === "dimension");
  const arrowsUsed = new Set([...(options.dimStyles ?? []).map((r) => dimStyleOf(r)), ...drawnDims.map((e) => dimStyleOf(baseStyle(e.style ?? ""), e.overrides))].flatMap((st) => [...arrowBlockNames(st), ...(st.arrowBlock ? arrowBlockNames({ ...st, arrowBlock: "" }) : [])]));
  const headsOnly = arrowOnlyBlocks(arrowsUsed, options.blocks ?? [], [...entitiesIn, ...(options.layouts ?? []).flatMap((l) => l.entities)]);
  /** A style without an arrow block the file cannot give at its true size; the head falls back to the style's kind. */
  const drawable = (st: DimStyle): DimStyle => (st.arrowBlock && !(scale === 1 ? options.blocks?.some((b) => b.name === st.arrowBlock) : headsOnly.has(st.arrowBlock)) ? { ...st, arrowBlock: "" } : st);
  const blockDefs = [
    ...[...arrowsUsed].flatMap((name) => (options.blocks?.some((b) => b.name.toUpperCase() === name.toUpperCase()) ? [] : standardArrowBlock(name) ?? [])),
    ...[...(options.blocks ?? []), ...dynExport.blocks].map((d) => inUnits(d.entities.some((e) => e.type === "dimension") ? { ...d, entities: explodeDimensionsKeepingTransparency(d.entities, blockHost) } : d, headsOnly.has(d.name) ? 1 : scale)),
    ...dimBlocks.map((d) => inUnits(d.def, d.unit)),
  ];
  const defByName = new Map(blockDefs.map((d) => [d.name, d]));
  const scaled = scale !== 1 ? entities.map((e) => scaleEntityKeepingInserts(e, scale)) : entities;
  const onPaper = (e: Entity): Entity => {
    if (e.type === "viewport") return e;
    const moved = paperScale === 1 ? e : scaleEntityKeepingInserts(e, paperScale);
    const k = paperScale / scale;
    return moved.type === "insert" && Math.abs(k - 1) > 1e-12 ? { ...moved, scale: { x: moved.scale.x * k, y: moved.scale.y * k } } : moved;
  };
  const paperSheets = paperLists.map((l) => ({ layout: l.layout, entities: l.entities.map(onPaper) }));
  const paperAll = paperSheets.flatMap((s) => s.entities);
  const everyEntity = [...scaled, ...paperAll, ...blockDefs.flatMap((d) => d.entities)];
  // X-09: other applications' document data; no coordinates, so written whatever the unit.
  const foreignObjects = (options.foreign ?? []).flatMap((f) => (f.objects ? [f.objects] : []));
  const layers = [...new Set([...everyEntity.map((e) => layerOf(e)), ...allForeign.map((f) => f.layer)])];
  if (layers.length === 0) layers.push("0");
  const linetypes = [...new Set([...everyEntity.map((e) => e.linetype), ...(options.layerRecords ?? []).filter((r) => layers.includes(r.name)).map((r) => r.linetype)].filter((l): l is string => !!l && l !== BYBLOCK))];
  const bounds = boundsOf(scaled.filter((e) => !(e.type === "line" && e.infinite))) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };

  const plan = buildPlan(layers, linetypes, blockDefs);
  const next = () => plan.alloc.alloc();
  const layoutPlans: LayoutWritePlan[] = paperSheets.map((s, index) => ({
    layout: s.layout,
    index,
    blockName: paperBlockName(index),
    record: index === 0 ? plan.h.paperSpaceBlockRecord : next(),
    begin: index === 0 ? plan.h.paperSpaceBlockBegin : next(),
    end: index === 0 ? plan.h.paperSpaceBlockEnd : next(),
    object: index === 0 ? plan.h.layout1Layout : next(),
    overall: next(),
  }));
  const handleOf = new Map<string, string>();
  // D-05: the MLEADERSTYLEs: one for every style a MULTILEADER uses, and the leader styles the drawing keeps.
  const extrasOf = (style: string) => leaderExtras(options.dimStyles?.find((r) => r.name === style));
  // A one-line leader is a LEADER, except in a style only MULTILEADERs have (it was one in the file it came from).
  const isMultiLeader = (e: DimensionEntity) => leaderInfo.has(e.id) && (!isPlainLeader(e) || callouts.insertOf.has(e.id) || !!extrasOf(leaderInfo.get(e.id)!.style)?.only);
  const mleaderStyles = new Map<string, string>();
  for (const name of [...drawnDims.filter(isMultiLeader).map((e) => leaderInfo.get(e.id)!.style), ...(options.dimStyles ?? []).filter((r) => leaderExtras(r)).map((r) => r.name)])
    if (!mleaderStyles.has(name)) mleaderStyles.set(name, next());
  const blockHandles = new Map([...plan.blocks].map(([name, b]) => [name.toUpperCase(), b.record] as const));
  const blockHandle = (name: string) => blockHandles.get(name.toUpperCase());
  const fontHandle = (name: string) => (name === "Standard" || options.textStyles?.some((s) => s.name === name) ? textStyleHandle(plan, name) : undefined);
  /** The record an arrow block or text style named by a DIMSTYLE has. */
  const nameHandle = (code: number, name: string) => (code === TEXT_STYLE ? fontHandle(name) : blockHandle(name));
  const mleaderDict = mleaderStyles.size > 0 ? next() : "";
  const groups = options.groups ?? [];
  const byId = new Map(groups.map((g) => [g.id, g]));
  const flat = (id: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const walk = (gid: string) => {
      if (seen.has(gid)) return;
      seen.add(gid);
      for (const m of byId.get(gid)?.members ?? []) {
        if (byId.has(m)) walk(m);
        else out.push(m);
      }
    };
    walk(id);
    return out;
  };
  // Group handles are fixed before the entities are written: AutoCAD wants every member to name its groups as persistent reactors.
  const groupHandles = new Map(groups.map((g) => [g.id, next()] as const));
  const reactorsOf = new Map<string, string[]>();
  for (const g of groups) for (const m of new Set(flat(g.id))) reactorsOf.set(m, [...(reactorsOf.get(m) ?? []), groupHandles.get(g.id)!]);
  // L-07: ids 2.. for each sheet's viewports (1 is the sheet's overall viewport); frozen layers as LAYER handles.
  const vpInfo = new Map<string, ViewportWriteInfo>();
  for (const s of paperSheets) {
    let id = 2;
    for (const e of s.entities) {
      if (e.type !== "viewport") continue;
      vpInfo.set(e.id, { id, status: id, frozen: (e.frozenLayers ?? []).map((name) => plan.layerHandles.get(name)).filter((x): x is string => !!x), scale, paperScale });
      id++;
    }
  }
  /**
   * The `ACAD` style-override XDATA of a dimension. Its DIMSTYLE is in the model's file units, so on a sheet measured in other
   * units DIMSCALE brings the sizes over, and DIMLFAC / DIMALTF keep the printed number; the dimension's own `scale` joins DIMSCALE.
   */
  const overrideXdata = (e: DimensionEntity, styleName: string): string => {
    const base = baseStyle(styleName);
    const own = e.overrides?.arrowBlock ? { ...e.overrides, arrowBlock: drawable(dimStyleOf(base, e.overrides)).arrowBlock } : e.overrides;
    const place = dimPlace.get(e.id) ?? { unit: scale, scale: 1 };
    const k = place.unit / scale;
    const sized = k * place.scale;
    if (Math.abs(k - 1) < 1e-12 && Math.abs(sized - 1) < 1e-12) return dstyleXdata(base, own, scale, nameHandle);
    const st = dimStyleOf(base, e.overrides);
    const measures = Math.abs(k - 1) >= 1e-12 && dimInfo.has(e.id);
    return dstyleXdata(base, { ...own, scale: st.scale * sized, ...(measures ? { lengthFactor: st.lengthFactor / k, altFactor: st.altFactor / k } : {}) }, scale, nameHandle);
  };
  // H-09: an associative hatch and its boundary objects name each other. Either may be written first, so a reference is a
  // placeholder until every handle is known. Ids inside a block body are local to it: `owner` is part of the key.
  const scopedHandles = new Map<string, string>();
  const hatchTies = planHatchTies(
    [
      [plan.h.modelSpaceBlockRecord, scaled],
      ...paperSheets.map((s, i) => [layoutPlans[i].record, s.entities] as const),
      ...blockDefs.map((d) => [plan.blocks.get(d.name)!.record, d.entities] as const),
    ],
    (e) => e.type !== "insert" || (defByName.has(e.block) && !callouts.absorbed.has(e.id)),
  );
  /** What each space and block holds, in file order, with its draw order. */
  const written = new Map<string, [handle: string, order: number][]>();
  const blockRecords = new Set([...plan.blocks.values()].map((b) => b.record));
  const attdefHandles = new Map<string, string>();
  /** The block content of a leader, from its insert as scaled for the space it is in. */
  const placedInserts = callouts.absorbed.size ? new Map([...scaled, ...paperAll].flatMap((e) => (callouts.absorbed.has(e.id) && e.type === "insert" ? [[e.id, e] as const] : []))) : new Map<string, InsertEntity>();
  const blockContent = (e: DimensionEntity): LeaderBlockContent | undefined => {
    const source = callouts.insertOf.get(e.id);
    const ins = source && placedInserts.get(source.id);
    if (!ins) return undefined;
    const name = dynExport.stateOf(ins)?.name ?? ins.block;
    const def = defByName.get(name);
    if (!def) return undefined;
    return {
      record: plan.blocks.get(name)!.record,
      insert: ins,
      attribs: insertAttribRecords(def, ins).map((a) => ({ handle: attdefHandles.get(`${name}|${a.tag}`)!, width: a.value.length * a.height, value: attributeToDxf(a.value) })),
    };
  };
  const write = (e: Entity, owner: string): string => {
    // Groups name drawing entities only; a block body's ids are its own and may repeat them.
    const inBlock = blockRecords.has(owner);
    if (!inBlock && callouts.absorbed.has(e.id)) return ""; // the leader it belongs to carries it
    const h = next();
    if (!inBlock) handleOf.set(e.id, h);
    const key = `${owner}|${e.id}`;
    scopedHandles.set(key, h);
    const drawn = written.get(owner);
    if (drawn) drawn.push([h, drawOrderOf(e)]);
    else written.set(owner, [[h, drawOrderOf(e)]]);
    let text: string;
    if (e.type === "hatch") {
      text = hatchEntity2018(e, h, owner, hatchTies.sources.get(key), options.layerRecords?.find((r) => r.name === layerOf(e))?.color);
    } else if (e.type === "insert") {
      const def = defByName.get(e.block);
      const dyn = dynExport.stateOf(e);
      const uDef = dyn ? defByName.get(dyn.name) : undefined;
      text = uDef && dyn ? insertEntity2018({ ...e, block: dyn.name }, uDef, h, owner, next, { block: e.block, params: dyn.params }) : def ? insertEntity2018(e, def, h, owner, next) : ""; // an insert of an unknown block draws nothing
    } else if (e.type === "viewport") {
      const info = vpInfo.get(e.id);
      if (!info) {
        text = "";
      } else {
        // A clipped window names a closed polyline as its boundary (group 340).
        const clipHandle = e.clip && e.clip.length >= 3 ? next() : undefined;
        const clipText = clipHandle
          ? entityDxf2018({ id: `${e.id}:clip`, type: "polyline", ...(e.layer !== undefined ? { layer: e.layer } : {}), points: e.clip!.map((p) => ({ x: p.x * paperScale, y: p.y * paperScale })), closed: true } satisfies PolylineEntity, clipHandle, owner, next)
          : "";
        text = viewportEntityText(e, h, owner, { ...info, ...(clipHandle ? { clip: clipHandle } : {}) }) + clipText;
      }
    } else if (e.type === "dimension" && tolStyle.has(e.id)) {
      text = `0\nTOLERANCE\n` + entityHead(h, owner, e) + toleranceRecordText(e, tolStyle.get(e.id)!) + overrideXdata(e, tolStyle.get(e.id)!) + entityXdataText(e);
    } else if (e.type === "dimension" && leaderInfo.has(e.id)) {
      const info = leaderInfo.get(e.id)!;
      if (!isMultiLeader(e)) {
        let annotation: string | null = null;
        let textRecord = "";
        if (info.text) {
          annotation = next();
          const place = leaderTextPlacement(e, info);
          textRecord = mtextEntity2018(
            { id: `${e.id}:t`, type: "mtext", ...(e.layer !== undefined ? { layer: e.layer } : {}), ...(e.color !== undefined ? { color: e.color } : {}), at: place.at, width: info.wrap, attachment: place.attachment, text: info.text.replace(/\r?\n/g, "\\P"), height: info.textHeight, rotation: 0 },
            annotation,
            owner,
          );
        }
        text = `0\nLEADER\n` + entityHead(h, owner, e) + leaderRecordText(e, info, annotation) + overrideXdata(e, info.style) + entityXdataText(e) + textRecord;
      } else {
        const st = dimStyleFor(e, dimHost);
        text = `0\nMULTILEADER\n` + entityHead(h, owner, e) + mleaderRecordText(e, info, mleaderStyles.get(info.style)!, blockHandle(leaderArrowBlock(drawable(st))), fontHandle(st.textStyle), blockContent(e)) + entityXdataText(e);
      }
    } else if (e.type === "dimension") {
      const info = dimInfo.get(e.id);
      text = info ? `0\nDIMENSION\n` + entityHead(h, owner, e) + dimensionRecordText(e, { blockName: info.block, style: info.style, textAt: info.textAt, measure: info.measure }) + overrideXdata(e, info.style) + entityXdataText(e) : "";
    } else {
      text = entityDxf2018(e, h, owner, next);
    }
    const reactors = [...((inBlock ? undefined : reactorsOf.get(e.id)) ?? []), ...(hatchTies.reactors.get(key) ?? [])];
    return reactors.length && text ? text.replace(`5\n${h}\n`, `5\n${h}\n102\n{ACAD_REACTORS\n${reactors.map((r) => `330\n${r}\n`).join("")}102\n}\n`) : text;
  };
  // D-10: DIMSTYLE records — every record of the table, plus any style a dimension names that the table lacks (a built-in preset's values, else the defaults).
  // A style that exists for leaders only is an MLEADERSTYLE, not a DIMSTYLE, unless something else came to use it.
  const byDimensions = new Set([options.currentDimStyle, ...drawnDims.filter((e) => !isMultiLeader(e)).map((e) => e.style || "Standard")]);
  const leaderOnly = (name: string) => !byDimensions.has(name) && !!extrasOf(name)?.only;
  const styleRecords: TableRecord[] = [...(options.dimStyles ?? [])];
  for (const info of [...dimInfo.values(), ...[...leaderInfo.values()].filter((i) => i.style !== "Standard"), ...[...tolStyle.values()].filter((s) => s !== "Standard").map((style) => ({ style }))]) {
    if (styleRecords.some((r) => r.name === info.style)) continue;
    const preset = DIM_STYLE_PRESETS.find((p) => p.name === info.style);
    styleRecords.push(preset ? dimStyleRecord(preset) : { ...dimStyleRecord(DEFAULT_DIM_STYLE), name: info.style });
  }
  const dimStyleVars = styleRecords.filter((r) => !leaderOnly(r.name)).map((r) => ({ name: r.name, vars: namesToHandles(dimStyleToDxf(drawable(dimStyleOf(r)), scale), nameHandle) }));
  const writeForeign = (list: readonly { rec: ForeignRecord; factor: number }[], owner: string): string => list.map((f) => foreignEntityText(f.rec, next(), owner, f.factor, foreignBlock.get(f.rec))).join("");
  const userBlocks = blockDefinitions2018(blockDefs, plan.blocks, next, write, (d, owner) => writeForeign(blockForeign.get(d.name) ?? [], owner), (block, tag, handle) => attdefHandles.set(`${block}|${tag}`, handle));

  // Infinite construction lines are drawing aids, not geometry: they stay out of the file (same rule as R12).
  const exported = scaled.filter((e) => !(e.type === "line" && e.infinite));
  const entitiesText = exported.map((e) => write(e, plan.h.modelSpaceBlockRecord)).join("") + writeForeign(foreign, plan.h.modelSpaceBlockRecord);

  // L-07: each sheet = its overall viewport, then its entities. The first sheet lives in ENTITIES (`67 1`), the others in their blocks.
  const layoutBodies = paperSheets.map((s, index) => {
    const lp = layoutPlans[index];
    let body = overallViewportText(lp.overall, lp.record, s.layout, paperScale) + s.entities.filter((e) => !(e.type === "line" && e.infinite)).map((e) => write(e, lp.record)).join("") + writeForeign(paperForeign[index], lp.record);
    if (index === 0) body = body.split("100\nAcDbEntity\n").join("100\nAcDbEntity\n67\n1\n");
    return body;
  });
  const resolve = (text: string): string => (hatchTies.sources.size > 0 ? text.replace(HANDLE_REF, (_, key: string) => scopedHandles.get(key) ?? "0") : text);
  const entitiesTextAll = resolve(entitiesText + (layoutBodies[0] ?? ""));

  const groupsPart = groupObjects(plan, groups, (g) => flat(g.id), handleOf, groupHandles);
  const blockExtras: Record<string, BlockExtras> = {};
  const pictures: string[] = [];
  for (const d of options.blocks ?? []) {
    const x: BlockExtras = {};
    if (d.explodable === false) x.explodable = false;
    if (d.scaleUniformly) x.scaleUniformly = true;
    if (d.description) x.description = d.description;
    if (d.units !== undefined) x.units = d.units;
    if (d.dynamic !== undefined) x.dynamic = d.dynamic;
    if (d.constraints?.length) x.constraints = [...d.constraints];
    if (d.table) x.table = d.table;
    Object.assign(x, annotativeData(d.entities));
    const inBlock = imageRefs(d.entities, pictures);
    if (Object.keys(inBlock).length) x.images = inBlock;
    if (Object.keys(x).length) blockExtras[d.name] = x;
  }
  // D-10: exact dimension fields and full style records (what DXF groups cannot hold) ride in the SKETCHOR record, keyed by the ids XDATA restores.
  const dimsData: Record<string, Partial<DimensionEntity>> = {};
  for (const e of [...entitiesIn, ...(options.layouts ?? []).flatMap((l) => l.entities)]) {
    if (e.type !== "dimension" || !(dimInfo.has(e.id) || leaderInfo.has(e.id) || tolStyle.has(e.id))) continue;
    const { id, type, name, layer, color, fill, linetype, lineweight, construction, transparency, space, ...rest } = e as DimensionEntity & { space?: string };
    void space; void id; void type; void name; void layer; void color; void fill; void linetype; void lineweight; void construction; void transparency;
    // A leader always carries its scale: the reader multiplies it by the file-unit conversion, which the exact record must undo.
    dimsData[e.id] = leaderInfo.has(e.id) ? { ...rest, scale: rest.scale ?? 1 } : rest;
  }
  const docData: SketchorDocData = { v: 1 };
  if (Object.keys(dimsData).length) docData.dims = dimsData;
  if (callouts.insertOf.size) docData.callouts = Object.fromEntries([...callouts.insertOf].map(([id, ins]) => [id, { ...ins }]));
  if (styleRecords.length) docData.dimStyles = styleRecords.map((r) => ({ ...r }));
  if (groups.length) docData.groups = [...groups];
  if (options.constraints?.length) docData.constraints = [...options.constraints];
  if (options.params?.length) docData.params = [...options.params];
  if (options.configurations?.length) docData.configurations = [...options.configurations];
  if (options.patterns?.length) docData.patterns = [...options.patterns];
  if (options.features?.length) docData.features = [...options.features];
  if (options.sketches?.length) docData.sketches = [...options.sketches];
  if (Object.keys(blockExtras).length) docData.blocks = blockExtras;
  // L-07: the exact layout records (plot style, attributes...), each viewport's own fields in mm, and the sheet set.
  if (paperSheets.length) {
    docData.paperUnits = "plot";
    docData.layouts = paperSheets.map((s) => ({ ...s.layout }));
    const vps: Record<string, Record<string, unknown>> = {};
    for (const l of options.layouts ?? []) {
      for (const e of l.entities) {
        if (e.type !== "viewport") continue;
        const { id, type, name, layer, color, fill, linetype, lineweight, construction, transparency, ...rest } = e;
        void id; void type; void name; void layer; void color; void fill; void linetype; void lineweight; void construction; void transparency;
        vps[e.id] = rest;
      }
    }
    if (Object.keys(vps).length) docData.viewports = vps;
  }
  {
    Object.assign(docData, annotativeData(entitiesIn));
    if (options.annotation && Object.keys(options.annotation).length) docData.annotation = { ...options.annotation };
  }
  if (options.sheetSet && Object.keys(options.sheetSet).length) docData.sheetSet = { ...options.sheetSet };
  const hatches: Record<string, string[]> = {};
  // Only what the HATCH record itself could not say: a file another program changed must not get a dropped association back.
  for (const [owner, list] of [[plan.h.modelSpaceBlockRecord, scaled], ...paperSheets.map((s, i) => [layoutPlans[i].record, s.entities] as const)] as const)
    for (const e of list) if (e.type === "hatch" && e.associative && e.sources?.length && !hatchTies.sources.has(`${owner}|${e.id}`)) hatches[e.id] = [...e.sources];
  if (Object.keys(hatches).length) docData.hatches = hatches;
  const images = imageRefs([...entitiesIn, ...(options.layouts ?? []).flatMap((l) => l.entities)], pictures);
  if (Object.keys(images).length) docData.images = images;
  if (pictures.length) docData.pictures = pictures;
  const equations: NonNullable<SketchorDocData["equations"]> = {};
  for (const e of entities) if (e.type === "spline" && e.equation) equations[e.id] = e.equation;
  if (Object.keys(equations).length) docData.equations = equations;
  const mleader = mleaderDict
    ? {
        dict: mleaderDict,
        text: mleaderStyleObjects(
          mleaderDict,
          plan.h.rootDict,
          [...mleaderStyles].map(([name, handle]) => ({ handle, record: baseStyle(name) ?? { name } })),
          scale,
          blockHandle,
          fontHandle,
        ),
      }
    : null;
  // H-08: a space or block somebody arranged (any draw order but the default) gets a SORTENTSTABLE.
  const xdicts = new Map<string, string>();
  let sortents = "";
  for (const [owner, list] of written) {
    if (!list.some(([, order]) => order !== 0)) continue;
    const dict = next();
    xdicts.set(owner, dict);
    sortents += sortentsText(dict, next(), owner, list.map(([h]) => h));
  }
  const objects = objectsSection(plan, groupsPart, Object.keys(docData).length > 1 ? docData : null, mleader, layoutPlans, paperInch, foreignObjects, sortents);

  // Tables allocate handles for their extra records, so build them before $HANDSEED is read.
  const tablesText = tablesSection(plan, layers, blockDefs, options.textStyles, dimStyleVars, layoutPlans, scale, options.layerRecords, xdicts);
  return (
    header(insUnits, bounds, plan.alloc.seed(), options.currentDimStyle || "Standard", customPropertiesHeader(documentCustomProperties(options.params, options.sheetSet))) +
    `0\nSECTION\n2\nCLASSES\n${[...new Map(allForeign.filter((f) => f.cls).map((f) => [f.type.toUpperCase(), f] as const)).values()].map(foreignClassText).join("")}${usedClassesText([tablesText, objects, entitiesTextAll, userBlocks, ...layoutBodies], new Set(allForeign.filter((f) => f.cls).map((f) => f.type.toUpperCase())))}0\nENDSEC\n` +
    tablesText +
    blocksSection(plan, resolve(userBlocks), layoutPlans, layoutBodies.map(resolve)) +
    `0\nSECTION\n2\nENTITIES\n${entitiesTextAll}0\nENDSEC\n` +
    objects +
    `0\nEOF\n`
  );
}

export { pair };
