import { useEffect } from "react";
import { create } from "zustand";
import { featureList, isModelled, modelList, openSketchOf, PARAMS_TABLE, paramEnv, PartPlanner, sketchList, sketchShapes, type PartInput, type PlaneFrame, type SketchDocument } from "@sketchor/core";
import { reportError } from "../metrics/metrics";
import type { Model3D } from "../model3d/types";
import { getActiveSession, getSessions, isModelSession, useApp } from "../state/store";
import { isViewing, useViewMode } from "../viewer/viewMode";
import { partAsStep, rebuildPart, type Rebuilt } from "./engine";
import type { PartNames } from "./modelling.worker";
import { useExtrudeUi } from "./extrudeUi";
import { followSketches, openSketch, sketchIsOpen, stageShowsPart, useSketchUi } from "./sketchUi";
import type { FeatureState } from "./solids";

/**
 * The 3D part of each drawing that is more than one flat sketch: a view of the document, never part of it. Any change of the
 * drawing in front is followed by a rebuild, in the worker. Without features there is nothing to build, and no engine is started.
 */

export interface PartView {
  model: Model3D | null;
  /** What the faces and corners of `model` are saved as. */
  names: PartNames | null;
  /** Where the sketches lie, by id. */
  frames: Record<string, PlaneFrame>;
  /** Stands for the solid `model` shows. */
  key: string | null;
  states: FeatureState[];
  building: boolean;
  /** The engine could not be used at all. */
  error: string | null;
  /** The rollback bar: the id of the first sketch or feature not built, or null. View state, so looking back does not change the file. */
  rollback: string | null;
}

interface PartStore {
  /** By tab. */
  parts: Record<string, PartView>;
  setRollback: (tab: string, rollback: string | null) => void;
}

const EMPTY: PartView = { model: null, names: null, frames: {}, key: null, states: [], building: false, error: null, rollback: null };

export const usePart = create<PartStore>((set) => ({
  parts: {},
  setRollback: (tab, rollback) => {
    set((s) => ({ parts: { ...s.parts, [tab]: { ...(s.parts[tab] ?? EMPTY), rollback } } }));
    check();
  },
}));

const patch = (tab: string, change: Partial<PartView>): void => usePart.setState((s) => ({ parts: { ...s.parts, [tab]: { ...(s.parts[tab] ?? EMPTY), ...change } } }));

/** While a feature or a sketch's plane is being changed, the part is shown as it is just above it: what stands below cannot be used for it. */
export function useRolledBackTo(tab: string, id: string | null): void {
  useEffect(() => {
    const before = usePart.getState().parts[tab]?.rollback ?? null;
    const session = getSessions().find((s) => s.id === tab);
    const order = session ? modelList(session.doc).map((i) => i.id) : [];
    // Already rolled back further than that.
    if (id === null || (before !== null && order.indexOf(before) <= order.indexOf(id))) return;
    usePart.getState().setRollback(tab, id);
    return () => {
      if (usePart.getState().parts[tab]?.rollback === id) usePart.getState().setRollback(tab, before);
    };
  }, [tab, id]);
}

/** True while no sketch is open: Delete or a tool's letter must not change a drawing that is not on screen. */
export const partHasKeys = (): boolean => stageShowsPart() && !sketchIsOpen();

/** What was last asked for in each tab, so that only a change starts a rebuild. */
const asked = new Map<string, { doc: SketchDocument; revision: number; rollback: string | null }>();
let timer: ReturnType<typeof setTimeout> | undefined;
/** Commands come in bursts (a code edit, a held arrow key); one rebuild does for them. */
const SETTLE_MS = 80;

function inputOf(doc: SketchDocument): PartInput {
  return { entities: sketchShapes(doc), sketches: sketchList(doc), features: featureList(doc), env: paramEnv(doc.records(PARAMS_TABLE)) };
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
  followSketches();
  const part = usePart.getState().parts[session.id];
  if (session.blockEdit || isModelSession(session) || !isModelled(session.doc)) {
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
  const rollback = [...input.sketches, ...input.features].some((f) => f.id === part.rollback) ? part.rollback : null;
  const mine = { doc: session.doc, revision: session.doc.revision, rollback };
  asked.set(tab, mine);
  patch(tab, { building: true, rollback });
  const newest = (): boolean => asked.get(tab) === mine && !!usePart.getState().parts[tab];
  try {
    const built = input.features.length === 0 ? sketchesOnly(input, rollback) : await rebuildPart(input, rollback, baseName(session.name), part.key);
    if (!newest()) return;
    // Overtaken by another tab's part: ask again when this one is next in front.
    if (!built) asked.delete(tab);
    else patch(tab, { states: built.states, frames: sameFrames(part.frames, built.frames), error: null, building: false, key: built.key, ...(built.key === null ? { model: null, names: null } : built.model ? { model: built.model, names: built.names ?? null } : {}) });
  } catch (err) {
    if (!newest()) return;
    patch(tab, { building: false, error: (err as Error).message });
    reportError(err, "part_build");
  }
}

function sketchesOnly(input: PartInput, rollback: string | null): Rebuilt {
  const planner = new PartPlanner(input, rollback);
  const built: Rebuilt = { states: [], frames: {}, key: null };
  for (let plan = planner.next(); plan; plan = planner.next()) {
    if (plan.kind !== "sketch") continue;
    built.states.push({ id: plan.id, status: plan.status, ...(plan.error ? { error: plan.error } : {}) });
    if (plan.frame) built.frames[plan.id] = plan.frame;
  }
  return built;
}

/** The same object when nothing moved, so that what is drawn from the frames is not made again. */
const sameFrames = (old: PartView["frames"], now: PartView["frames"]): PartView["frames"] => (JSON.stringify(old) === JSON.stringify(now) ? old : now);

/** The part as shown, for "STEP (exact)". */
export function activePartStep(): Promise<Uint8Array> {
  const session = getActiveSession();
  return partAsStep(inputOf(session.doc), usePart.getState().parts[session.id]?.rollback ?? null, baseName(session.name));
}

/** Starts following the drawing in front. Returns the function that stops it. */
export function followParts(): () => void {
  const stops = [
    useApp.subscribe((s, before) => {
      // A panel belongs to the drawing it was opened in.
      if (s.activeSessionId !== before.activeSessionId) {
        useExtrudeUi.getState().setOpen(false);
        useSketchUi.setState({ panel: null });
      }
      // A drawing tool chosen while the part is on the stage has to have something to draw on.
      if (s.tool !== before.tool && s.tool !== "select" && s.tool !== "pan" && partHasKeys() && !useSketchUi.getState().panel) openSketch(openSketchOf(getActiveSession().doc));
      if (s.revision !== before.revision || s.activeSessionId !== before.activeSessionId || s.sessionsVersion !== before.sessionsVersion) check();
    }),
    useViewMode.subscribe(check),
  ];
  check();
  return () => stops.forEach((stop) => stop());
}
