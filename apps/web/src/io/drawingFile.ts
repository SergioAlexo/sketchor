import { emitFileSaved } from "./savedFiles";
import { androidSave, isAndroidApp, pickerAccept } from "../android/androidBridge";
import { hasFeatures, isModelled, openSketchOf, sketchIdOf, sketchList, readSketchorFile, writeSketchorFile, foreignLossMessage, MM_PER_INSUNIT, type BlockDefinition, type LayerRecord, importPdf, fcstdContents, importFcstd, importKicad, type ForeignRecord, type TextStyle, decodeDxfBytes, sizeWarning, entitiesToDxf, entitiesToDxf2018, entitiesToEps, entitiesToEpsFile, entitiesToSvgDocument, flattenInserts, modelEntities, layoutList, layoutEntities, sheetSetAttributes, annotationViewOf, shownIn, withByLayerStyle } from "@sketchor/core";
import { dwgUnreadable, dwgToDxfText } from "../browser/dwgImport";
import { isModelFile, isPreviewOnlyFile, loadModel, modelFormatOf } from "../model3d/stepImport";
import { mcadPreviewUrl, openPreviewTab, pngUrl } from "./mcadPreview";
import { IAM_MESSAGES } from "../model3d/iamModel";
import { pickPartFolder, type PartFolder } from "./partFolder";
import { coreText } from "../i18n/coreText";
import { acceptList, allExtensions, formatOf, overlayFilter } from "./formats";
import { importEpsBlob } from "./epsImport";
import { currentVersion } from "../update/updateService";
import {
  adoptDocument,
  doc,
  type DocSession,
  finishSessionSave,
  getActiveSession,
  getSessions,
  importDxfText,
  importEntities,
  importEpsResult, importSketchResult,
  importSvgText,
  overlayEpsResult,
  overlaySvgText,
  isModelSession,
  openIntoSession,
  saveBlockEdit,
  openModelIntoSession,
  overlayDxfText,
  overlayEntities,
  useApp,
} from "../state/store";
import { displayUnitToDxfCode, factorFromMm } from "../units";
import { reportError, track } from "../metrics/metrics";
import { t } from "../i18n";

/**
 * Save / open of Sketchor's supported drawing formats: DXF and SVG for
 * both directions, plus DWG import (read-only — see dwgImport.ts and
 * NOTICE.md for why there's no DWG export) and STEP/IGES 3D models
 * (view-only, in their own tab — see model3d/).
 *
 * Prefers the File System Access API (`showSaveFilePicker` / `showOpenFilePicker`),
 * which is available both in Chromium browsers and in Tauri's WebView2, so the
 * same code path serves the web app and the desktop shell. Falls back to a
 * download / hidden `<input type=file>` where the API is missing.
 */

export type SaveFormat = "sketchor" | "dxf" | "dxf-r12" | "dxf-r12-blocks" | "svg" | "svg-laser" | "eps" | "eps-preview";

const saveFormats = (): Record<SaveFormat, { mime: string; description: string }> => ({
  sketchor: { mime: "application/x-sketchor+json", description: t("filetype.sketchor") },
  dxf: { mime: "application/dxf", description: t("filetype.dxf") },
  "dxf-r12": { mime: "application/dxf", description: t("filetype.dxfR12") },
  "dxf-r12-blocks": { mime: "application/dxf", description: t("filetype.dxfR12Blocks") },
  svg: { mime: "image/svg+xml", description: t("filetype.svg") },
  "svg-laser": { mime: "image/svg+xml", description: t("filetype.svgLaser") },
  eps: { mime: "application/postscript", description: t("filetype.eps") },
  "eps-preview": { mime: "application/postscript", description: t("filetype.epsPreview") },
});

/**
 * Which DXF flavour a plain "Save"/"Save As DXF" writes (X-01): AC1032
 * ("DXF 2018") by default — what modern CAD expects, with handles and
 * entity-name XDATA that round-trips through Sketchor itself — except a
 * file **opened** as R12 saves back as R12, since CAM/laser shops that hand
 * out R12 files generally want flat geometry back, not a format upgrade.
 * `dxf-r12` (an explicit "Save As DXF R12") always writes R12 regardless of
 * what the tab was opened from.
 */
