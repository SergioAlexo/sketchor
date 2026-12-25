import { getSessions, isModelSession } from "../state/store";
import type { RecoverableTab } from "./recovery";

/** QA-01: the open tabs as the crash-recovery autosaver sees them. */
export function recoverableTabs(): RecoverableTab[] {
  const sessions = getSessions();
  return sessions.map((s) => ({
    id: s.id,
    name: s.name,
    // A block editor writes every change into its drawing's definition at once, so the drawing's snapshot is the one
    // that holds an unsaved block edit - even when the drawing itself has no change of its own.
    dirty: s.dirty || sessions.some((e) => e.dirty && e.blockEdit?.parentId === s.id),
    // Nothing to keep for a 3D model; a block editor is covered by its drawing.
    skip: isModelSession(s) || !!s.blockEdit,
    revision: s.doc.revision,
    entityCount: s.doc.all().length,
    toJSON: () => s.doc.toJSON(),
  }));
}
