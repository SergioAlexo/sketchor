import { create } from "zustand";
import type { Proposal } from "@sketchor/core";

/**
 * The little the rest of the app knows about the assistant: whether its panel is open, and the proposal each tab is
 * waiting on (drawn dashed by the canvas, also while the panel is closed: on a phone it covers the drawing). Everything else - the conversation, the API client
 * and the key - loads with the panel.
 */
export interface AssistantUi {
  open: boolean;
  /** By tab id. */
  proposals: Readonly<Record<string, Proposal>>;
  toggle: () => void;
  setProposal: (tab: string, proposal: Proposal | null) => void;
}

export const useAssistantUi = create<AssistantUi>((set) => ({
  open: false,
  proposals: {},
  toggle: () => set((s) => ({ open: !s.open })),
  setProposal: (tab, proposal) =>
    set((s) => {
      const { [tab]: _old, ...rest } = s.proposals;
      return { proposals: proposal ? { ...rest, [tab]: proposal } : rest };
    }),
}));

/** Colour and dash of each part of a preview; the dash differs too, for eyes that cannot tell the colours apart. */
export const PROPOSAL_STYLE = {
  added: { color: "#2fa36b", dash: [7, 4] },
  changed: { color: "#e0912f", dash: [10, 3, 2, 3] },
  removed: { color: "#f0616d", dash: [2, 4] },
} as const;
