import { create } from "zustand";

/** Whether the Extrude window is open (the top bar, the command line and a shortcut all open it). */
export const useExtrudeUi = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
