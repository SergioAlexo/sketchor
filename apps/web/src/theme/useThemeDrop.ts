import { useEffect } from "react";
import { installThemeFile } from "./installThemeFile";
import { isThemeFileName } from "./themeFileInstall";

/**
 * TH-05: drop a `.sketchor-theme.json` anywhere on the window to install it.
 * Only files named like a theme are claimed (capture phase, so a canvas or
 * panel drop handler never sees them); everything else is left alone. A
 * confirm dialog comes first (`installThemeFile`).
 */
export function useThemeDrop(): void {
  useEffect(() => {
    const drop = async (e: DragEvent) => {
      const files = [...(e.dataTransfer?.files ?? [])].filter((f) => isThemeFileName(f.name));
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      for (const f of files) await installThemeFile(f);
    };
    // dragover must be cancelled for the browser to deliver a drop at all.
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
