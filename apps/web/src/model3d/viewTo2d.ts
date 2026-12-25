import { PAPER_SIZE_NAMES, type ProjectionAngle } from "@sketchor/core";
import { drawModel, type ModelDrawing, type ViewRequest } from "./faceTo2d";
import type { Model3D } from "./types";

/** DR-04: runs `drawModel` in a worker of its own, or right here where a worker cannot start. */
export function drawModelAsync(model: Model3D, hidden: ReadonlySet<number>, req: ViewRequest): Promise<ModelDrawing | { error: string }> {
  return new Promise((resolve) => {
    const here = () => resolve(drawModel(model, hidden, req));
    let worker: Worker;
    try {
      worker = new Worker(new URL("./viewTo2d.worker.ts", import.meta.url), { type: "module" });
    } catch {
      return here();
    }
    worker.onmessage = (ev: MessageEvent<ModelDrawing | { error: string }>) => {
      worker.terminate();
      resolve(ev.data);
    };
    worker.onerror = () => {
      worker.terminate();
      here();
    };
    worker.postMessage({ model, hidden: [...hidden], req });
  });
}

export interface ViewPrefs {
  hiddenLines: boolean;
  angle: ProjectionAngle;
  /** Paper size of the sheet the views are put on, or "" for model space only. */
  sheet: string;
}

export const VIEW_SHEETS = PAPER_SIZE_NAMES.filter((n) => n !== "Custom");

const KEY = "sketchor.viewTo2d.v1";

/** The menu's last choices. First angle to begin with: it is the ISO default. */
export function loadViewPrefs(): ViewPrefs {
  let p: Partial<ViewPrefs> = {};
  try {
    p = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    // No storage, or someone else's value: the defaults do.
  }
  return { hiddenLines: p.hiddenLines !== false, angle: p.angle === "third" ? "third" : "first", sheet: VIEW_SHEETS.includes(p.sheet ?? "") ? p.sheet! : "" };
}

export function saveViewPrefs(p: ViewPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private mode: the choice lasts as long as the tab.
  }
}
