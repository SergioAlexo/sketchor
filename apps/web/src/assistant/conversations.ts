import { create } from "zustand";
import { AssistantWorkspace, acceptProposal, contextNote, proposalStillHolds, withoutThinking, type Proposal, type ProposalFate, type WireMessage } from "@sketchor/core";
import { getSessions, useApp, type DocSession } from "../state/store";
import { AssistantError, MODELS, type AssistantModel, type ErrorKind } from "./api";
import { keyGeneration } from "./apiKey";
import { useAssistantUi } from "./assistantUi";
import { runTurn, type TurnInput } from "./turn";

/**
 * One conversation per tab, in memory only: it holds data from the drawing, so it goes when the tab does and is never
 * written to a file, the recovery snapshots or storage.
 */
export type Entry =
  | { role: "user" | "assistant"; text: string }
  | { role: "note"; note: "accepted" | "rejected" | "stale" | "locked" | "empty" }
  | { role: "error"; kind: ErrorKind; detail: string };

export interface Conversation {
  entries: readonly Entry[];
  draft: string;
  /** Null while idle; else what has arrived so far, and whether a tool is what it did last. */
  running: { text: string; drawing: boolean } | null;
}

const EMPTY: Conversation = { entries: [], draft: "", running: null };

/** What the interface has no use for. */
interface Hidden {
  history: WireMessage[];
  fate: ProposalFate;
  /** `doc.revision` when the model last looked. */
  seen: number;
  generation: number;
  abort: AbortController | null;
}

const hidden = new Map<string, Hidden>();
const useConversations = create<{ byTab: Readonly<Record<string, Conversation>> }>(() => ({ byTab: {} }));

export const useConversation = (tab: string): Conversation => useConversations((s) => s.byTab[tab] ?? EMPTY);
export const getConversation = (tab: string): Conversation => useConversations.getState().byTab[tab] ?? EMPTY;

const patch = (tab: string, change: Partial<Conversation>) =>
  useConversations.setState((s) => ({ byTab: { ...s.byTab, [tab]: { ...(s.byTab[tab] ?? EMPTY), ...change } } }));
const say = (tab: string, ...entries: Entry[]) => patch(tab, { entries: [...getConversation(tab).entries, ...entries] });

function hiddenOf(tab: string): Hidden {
  let h = hidden.get(tab);
  if (!h) hidden.set(tab, (h = { history: [], fate: "none", seen: -1, generation: keyGeneration(), abort: null }));
  return h;
}

const sessionOf = (tab: string): DocSession | undefined => getSessions().find((s) => s.id === tab);

export const setDraft = (tab: string, draft: string): void => patch(tab, { draft });

export function clearConversation(tab: string): void {
  hidden.get(tab)?.abort?.abort();
  hidden.delete(tab);
  useAssistantUi.getState().setProposal(tab, null);
  useConversations.setState((s) => {
    const { [tab]: _gone, ...byTab } = s.byTab;
    return { byTab };
  });
}

// A closed tab takes its conversation, and any request still running for it, along.
useApp.subscribe((s, before) => {
  if (s.sessionsVersion === before.sessionsVersion) return;
  const open = new Set(getSessions().map((x) => x.id));
  for (const tab of new Set([...hidden.keys(), ...Object.keys(useConversations.getState().byTab)])) if (!open.has(tab)) clearConversation(tab);
});

export const stop = (tab: string): void => hidden.get(tab)?.abort?.abort();

/** Sends what the person typed. The drawing is not touched; what comes of it is a proposal in {@link useAssistantUi}. */
export async function ask(tab: string, text: string, model: AssistantModel = MODELS[0], send?: TurnInput["send"]): Promise<void> {
  const session = sessionOf(tab);
  const question = text.trim();
  if (!session || !question || getConversation(tab).running) return;
  const h = hiddenOf(tab);
  const abort = (h.abort = new AbortController());
  const ui = useAssistantUi.getState();
  const before = getConversation(tab).entries;
  patch(tab, { entries: [...before, { role: "user", text: question }], draft: "", running: { text: "", drawing: false } });
  /** False once the conversation was cleared or its tab closed: then nothing more may be written to it. */
  const alive = () => hidden.get(tab) === h && !!sessionOf(tab);
  try {
    if (h.generation !== keyGeneration()) {
      h.history = withoutThinking(h.history);
      h.generation = keyGeneration();
    }
    const { doc, bus } = session;
    let pending: Proposal | null = ui.proposals[tab] ?? null;
    if (pending && !proposalStillHolds(pending, doc)) {
      ui.setProposal(tab, null);
      pending = null;
      h.fate = "stale";
    }
    const revision = doc.revision;
    const active = useApp.getState().activeSessionId === tab;
    const workspace = new AssistantWorkspace(doc, pending ? pending.space : bus.activeSpace, active ? useApp.getState().selection : session.selection, pending?.commands);
    const done = await runTurn({
      history: h.history,
      text: question,
      note: contextNote(pending ? "pending" : h.fate, h.history.length > 0 && revision !== h.seen),
      workspace,
      model,
      signal: abort.signal,
      onText: (t) => alive() && patch(tab, { running: { text: t, drawing: false } }),
      onTool: () => alive() && patch(tab, { running: { text: getConversation(tab).running?.text ?? "", drawing: true } }),
      send,
    });
    if (!alive()) return;
    const proposal = workspace.proposal();
    h.history = done.history;
    h.fate = "none";
    h.seen = revision;
    ui.setProposal(tab, proposal);
    if (done.text) say(tab, { role: "assistant", text: done.text });
    else if (!proposal) say(tab, { role: "note", note: "empty" });
  } catch (e) {
    if (!alive()) return;
    const error = e instanceof AssistantError ? e : new AssistantError("unexpected");
    // The question did not happen as far as the model is concerned, so it goes back where it can be sent again -
    // unless something else has been typed there meanwhile.
    patch(tab, { entries: [...before, { role: "error", kind: error.kind, detail: error.detail }], draft: getConversation(tab).draft || question });
  } finally {
    if (hidden.get(tab) === h) {
      h.abort = null;
      patch(tab, { running: null });
    }
  }
}

/** Runs the proposal on the drawing as one undo step, unless that would no longer be what the preview shows. */
export function accept(tab: string): void {
  const session = sessionOf(tab);
  const proposal = useAssistantUi.getState().proposals[tab];
  if (!session || !proposal || getConversation(tab).running) return;
  const h = hiddenOf(tab);
  const revision = session.doc.revision;
  const outcome = acceptProposal(proposal, session.bus);
  if (outcome === "applied") {
    // What the model knows is still right if this was the only change.
    if (h.seen === revision) h.seen = session.doc.revision;
    h.fate = "accepted";
  } else if (outcome === "stale") h.fate = "stale";
  if (outcome !== "locked") useAssistantUi.getState().setProposal(tab, null);
  say(tab, { role: "note", note: outcome === "applied" ? "accepted" : outcome });
}

export function reject(tab: string): void {
  if (!useAssistantUi.getState().proposals[tab] || getConversation(tab).running) return;
  hiddenOf(tab).fate = "rejected";
  useAssistantUi.getState().setProposal(tab, null);
  say(tab, { role: "note", note: "rejected" });
}
