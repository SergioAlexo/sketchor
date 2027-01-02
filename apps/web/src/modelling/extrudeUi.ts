import { create } from "zustand";

interface ExtrudeUi {
  /** Whether the Extrude window is open (the top bar, the feature list, the command line and a shortcut all open it). */
  open: boolean;
  /** The name of the feature being changed; null for a new one. */
  editing: string | null;
  setOpen: (open: boolean, editing?: string | null) => void;
}

export const useExtrudeUi = create<ExtrudeUi>((set) => ({
  open: false,
  editing: null,
  setOpen: (open, editing = null) => set({ open, editing: open ? editing : null }),
}));
