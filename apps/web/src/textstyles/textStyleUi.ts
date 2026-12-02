import { create } from "zustand";

/** Whether the text style manager is open (the `style` command). */
export const useTextStyleUi = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));
