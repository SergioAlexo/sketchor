import { create } from "zustand";
import { isAndroidApp } from "../android/androidBridge";

/**
 * View mode: open a file, look at it, measure it. The Android app starts in
 * it on every launch; the editor is one tap away ("Edit"). Elsewhere it is off
 * until asked for (the button shows in touch mode).
 *
 * It is not the per-tab edit lock (`bus.locked`): hiding a layer is a command,
 * and a viewer must be able to do that. Instead no editing tool, panel or
 * shortcut is reachable, and a hidden layer does not make the file "unsaved"
 * (`syncFromBus` in state/store.ts).
 */

/** What is open over the drawing; one at a time, so Back always has one obvious thing to close. */
export type ViewerPanel = "menu" | "layers" | "theme";

interface ViewModeState {
  enabled: boolean;
  panel: ViewerPanel | null;
  setEnabled: (enabled: boolean) => void;
  /** Opens a panel, or closes it when it is the one showing. */
  togglePanel: (panel: ViewerPanel) => void;
  closePanel: () => void;
}

export const useViewMode = create<ViewModeState>((set) => ({
  enabled: isAndroidApp(),
  panel: null,
  setEnabled: (enabled) => set({ enabled, panel: null }),
  togglePanel: (panel) => set((s) => ({ panel: s.panel === panel ? null : panel })),
  closePanel: () => set({ panel: null }),
}));

export const isViewing = (): boolean => useViewMode.getState().enabled;
