import { create } from "zustand";
import { isModelled, openSketchOf, setOpenSketch, sketchList, type EntityId } from "@sketchor/core";
import { getSpaceState } from "../layouts/layoutState";
import { useViewer } from "../model3d/viewerStore";
import { bus, doc, getActiveSession, isModelSession, useApp } from "../state/store";
import { isViewing } from "../viewer/viewMode";
import { useExtrudeUi } from "./extrudeUi";

/**
 * MD-04d: whether a sketch is open. The drawing and the part share one stage: with a sketch open the drawing canvas lies over the
 * part, which is seen square to the sketch; with none the part has the stage to itself. View state, never saved. A plain drawing
 * is a model whose only sketch is always open, and it never loads the 3D view.
 */

export interface SketchPanelState {
  /** The name of the sketch whose plane is being changed; null for a new one. */
  editing: string | null;
  /** Shapes that go into the new sketch. */
  take: EntityId[];
}

interface SketchUi {
  /** By tab: true while no sketch is open. Absent until a tab first shows a part. */
  closed: Record<string, boolean>;
  /** The camera has arrived at the open sketch, so the drawing may be shown over the part. */
  ready: boolean;
  panel: SketchPanelState | null;
  /** Counts changes of which sketch is open, which the store itself does not hold. */
  version: number;
}

export const useSketchUi = create<SketchUi>(() => ({ closed: {}, ready: false, panel: null, version: 0 }));

/** True when the part is on the stage, under the open sketch or alone. */
export function stageShowsPart(): boolean {
  const session = getActiveSession();
  if (isViewing() || session.blockEdit || isModelSession(session) || getSpaceState().layout) return false;
  return isModelled(doc) || useExtrudeUi.getState().open || useSketchUi.getState().panel !== null;
}

/** False while the part has the stage to itself. */
export const sketchIsOpen = (): boolean => !stageShowsPart() || !useSketchUi.getState().closed[getActiveSession().id];

function setClosed(closed: boolean): void {
  const { id } = getActiveSession();
  useSketchUi.setState((s) => ({ closed: { ...s.closed, [id]: closed }, ready: false, version: s.version + 1 }));
}

/** Draw in a sketch of the drawing in front. */
export function openSketch(id: string): void {
  if (openSketchOf(doc) !== id) useApp.getState().setSelection([]);
  setOpenSketch(doc, id);
  setClosed(false);
  // What is drawn on each canvas depends on it, and both follow the revision.
  useApp.setState((s) => ({ revision: s.revision + 1 }));
}

/** Back to the part. */
export function finishSketch(): void {
  useApp.getState().setTool("select");
  setClosed(true);
}

/** Where to go back to when a panel is cancelled. */
let reopen: string | null = null;

function startPanel(): void {
  if (sketchIsOpen()) reopen = openSketchOf(doc);
  if (useApp.getState().tool !== "select") useApp.getState().setTool("select");
  setClosed(true);
}

export function startExtrude(editing: string | null = null): void {
  useSketchUi.setState({ panel: null });
  startPanel();
  useExtrudeUi.getState().setOpen(true, editing);
}

export function startSketch(panel: SketchPanelState): void {
  useExtrudeUi.getState().setOpen(false);
  startPanel();
  useSketchUi.setState({ panel });
}

/** `done`: the part is what to look at next; otherwise the sketch that was open comes back. */
export function endPanel(done: boolean): void {
  useExtrudeUi.getState().setOpen(false);
  useSketchUi.setState({ panel: null });
  useViewer.getState().setSelection([]);
  const back = reopen;
  reopen = null;
  if (!done && back !== null) openSketch(back);
  else if (!isModelled(doc)) openSketch(openSketchOf(doc));
}

/** Keeps the state in step with the document: undo may take the open sketch away, and a file with a part opens on the part. */
export function followSketches(): void {
  const { id } = getActiveSession();
  const sketches = sketchList(doc);
  if (!sketches.some((s) => s.id === openSketchOf(doc))) {
    setOpenSketch(doc, sketches[0].id);
    useSketchUi.setState((s) => ({ version: s.version + 1 }));
    useApp.setState((s) => ({ revision: s.revision + 1 }));
  }
  const { closed, panel } = useSketchUi.getState();
  const modelled = isModelled(doc);
  if (modelled && closed[id] === undefined) setClosed(true);
  if (!modelled && closed[id] !== undefined && !panel && !useExtrudeUi.getState().open) {
    useSketchUi.setState((s) => ({ closed: Object.fromEntries(Object.entries(s.closed).filter(([tab]) => tab !== id)), version: s.version + 1 }));
  }
}

/** A refused command changes nothing and says nothing, so whoever asked has to look. */
export function done(run: () => void): boolean {
  const before = doc.revision;
  run();
  return doc.revision !== before && !bus.locked;
}