const dxfSourceVersions = new Map<string, "r12" | "2018">();

/** Reads `$ACADVER` out of a DXF's HEADER section without a full parse. */
function detectDxfVersion(text: string): "r12" | "2018" {
  const m = text.match(/\$ACADVER\s*\n\s*1\s*\n\s*(AC\d+)/);
  // AC1009 and older are R12-and-earlier (all geometry, no handles/tables
  // worth preserving); anything from AC1012 (R13) on gets the modern writer.
  return m && m[1] <= "AC1009" ? "r12" : "2018";
}

/** Call after a DXF has been loaded into the active tab, so a later plain Save writes back in the same flavour. */
export function bindDxfVersion(text: string): void {
  dxfSourceVersions.set(activeSessionId(), detectDxfVersion(text));
}

// Minimal shape of the File System Access API we use — declared locally so we
// don't need the `@types/wicg-file-system-access` package. Supported by
// Chromium browsers and Tauri's WebView2.
interface PickerType {
  description?: string;
  accept: Record<string, string[]>;
}
interface FsWritable {
  write(data: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
interface FsFileHandle {
  name: string;
  createWritable(): Promise<FsWritable>;
  getFile(): Promise<File>;
}
interface WindowWithFS extends Window {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    types?: PickerType[];
  }) => Promise<FsFileHandle>;
  showOpenFilePicker?: (opts: {
    multiple?: boolean;
    types?: PickerType[];
  }) => Promise<FsFileHandle[]>;
}

const openTypes = (): PickerType[] => [
  { description: t("filetype.open"), accept: { "application/octet-stream": allExtensions().map((e) => `.${e}`) } },
];
const OPEN_ACCEPT = acceptList();

function serialize(format: SaveFormat): string | Uint8Array {
  if (format === "sketchor") return writeSketchorFile(doc, { app: currentVersion(), insUnits: displayUnitToDxfCode(useApp.getState().displayUnit) });
  // B-08: real blocks go to AC1032 DXF, plain SVG and "DXF R12 (keeps blocks)". Plain R12 is what CAM/laser shops read flat
  // (and a tab opened from an R12 file saves back flat), laser SVG goes to software that does not follow <use>, and EPS has no
  // block concept, so those stay flattened on purpose.
  const blocks = doc.records("blocks") as BlockDefinition[];
  const r12 = format === "dxf-r12" || format === "dxf-r12-blocks" || (format === "dxf" && dxfSourceVersions.get(activeSessionId()) === "r12");
  const keepBlocks = blocks.length > 0 && (!r12 || format === "dxf-r12-blocks") && format !== "svg-laser" && format !== "eps" && format !== "eps-preview";
  const model = modelEntities(doc); // paper-space entities live in layouts (L-01); DXF layouts are L-07
  // D-08: DXF keeps paper sizes plus the annotative flags; SVG and EPS have neither, so they get the drawn size.
  const dxf = format === "dxf" || format === "dxf-r12" || format === "dxf-r12-blocks";
  const view = dxf ? null : annotationViewOf(doc.settings, { layout: null });
  const drawn = view ? model.flatMap((e) => shownIn(e, view) ?? []) : model;
  const flat = keepBlocks ? drawn : flattenInserts(doc, drawn);
  // SV-05: SVG and EPS have no layer table to defer to, so BYLAYER linetype and lineweight are written out.
  const entities = dxf ? flat : withByLayerStyle(doc, flat);
  if (format === "eps" || format === "eps-preview") {
    // EPS has no blocks (flattened above). Text-only for plain EPS; the preview variant is a binary DOS-EPS file.
    const title = defaultSaveName(format).replace(/\.eps$/i, "");
    const textStyles = doc.records("textStyles") as TextStyle[];
    return format === "eps" ? entitiesToEps(entities, { title, textStyles }) : entitiesToEpsFile(entities, { title, tiffPreview: true, textStyles });
  }
  if (dxf) {
    const displayUnit = useApp.getState().displayUnit;
    // Stored coordinates are always millimeters — rescale to match the
    // declared unit so the file's numbers represent real-world size.
    const insUnits = displayUnitToDxfCode(displayUnit);
    const scale = factorFromMm(displayUnit);
    return r12 ? entitiesToDxf(entities, insUnits, scale, keepBlocks ? blocks : undefined, doc.records("layers") as LayerRecord[]) : entitiesToDxf2018(entities, { insUnits, scale, textStyles: doc.records("textStyles") as TextStyle[], dimStyles: doc.records("dimStyles"), ...(doc.settings.currentDimStyle ? { currentDimStyle: doc.settings.currentDimStyle } : {}), ...(keepBlocks ? { blocks } : {}), groups: doc.groups(), constraints: doc.constraints(), params: doc.records("params"), configurations: doc.records("configurations"), patterns: doc.records("patterns"), ...(oneSketch() ? { features: doc.records("features"), sketches: doc.records("sketches") } : {}), foreign: doc.records("foreign") as ForeignRecord[], layerRecords: doc.records("layers") as LayerRecord[], layouts: layoutList(doc).map((layout) => ({ layout, entities: layoutEntities(doc, layout.name) })), sheetSet: sheetSetAttributes(doc), ...(doc.settings.colorNames ? { colorNames: doc.settings.colorNames } : {}), annotation: { ...(doc.settings.annotationScale ? { scale: doc.settings.annotationScale } : {}), ...(doc.settings.annotationScales ? { scales: doc.settings.annotationScales } : {}), ...(doc.settings.annoAllVisible !== undefined ? { allVisible: doc.settings.annoAllVisible } : {}) } });
  }
  // True physical size: inches only when the tab works in inches/feet.
  const displayUnit = useApp.getState().displayUnit;
  return entitiesToSvgDocument(entities, { unit: displayUnit === "in" || displayUnit === "ft" ? "in" : "mm", mode: format === "svg-laser" ? "laser" : "document", textStyles: doc.records("textStyles") as TextStyle[], ...(keepBlocks ? { blocks: blocks.map((b) => ({ ...b, entities: withByLayerStyle(doc, b.entities, true) })) } : {}) });
}

