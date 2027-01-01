/** K-03: Sketch (Onshape feel) vs Drafting (AutoCAD feel). Only defaults, no separate code paths. */
export type DrawingMode = "drafting" | "sketch";

export interface ModeDefaults {
  /** AUTOCON (T-43) default. */
  autoConstrain: boolean;
  /** New dimensions are driving (true) or annotation-only (false) by default. */
  drivingDims: boolean;
}

export function modeDefaults(mode: DrawingMode): ModeDefaults {
  return mode === "sketch" ? { autoConstrain: true, drivingDims: true } : { autoConstrain: false, drivingDims: false };
}

/** ST-01: how the user likes to draw, kept between launches. */
export interface DraftingPrefs {
  drawingMode: DrawingMode;
  /** On its own, because it can be switched against the mode's default. */
  autoConstrain: boolean;
  commandLine: boolean;
}

const KEY = "sketchor.drafting.v1";

export function loadDraftingPrefs(): DraftingPrefs {
  let p: Partial<DraftingPrefs> = {};
  try {
    p = (JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}) as Partial<DraftingPrefs>;
  } catch {
    /* storage unavailable or damaged */
  }
  const drawingMode = p.drawingMode === "sketch" ? "sketch" : "drafting";
  return {
    drawingMode,
    autoConstrain: typeof p.autoConstrain === "boolean" ? p.autoConstrain : modeDefaults(drawingMode).autoConstrain,
    commandLine: p.commandLine === true,
  };
}

export function saveDraftingPrefs({ drawingMode, autoConstrain, commandLine }: DraftingPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ drawingMode, autoConstrain, commandLine }));
  } catch {
    /* storage unavailable: it lasts until the app is closed */
  }
}
