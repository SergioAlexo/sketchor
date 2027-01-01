import { useEffect } from "react";
import { useApp } from "../state/store";
import { isThemeFileName } from "../theme/themeFileInstall";
import { topAssemblies } from "@sketchor/core";
import { loadDrawingFile, openModelBytes } from "./drawingFile";
import { formatOf } from "./formats";
import { droppedFiles, folderOfFiles, isInventorPart } from "./partFolder";
import { t } from "../i18n";

/** Most files opened by one drop (each gets its own tab). */
const MAX_DROPPED = 8;

/** Opens the top assemblies of a drop, with the rest of it as the place to find their parts. False when there are none. */
async function openAssemblies(dropped: { path: string; file: File }[]): Promise<boolean> {
  const found = dropped.filter((d) => /\.iam$/i.test(d.path) && !/(^|\/)OldVersions\//i.test(d.path));
  if (found.length === 0) return false;
  const assemblies = await Promise.all(found.map(async (d) => ({ name: d.file.name, bytes: new Uint8Array(await d.file.arrayBuffer()) })));
  const folder = dropped.length > 1 ? folderOfFiles(dropped.map((d) => ({ path: d.path, file: () => d.file }))) : null;
  for (const a of topAssemblies(assemblies).slice(0, MAX_DROPPED)) openModelBytes(a.name, a.bytes.buffer as ArrayBuffer, folder);
  return true;
}

/**
 * SV-08: drop drawing files (DXF, SVG, DWG, EPS/AI, STEP/IGES — anything in
 * the F-09 registry) anywhere on the window to open them, one tab each.
 * Capture phase and registered after the theme drop, so a `.sketchor-theme.json`
 * is claimed by that handler first and never reaches here.
 */
export function useDrawingDrop(): void {
  useEffect(() => {
    const drop = async (e: DragEvent) => {
      const all = [...(e.dataTransfer?.files ?? [])];
      const folders = [...(e.dataTransfer?.items ?? [])].some((i) => i.webkitGetAsEntry?.()?.isDirectory);
      if (!folders && !all.some((f) => formatOf(f.name) && !isThemeFileName(f.name))) return;
      e.preventDefault();
      e.stopPropagation();
      const dropped = await droppedFiles(e.dataTransfer!);
      // Assemblies take the parts dropped with them, which then get no tab of their own.
      const taken = await openAssemblies(dropped);
      const files = dropped
        .map((d) => d.file)
        .filter((f) => formatOf(f.name) && !isThemeFileName(f.name) && !(taken && isInventorPart(f.name)))
        .slice(0, MAX_DROPPED);
      for (const f of files) {
        try {
          await loadDrawingFile(f.name, f);
        } catch (err) {
          useApp.getState().setSaveNotice({ kind: "error", message: t("notice.couldNotOpen", { name: f.name, error: (err as Error).message }), at: Date.now() });
        }
      }
    };
    const allow = (e: DragEvent) => {
      if ([...(e.dataTransfer?.types ?? [])].includes("Files")) e.preventDefault();
    };
    window.addEventListener("dragover", allow, true);
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragover", allow, true);
      window.removeEventListener("drop", drop, true);
    };
  }, []);
}