/** The last {@link dxfLoss} message shown in each tab. */
const lossShown = new Map<string, string>();

/** Every format but .sketchor holds one flat drawing: of several sketches, the open one. */
const oneSketch = (): boolean => sketchList(doc).length === 1 && doc.all().every((e) => sketchIdOf(e) === sketchList(doc)[0].id);

/** What saving in this format leaves out, as sentences for the user: the 3D features (MD-04b), and what {@link dxfLoss} finds. */
function lostIn(format: SaveFormat): string | null {
  const features = format !== "sketchor" && !getActiveSession().blockEdit && hasFeatures(doc) ? t("notice.featuresLeftOut") : null;
  const others = format !== "sketchor" && !getActiveSession().blockEdit && !oneSketch() ? t("notice.oneSketchSaved", { name: sketchList(doc).find((s) => s.id === openSketchOf(doc))?.name ?? "" }) : null;
  return [others, features, dxfLoss(format)].filter(Boolean).join(" ") || null;
}

/** X-09: what a DXF save leaves out of the opened file (objects Sketchor only carries along), as a sentence for the user. */
function dxfLoss(format: SaveFormat): string | null {
  if (format !== "dxf" && format !== "dxf-r12" && format !== "dxf-r12-blocks") return null;
  const r12 = format !== "dxf" || dxfSourceVersions.get(activeSessionId()) === "r12";
  const insUnits = displayUnitToDxfCode(useApp.getState().displayUnit);
  const kept = [...(doc.records("foreign") as ForeignRecord[]), ...(doc.records("blocks") as BlockDefinition[]).flatMap((b) => b.foreign ?? [])];
  return foreignLossMessage(kept, r12 ? "r12" : insUnits, MM_PER_INSUNIT, insUnits === 1 || insUnits === 2 ? 1 : 4);
}

/* ----------------------------- save targets ----------------------------- */

