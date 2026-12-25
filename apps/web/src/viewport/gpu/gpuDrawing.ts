import { create } from "zustand";
import type { StrokeLayer } from "./strokeLayer";

/**
 * The "GPU drawing (experimental)" setting: off unless the user turned it on, remembered across launches. The layer
 * itself is created (and its code loaded) only while the setting is on; `failed` says why it is not in use then.
 */

const STORAGE_KEY = "sketchor.gpuDrawing.v1";

function stored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

interface GpuDrawingState {
  enabled: boolean;
  /** Ready to draw. Viewport repaints when this changes. */
  layer: StrokeLayer | null;
  failed: string | null;
  setEnabled: (on: boolean) => void;
}

/** How a layer is made; tests swap it. */
let createLayer = async (onLost: (why: string) => void): Promise<StrokeLayer> => (await import("./strokeLayer")).StrokeLayer.create(onLost);
export function setLayerFactory(make: typeof createLayer): void {
  createLayer = make;
}

/** Counts the times the setting changed, so a layer that arrives after it was turned off again is thrown away. */
let turn = 0;

export const useGpuDrawing = create<GpuDrawingState>((set, get) => ({
  enabled: stored(),
  layer: null,
  failed: null,
  setEnabled: (on) => {
    try {
      localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
    } catch {
      /* storage unavailable: the choice lasts until the app closes */
    }
    get().layer?.destroy();
    set({ enabled: on, layer: null, failed: null });
    startGpuDrawing();
  },
}));

/** Creates the layer when the setting is on. The canvas draws until it is ready, and for good if it fails or is lost. */
export function startGpuDrawing(): void {
  const mine = ++turn;
  if (!useGpuDrawing.getState().enabled) return;
  const fail = (why: string) => {
    if (mine === turn) useGpuDrawing.setState({ layer: null, failed: why });
  };
  createLayer(fail).then(
    (layer) => {
      if (mine !== turn) layer.destroy();
      else if (useGpuDrawing.getState().failed === null) useGpuDrawing.setState({ layer });
    },
    (e: unknown) => fail(e instanceof Error ? e.message : String(e)),
  );
}
