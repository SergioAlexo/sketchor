/**
 * F-09 — the one table of file formats Sketchor knows. The Open dialogs,
 * the file browser's picker and mime types, "can this be saved back" and the
 * model/drawing split all read it, and `formats.test.ts` checks that the
 * places that can't import it (tauri.conf.json fileAssociations, the Explorer
 * thumbnailer's EXTENSIONS) still agree with it. Add a format here first.
 */

export type FormatKind = "2d" | "3d";

export interface FormatInfo {
  /** Lowercase extensions without the dot; the first is canonical. */
  ext: readonly string[];
  kind: FormatKind;
  label: string;
  mime: string;
  /** Sketchor can write this format back out. */
  writable: boolean;
  /** Registered as an OS file association (tauri.conf.json). */
  association: boolean;
  /** Explorer/Finder thumbnails come from the native shell extension. */
  nativeThumbnail: boolean;
}

export const FORMATS: readonly FormatInfo[] = [
  // Sketchor's own file (core/sketchorFile.ts, MD-04a): the whole document, nothing left out. Not yet an OS association.
  { ext: ["sketchor"], kind: "2d", label: "Sketchor drawing", mime: "application/x-sketchor+json", writable: true, association: false, nativeThumbnail: false },
  { ext: ["dxf"], kind: "2d", label: "DXF drawing", mime: "application/dxf", writable: true, association: true, nativeThumbnail: true },
  { ext: ["svg"], kind: "2d", label: "SVG drawing", mime: "image/svg+xml", writable: true, association: true, nativeThumbnail: true },
  { ext: ["dwg"], kind: "2d", label: "DWG drawing", mime: "application/acad", writable: false, association: true, nativeThumbnail: false },
  // EPS/AI: own PostScript-subset importer (core/eps, F-01); import-only (export is F-02).
  { ext: ["eps"], kind: "2d", label: "EPS drawing", mime: "application/postscript", writable: true, association: true, nativeThumbnail: true },
  { ext: ["ai"], kind: "2d", label: "Illustrator drawing", mime: "application/illustrator", writable: false, association: true, nativeThumbnail: true },
  // PDF: vector import of one page (core/pdf, F-08); import-only, no Explorer association yet.
  { ext: ["pdf"], kind: "2d", label: "PDF drawing", mime: "application/pdf", writable: false, association: false, nativeThumbnail: false },
  // KiCad board outline and drills (core/kicad, IO-02); import-only.
  { ext: ["kicad_pcb"], kind: "2d", label: "KiCad board", mime: "application/x-kicad-pcb", writable: false, association: false, nativeThumbnail: false },
  { ext: ["step", "stp"], kind: "3d", label: "STEP model", mime: "model/step", writable: false, association: true, nativeThumbnail: true },
  { ext: ["iges", "igs"], kind: "3d", label: "IGES model", mime: "model/iges", writable: false, association: true, nativeThumbnail: true },
  // OpenCascade BREP (F-06): read by the vendored occt-import-js (ReadBrepFile); no OS association or Explorer thumbnail yet.
  { ext: ["brep", "brp"], kind: "3d", label: "BREP model", mime: "model/vnd.occt.brep", writable: false, association: false, nativeThumbnail: false },
  // Rhino 3dm (F-06): rhino3dm wasm (MIT) in the model worker; Brep render meshes, meshes and extrusions only. Explorer shows the preview saved in the file.
  { ext: ["3dm"], kind: "3d", label: "Rhino 3dm model", mime: "model/vnd.3dm", writable: false, association: true, nativeThumbnail: true },
  // FreeCAD (FM-01): the saved shapes in the 3D viewer; a file with sketches only opens those as a drawing (core/fcstd).
  { ext: ["fcstd"], kind: "3d", label: "FreeCAD model", mime: "application/x-freecad", writable: false, association: false, nativeThumbnail: false },
  // SolidWorks and Inventor (core/mcad): display mesh for SolidWorks parts/assemblies, exact geometry for Inventor parts (model3d/iptReader.ts), saved preview picture for the rest.
  { ext: ["sldprt"], kind: "3d", label: "SolidWorks part", mime: "application/sldworks", writable: false, association: false, nativeThumbnail: true },
  { ext: ["sldasm"], kind: "3d", label: "SolidWorks assembly", mime: "application/sldworks", writable: false, association: false, nativeThumbnail: true },
  { ext: ["slddrw"], kind: "3d", label: "SolidWorks drawing", mime: "application/sldworks", writable: false, association: false, nativeThumbnail: true },
  { ext: ["ipt"], kind: "3d", label: "Inventor part", mime: "application/vnd.autodesk.inventor.part", writable: false, association: false, nativeThumbnail: true },
  { ext: ["iam"], kind: "3d", label: "Inventor assembly", mime: "application/vnd.autodesk.inventor.assembly", writable: false, association: false, nativeThumbnail: true },
  { ext: ["idw"], kind: "3d", label: "Inventor drawing", mime: "application/vnd.autodesk.inventor.drawing", writable: false, association: false, nativeThumbnail: true },
  // Mesh formats (F-05): read in the model worker. STL and 3MF also have an OS association and Explorer thumbnails (native/file-preview).
  { ext: ["stl"], kind: "3d", label: "STL mesh", mime: "model/stl", writable: false, association: true, nativeThumbnail: true },
  { ext: ["obj"], kind: "3d", label: "OBJ mesh", mime: "model/obj", writable: false, association: false, nativeThumbnail: false },
  { ext: ["3mf"], kind: "3d", label: "3MF model", mime: "model/3mf", writable: false, association: true, nativeThumbnail: true },
  { ext: ["gltf", "glb"], kind: "3d", label: "glTF model", mime: "model/gltf-binary", writable: false, association: false, nativeThumbnail: false },
  { ext: ["ply"], kind: "3d", label: "PLY mesh", mime: "model/ply", writable: false, association: false, nativeThumbnail: false },
];

const extOf = (name: string): string => name.split(/[\\/]/).pop()!.split(".").slice(1).pop()?.toLowerCase() ?? "";

/** The format a file name belongs to, or null if Sketchor doesn't open it. */
export function formatOf(name: string): FormatInfo | null {
  const e = extOf(name);
  return FORMATS.find((f) => f.ext.includes(e)) ?? null;
}

export const allExtensions = (pred: (f: FormatInfo) => boolean = () => true): string[] =>
  FORMATS.filter(pred).flatMap((f) => [...f.ext]);

/** `accept` string for an `<input type=file>`: ".dxf,.svg,…". */
export const acceptList = (pred?: (f: FormatInfo) => boolean): string =>
  allExtensions(pred).map((e) => `.${e}`).join(",");

/** Formats that can be laid over a drawing: every 2D one, and FreeCAD's sketches. */
export const overlayFilter = (f: FormatInfo): boolean => f.kind === "2d" || f.ext[0] === "fcstd";

/** MIME for a file name (drag-out, save pickers); DXF is the fallback like before. */
export const mimeOf = (name: string): string => formatOf(name)?.mime ?? "application/dxf";

/** Formats the file browser's "add files" input takes (not DWG, which needs the converter path). */
export const browserAddFilter = (f: FormatInfo): boolean => f.ext[0] !== "dwg";
