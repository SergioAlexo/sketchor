import { create } from "zustand";
import { featureList, hasFeatures, PARAMS_TABLE, paramEnv, sketchShapes, type PartInput, type SketchDocument } from "@sketchor/core";
import { reportError } from "../metrics/metrics";
import type { Model3D } from "../model3d/types";
import { getActiveSession, getSessions, isModelSession, useApp } from "../state/store";
import { isViewing, useViewMode } from "../viewer/viewMode";
import { partAsStep, rebuildPart } from "./engine";
import type { FeatureState } from "./solids";

/**
 * The 3D part of each drawing that has features: a view of the document, never part of it. Any change of the drawing in front is
 * followed by a rebuild, in the worker. A drawing without features never starts the engine.
 */

export interface PartView {
  model: Model3D | null;
  /** Stands for the solid `model` shows. */
  key: string | null;
  states: FeatureState[];
  building: boolean;
  /** The engine could not be used at all. */
  error: string | null;
  /** The rollback bar: the id of the first feature not built, or null. View state, so looking back does not change the file. */
  rollback: string | null;
}

interface PartStore {
  /** By tab. */
  parts: Record<string, PartView>;
  show3d: boolean;
  /** The 3D view's share of the width. */
  share: number;
  /** Which of the two views the keyboard belongs to: the one clicked last. */
  focus: "drawing" | "model";
  setRollback: (tab: string, rollback: string | null) => void;
}

const EMPTY: PartView = { model: null, key: null, states: [], building: false, error: null, rollback: null };

export const usePart = create<PartStore>((set) => ({
  parts: {},
  show3d: true,
  share: 0.5,
  focus: "drawing",
  setRollback: (tab, rollback) => {
    set((s) => ({ parts: { ...s.parts, [tab]: { ...(s.parts[tab] ?? EMPTY), rollback } } }));
    check();
  },
}));

const patch = (tab: string, change: Partial<PartView>): void => usePart.setState((s) => ({ parts: { ...s.parts, [tab]: { ...(s.parts[tab] ?? EMPTY), ...change } } }));

/** True while the 3D view beside the drawing has the keyboard, so that Delete or a tool's letter does not reach the drawing. */
export function partHasKeys(): boolean {
  const { parts, show3d, focus } = usePart.getState();
  return focus === "model" && show3d && !!parts[useApp.getState().activeSessionId]?.model;
}

/** What was last asked for in each tab, so that only a change starts a rebuild. */
const asked = new Map<string, { doc: SketchDocument; revision: number; rollback: string | null }>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** Commands come in bursts (a code edit, a held arrow key); one rebuild does for them. */
const SETTLE_MS = 80;

function inputOf(doc: SketchDocument): PartInput {
  return { entities: sketchShapes(doc), features: featureList(doc), env: paramEnv(doc.records(PARAMS_TABLE)) };
}

const baseName = (name: string): string => name.replace(/\.[^.]+$/, "");

function check(): void {
  const open = new Set(getSessions().map((s) => s.id));
  const gone = Object.keys(usePart.getState().parts).filter((id) => !open.has(id));
  if (gone.length > 0) {
    usePart.setState((s) => ({ parts: Object.fromEntries(Object.entries(s.parts).filter(([id]) => open.has(id))) }));
    for (const id of gone) asked.delete(id);
  }
  // View mode shows the drawing alone, so it has nothing to build for.
  if (isViewing()) return;
  const session = getActiveSession();
  const part = usePart.getState().parts[session.id];
  if (session.blockEdit || isModelSession(session) || !hasFeatures(session.doc)) {
    asked.delete(session.id);
    if (part) usePart.setState((s) => ({ parts: Object.fromEntries(Object.entries(s.parts).filter(([id]) => id !== session.id)) }));
    return;
  }
  if (!part) patch(session.id, {}); // the list shows at once, the part when it is built
  const last = asked.get(session.id);
  if (last && last.doc === session.doc && last.revision === session.doc.revision && last.rollback === (part?.rollback ?? null)) return;
  clearTimeout(timer);
  timer = setTimeout(() => void rebuild(session.id), SETTLE_MS);
}

async function rebuild(tab: string): Promise<void> {
  const session = getSessions().find((s) => s.id === tab);
  const part = usePart.getState().parts[tab];
  if (!session || !part) return;
  const input = inputOf(session.doc);
  // Its feature was deleted, or undo took it away.
  const rollback = input.features.some((f) => f.id === part.rollback) ? part.rollback : null;
  const mine = { doc: session.doc, revision: session.doc.revision, rollback };
  asked.set(tab, mine);
  patch(tab, { building: true, rollback });
  const newest = (): boolean => asked.get(tab) === mine && !!usePart.getState().parts[tab];
  try {
    const built = await rebuildPart(input, rollback, baseName(session.name), part.key);
    if (!newest()) return;
    // Overtaken by another tab's part: ask again when this one is next in front.
    if (!built) asked.delete(tab);
    else patch(tab, { states: built.states, error: null, building: false, key: built.key, ...(built.key === null ? { model: null } : built.model ? { model: built.model } : {}) });
  } catch (err) {
    if (!newest()) return;
    patch(tab, { building: false, error: (err as Error).message });
    reportError(err, "part_build");
  }
}

/** The part as shown, for "STEP (exact)". */
export function activePartStep(): Promise<Uint8Array> {
  const session = getActiveSession();
  return partAsStep(inputOf(session.doc), usePart.getState().parts[session.id]?.rollback ?? null, baseName(session.name));
}

/** Starts following the drawing in front. Returns the function that stops it. */
export function followParts(): () => void {
  const stops = [
    useApp.subscribe((s, before) => {
      if (s.revision !== before.revision || s.activeSessionId !== before.activeSessionId || s.sessionsVersion !== before.sessionsVersion) check();
    }),
    useViewMode.subscribe(check),
  ];
  check();
  return () => stops.forEach((stop) => stop());
}