/**
 * The real file a tab is bound to, so a plain "Save" overwrites the drawing
 * the user actually opened instead of reprompting for a location.
 *
 * Two flavours, because a file reaches a tab two different ways:
 * - `handle` — picked through the File System Access API (Ctrl+O, Save As,
 *   or a folder chosen in the file browser on the web build).
 * - `path` — a native path from the desktop build: the file browser's folder
 *   listing and the OS file association both hand us a path, never a handle.
 *   Written back through the `write_drawing_file` Tauri command.
 *
 * Keyed by session id rather than stored on DocSession to avoid a circular
 * import (store.ts doesn't need to know about file handles).
 */
export type SaveTarget =
  | { kind: "handle"; handle: FsFileHandle; format: SaveFormat; name: string }
  | { kind: "path"; path: string; format: SaveFormat; name: string };

/** Each with the tab's `loads` at the time: another file loaded into the same tab ends the binding (see {@link activeSaveTarget}). */
const saveTargets = new Map<string, { target: SaveTarget; loads: number }>();

function bindTarget(session: DocSession, target: SaveTarget): void {
  saveTargets.set(session.id, { target, loads: session.loads ?? 0 });
}

/** Binds the active tab to the file it was just loaded from - unless nothing could be read from it, when a Save must ask first instead of overwriting the file with an empty drawing. */
function bindLoaded(target: SaveTarget): void {
  if (doc.all().length === 0 && doc.records("blocks").length === 0) return;
  bindTarget(getActiveSession(), target);
}

/** The format a filename implies, or null when it isn't something we can write (DWG, 3D models). */
function writableFormat(name: string): SaveFormat | null {
  const f = formatOf(name);
  if (f && !f.writable) return null; // DWG is import-only, 3D models are view-only
  return f?.ext[0] === "sketchor" ? "sketchor" : f?.ext[0] === "svg" ? "svg" : f?.ext[0] === "eps" ? "eps" : "dxf";
}

function activeSessionId(): string {
  return useApp.getState().activeSessionId;
}

/** The file the active tab would overwrite on a plain Save, or null if it has none yet. */
export function activeSaveTarget(): SaveTarget | null {
  const session = getActiveSession();
  const bound = saveTargets.get(session.id);
  return bound && bound.loads === (session.loads ?? 0) ? bound.target : null;
}

/**
 * Binds the active tab to a file opened by full native path (desktop file
 * browser, or a drawing opened from Explorer). Call after the drawing has
 * been loaded, so `activeSessionId` is the tab it landed in.
 */
export function bindSavePath(path: string, name = path.split(/[\\/]/).pop() ?? path): void {
  const format = writableFormat(name);
  if (!format) return;
  bindLoaded({ kind: "path", path, format, name });
}

/** Binds the active tab to a File System Access handle (web file browser / pickers). */
export function bindSaveHandle(handle: FsFileHandle): void {
  const format = writableFormat(handle.name);
  if (!format) return;
  bindLoaded({ kind: "handle", handle, format, name: handle.name });
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function writeTarget(target: SaveTarget, text: string | Uint8Array): Promise<void> {
  if (target.kind === "handle") {
    const writable = await target.handle.createWritable();
    try {
      await writable.write(text);
      await writable.close();
    } catch (err) {
      await writable.abort?.().catch(() => undefined); // the file keeps its old content
      throw err;
    }
    emitFileSaved({ name: target.name, handle: target.handle });
    return;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  if (typeof text === "string") await invoke("write_drawing_file", { path: target.path, contents: text });
  else await invoke("write_drawing_bytes", { path: target.path, base64: toBase64(text) });
  // Tell the file browser: its cached text/thumbnail/size for this file are now stale.
  emitFileSaved({ name: target.name, path: target.path });
}

function noticeSaved(sessionId: string, name: string, lost: string | null): void {
  // Said once per tab, not on every Ctrl+S.
  if (lost && lossShown.get(sessionId) !== lost) {
    lossShown.set(sessionId, lost);
    useApp.getState().setFileWarnings([lost]);
  }
  useApp.getState().setSaveNotice({ kind: "saved", message: t("notice.saved", { name }), at: Date.now() });
}

/**
 * - "save": overwrite the tab's bound file silently if there is one;
 *   otherwise behaves like "save-as" (nothing to overwrite yet).
 * - "save-as": always prompts for a location and becomes the tab's file for
 *   future plain saves.
 * - "save-copy": always prompts for a location but leaves the tab bound to
 *   whatever file it already had (a branch-off, not a switch).
 */
export type SaveMode = "save" | "save-as" | "save-copy";

/**
 * What the save dialog should be pre-filled with: the tab's own filename,
 * re-extensioned for the format being written, so saving an opened
 * `bracket.dxf` suggests `bracket.dxf` (or `bracket.svg`) rather than a
 * generic `drawing.dxf`. Falls back to `drawing.<fmt>` for a tab that has
 * never been named (an untouched "Untitled-1").
 */
/** The real file extension for a {@link SaveFormat} — "dxf" and "dxf-r12" are both plain `.dxf` files, "svg" and "svg-laser" both `.svg`. */
function fileExtension(format: SaveFormat): string {
  return format === "dxf-r12" || format === "dxf-r12-blocks" ? "dxf" : format === "svg-laser" ? "svg" : format === "eps-preview" ? "eps" : format;
}

function defaultSaveName(format: SaveFormat): string {
  const target = activeSaveTarget();
  const base = target?.name ?? getSessions().find((s) => s.id === activeSessionId() && s.named)?.name;
  const ext = fileExtension(format);
  if (!base) return `drawing.${ext}`;
  return `${base.replace(/\.(sketchor|dxf|svg|dwg|eps|ai|pdf|fcstd|kicad_pcb|step|stp|iges|igs)$/i, "")}.${ext}`;
}

/** Saves the current drawing as DXF or SVG. No-op if the location prompt is cancelled. */
export async function saveDrawing(format: SaveFormat, suggestedName?: string, mode: SaveMode = "save"): Promise<void> {
  if (getActiveSession().blockEdit && mode === "save") {
    // A block-editor tab saves into its drawing's block table (B-04), not to a file.
    const err = saveBlockEdit();
    if (err) useApp.getState().setSaveNotice({ kind: "error", message: err, at: Date.now() });
    return;
  }
  if (isModelSession(getActiveSession())) {
    // A model tab has no drawing behind it; saving would write an empty DXF.
    useApp.getState().setSaveNotice({ kind: "error", message: t("notice.modelViewOnly"), at: Date.now() });
    return;
  }
  const { mime, description } = saveFormats()[format];
  const w = window as WindowWithFS;
  const session = getActiveSession();
  const revision = session.doc.revision;
  const name = suggestedName ?? defaultSaveName(format);
  /** Says so rather than leaving a save that looks simply ignored. */
  const failed = (err: unknown, file: string, target: string) => {
    useApp.getState().setSaveNotice({ kind: "error", message: t("notice.cantWrite", { name: file }), at: Date.now() });
    reportError(err, "save", { format, target });
  };
  let text: string | Uint8Array;
  let lost: string | null;
  try {
    text = serialize(format);
    lost = lostIn(format);
  } catch (err) {
    failed(err, name, "none");
    return;
  }
  /** A copy leaves the tab as it was: its own file, name and unsaved changes. So does a block written out to a file - its editor is saved only into its drawing. */
  const finish = (file: string) => {
    if (mode !== "save-copy" && !session.blockEdit) finishSessionSave(file, session.id, revision);
    noticeSaved(session.id, file, lost);
    track("file_saved", { format, mode });
  };

  if (mode === "save") {
    const target = activeSaveTarget();
    if (target && target.format === format) {
      try {
        await writeTarget(target, text);
        finish(target.name);
        return;
      } catch (err) {
        // Target went stale (file moved/deleted, permission revoked): say so, then ask for another place.
        failed(err, target.name, target.kind);
      }
    }
  }

  if (typeof w.showSaveFilePicker === "function") {
    let file = name;
    try {
      const handle = await w.showSaveFilePicker({
        suggestedName: name,
        types: [{ description, accept: { [mime]: [`.${fileExtension(format)}`] } }],
      });
      file = handle.name;
      const target: SaveTarget = { kind: "handle", handle, format, name: handle.name };
      await writeTarget(target, text);
      if (mode !== "save-copy" && !session.blockEdit) bindTarget(session, target);
      finish(handle.name);
    } catch (err) {
      // The user dismissing the picker throws AbortError — treat as a no-op.
      if ((err as DOMException)?.name !== "AbortError") failed(err, file, "handle");
    }
    return;
  }

  if (isAndroidApp()) {
    // The system dialog can be cancelled, so only report a save it confirmed.
    const saved = await androidSave(name, new Blob([text as BlobPart], { type: mime }));
    if (saved === null) return;
    finish(saved);
    return;
  }

  // Fallback (no File System Access API): trigger a browser download — there's
  // no real file handle to keep, so every save here prompts a download regardless of mode.
  const blob = new Blob([text as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
  finish(name);
}

/** What a drawing without a file of its own is saved as: DXF, unless that would lose its 3D features. */
const firstFormat = (): SaveFormat => (isModelled(doc) ? "sketchor" : "dxf");

/** Plain "Save": overwrites the active tab's bound file in its own format, or asks for one in {@link firstFormat}. */
export async function saveCurrent(): Promise<void> {
  const target = activeSaveTarget();
  await saveDrawing(target?.format ?? firstFormat(), undefined, "save");
}

/** "Save As": always prompts, pre-filled with the current file's name, and rebinds the tab to the result. */
export async function saveAs(format: SaveFormat = activeSaveTarget()?.format ?? firstFormat()): Promise<void> {
  await saveDrawing(format, undefined, "save-as");
}

/**
 * Opens a STEP/IGES model from its raw bytes in a 3D viewer tab. The tab
 * shows immediately and fills in when the (worker-side, cached) read
 * finishes. `buffer` is consumed.
 */
export function openModelBytes(name: string, buffer: ArrayBuffer, folder: PartFolder | null = null): void {
  if (isPreviewOnlyFile(name)) return openPreviewTab(name, new Uint8Array(buffer));
  if (modelFormatOf(name) === "iam") return openInventorAssembly(name, buffer, folder);
  if (modelFormatOf(name) === "fcstd") return void openFreecad(name, buffer);
  // Taken now: the bytes move to the worker. An Inventor part whose geometry cannot be read still shows its picture.
  const preview = modelFormatOf(name) === "ipt" ? mcadPreviewUrl(new Uint8Array(buffer)) : null;
  openLoadedModel(name, buffer, preview);
}

function openLoadedModel(name: string, buffer: ArrayBuffer, preview: string | null, sketches: (() => void) | null = null): void {
  const loading = loadModel(name, buffer, "open");
  openModelIntoSession(name, loading, preview, sketches);
  // Once it's in, make sure it has a preview — in the in-app cache and, on
  // the desktop, mirrored for Explorer's file icon (see modelThumbnail.ts).
  loading.then(
    (model) => import("../model3d/modelThumbnail").then(({ ensureThumbnail }) => ensureThumbnail(model)),
    () => undefined,
  ).catch(() => undefined);
}

/** FM-02: an assembly with the folder its parts are in, or a tab that asks for that folder. */
function openInventorAssembly(name: string, buffer: ArrayBuffer, folder: PartFolder | null): void {
  const preview = mcadPreviewUrl(new Uint8Array(buffer));
  const ask = async () => {
    try {
      const picked = await pickPartFolder();
      if (picked) openInventorAssembly(name, buffer, picked);
    } catch (err) {
      useApp.getState().setSaveNotice({ kind: "error", message: t("notice.couldNotOpen", { name, error: (err as Error).message }), at: Date.now() });
    }
  };
  const loading = folder?.files.length
    ? loadModel(name, buffer.slice(0), "open", undefined, folder)
    : Promise.reject(Object.assign(new Error(coreText(folder ? IAM_MESSAGES.noneFound : IAM_MESSAGES.needParts)), { name: "NeedParts" }));
  openModelIntoSession(name, loading, preview, null, () => void ask());
}

/** FM-01: a FreeCAD file's 3D objects open as a model with a button for its sketches; a file of sketches only opens as a drawing. */
async function openFreecad(name: string, buffer: ArrayBuffer): Promise<void> {
  const bytes = new Uint8Array(buffer);
  const has = await fcstdContents(bytes);
  if (has.sketches && !has.solids) {
    const fc = await importFcstd(bytes);
    openIntoSession(name, () => importSketchResult(fc.entities, fc.constraints, fc.warnings));
    return;
  }
  // Read now: the bytes move to the worker.
  const fc = has.sketches ? await importFcstd(bytes) : null;
  const sketchTab = t("model.sketchesTab", { name: name.replace(/\.fcstd$/i, "") });
  const openSketches = fc && !fc.error ? () => openIntoSession(sketchTab, () => importSketchResult(fc.entities, fc.constraints, fc.warnings)) : null;
  openLoadedModel(name, buffer, has.thumbnail ? pngUrl(has.thumbnail) : null, openSketches);
}

// Debug / automation hook, alongside the drawing ones in state/store.ts.
window.sketchor.openModel = (name, buffer) => openModelBytes(name, buffer);

/** A DXF `File` as text, decoded as UTF-8 or its declared codepage (see `decodeDxfBytes`). */
export async function fileDxfText(file: File): Promise<string> {
  return decodeDxfBytes(new Uint8Array(await file.arrayBuffer()));
}

/** Loads the text of a `.sketchor` file into a tab; one that cannot be read gives an empty tab with the reason. */
export function openSketchorText(name: string, text: string): void {
  const read = readSketchorFile(text);
  openIntoSession(name, () => ("error" in read ? importEntities([], [read.error]) : adoptDocument(read.doc, read.warnings)));
}

/** Loads a DXF/SVG/DWG `File` into a tab (opening or reusing one — see openIntoSession), or a STEP/IGES into a viewer tab. */
export async function loadDrawingFile(name: string, file: File): Promise<void> {
  await loadDrawingFileInner(name, file);
  // F-10: a big 2D file opens as usual, with a note on the import banner.
  const warn = isModelFile(name) ? null : sizeWarning(name, file.size);
  if (warn) {
    const app = useApp.getState();
    app.setFileWarnings([warn, ...app.fileWarnings]);
  }
}

async function loadDrawingFileInner(name: string, file: File): Promise<void> {
  if (isModelFile(name)) {
    openModelBytes(name, await file.arrayBuffer());
  } else if (/\.sketchor$/i.test(name)) {
    openSketchorText(name, await file.text());
  } else if (/\.svg$/i.test(name)) {
    const text = await file.text();
    openIntoSession(name, () => importSvgText(text));
  } else if (/\.(eps|ai)$/i.test(name)) {
    const eps = await importEpsBlob(file);
    openIntoSession(name, () => importEpsResult(eps.entities, eps.warnings));
  } else if (/\.pdf$/i.test(name)) {
    const pdf = importPdf(new Uint8Array(await file.arrayBuffer()));
    openIntoSession(name, () => importEpsResult(pdf.entities, pdf.warnings));
  } else if (/\.kicad_pcb$/i.test(name)) {
    const board = importKicad(new Uint8Array(await file.arrayBuffer()));
    openIntoSession(name, () => importEpsResult(board.entities, board.warnings));
  } else if (/\.dwg$/i.test(name)) {
    const text = await dwgToDxfText(await file.arrayBuffer());
    openIntoSession(name, () => (text ? importDxfText(text) : importEntities([], [dwgUnreadable()])));
  } else {
    const text = await fileDxfText(file);
    openIntoSession(name, () => importDxfText(text));
    bindDxfVersion(text);
  }
}

/** Opens a DXF/SVG/DWG file into the canvas, or a STEP/IGES model into a viewer tab. No-op if cancelled. */
export async function openDrawing(): Promise<void> {
  const w = window as WindowWithFS;

  if (typeof w.showOpenFilePicker === "function") {
    try {
      const [handle] = await w.showOpenFilePicker({ multiple: false, types: openTypes() });
      if (!handle) return;
      const file = await handle.getFile();
      await loadDrawingFile(handle.name, file);
      // DWG has no export path (read-only), so bindSaveHandle ignores it and
      // Save falls through to a prompt.
      bindSaveHandle(handle);
    } catch (err) {
      if ((err as DOMException)?.name !== "AbortError") throw err;
    }
    return;
  }

  // Fallback: a hidden file input.
  await new Promise<void>((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = pickerAccept(OPEN_ACCEPT);
    input.onchange = async () => {
      const file = input.files?.[0];
      if (file) await loadDrawingFile(file.name, file);
      resolve();
    };
    input.oncancel = () => resolve();
    input.click();
  });
}

/**
 * Overlays a DXF/SVG/DWG `File` onto the current drawing, on a new layer
 * named after the file — added geometry, not a replacement, so the tab's
 * own file binding and saved unit are untouched. Meant for comparing two
 * revisions of the same drawing: open the base one normally, then overlay
 * the other and toggle its layer to spot what changed.
 */
export async function overlayDrawingFile(name: string, file: File): Promise<{ count: number; warnings: string[]; layer: string }> {
  const label = name.replace(/\.(sketchor|dxf|svg|dwg|eps|ai|pdf|fcstd|kicad_pcb)$/i, "");
  if (/\.fcstd$/i.test(name)) {
    const fc = await importFcstd(new Uint8Array(await file.arrayBuffer()));
    return overlayEpsResult(fc.entities, fc.warnings, label);
  }
  if (isModelFile(name)) {
    const warnings = [t("notice.modelOverlay")];
    useApp.getState().setFileWarnings(warnings);
    return { count: 0, warnings, layer: label };
  }
  if (/\.sketchor$/i.test(name)) {
    const read = readSketchorFile(await file.text());
    if ("error" in read) {
      useApp.getState().setFileWarnings([read.error]);
      return { ...overlayEntities([], label), warnings: [read.error] };
    }
    return overlayEpsResult(flattenInserts(read.doc, modelEntities(read.doc)), read.warnings, label);
  }
  if (/\.svg$/i.test(name)) {
    const text = await file.text();
    return overlaySvgText(text, label);
  }
  if (/\.(eps|ai)$/i.test(name)) {
    const eps = await importEpsBlob(file);
    return overlayEpsResult(eps.entities, eps.warnings, label);
  }
  if (/\.pdf$/i.test(name)) {
    const pdf = importPdf(new Uint8Array(await file.arrayBuffer()));
    return overlayEpsResult(pdf.entities, pdf.warnings, label);
  }
  if (/\.kicad_pcb$/i.test(name)) {
    const board = importKicad(new Uint8Array(await file.arrayBuffer()));
    return overlayEpsResult(board.entities, board.warnings, label);
  }
  if (/\.dwg$/i.test(name)) {
    const text = await dwgToDxfText(await file.arrayBuffer());
    if (text) return overlayDxfText(text, label);
    useApp.getState().setFileWarnings([dwgUnreadable()]);
    return { ...overlayEntities([], label), warnings: [dwgUnreadable()] };
  }
  const text = await fileDxfText(file);
  return overlayDxfText(text, label);
}

/** Opens a file picker and overlays the chosen DXF/SVG/DWG onto the current drawing (see {@link overlayDrawingFile}). No-op if cancelled. */
export async function overlayDrawing(): Promise<{ count: number; warnings: string[]; layer: string } | null> {
  const w = window as WindowWithFS;

  if (typeof w.showOpenFilePicker === "function") {
    try {
      const [handle] = await w.showOpenFilePicker({ multiple: false, types: openTypes() });
      if (!handle) return null;
      const file = await handle.getFile();
      return await overlayDrawingFile(handle.name, file);
    } catch (err) {
      if ((err as DOMException)?.name !== "AbortError") throw err;
      return null;
    }
  }

  // Fallback: a hidden file input.
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = pickerAccept(acceptList(overlayFilter));
    input.onchange = async () => {
      const file = input.files?.[0];
      resolve(file ? await overlayDrawingFile(file.name, file) : null);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
