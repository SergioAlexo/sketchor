import type { Command, DrawOrderMove, EntityId, SketchDocument } from "@sketchor/core";
import { annotationDrawOrderCommands, drawOrderCommands } from "@sketchor/core";

/**
 * H-08: the DRAWORDER command line. `draworder front|back|above NAME|under NAME` acts on the selection
 * (`f`, `b`, `a`, `u` work too); `texttofront` / `hatchtoback` act on every such entity in the current space.
 * The deciding is in core (`drawOrder.ts`); this reads the typed words and returns ONE command.
 */

export interface DrawOrderResult {
  command: Command | null;
  /** The line echoed in the command bar. */
  message: string;
}

const MOVES: Record<string, DrawOrderMove> = { f: "front", front: "front", b: "back", back: "back", a: "above", above: "above", u: "under", under: "under" };
const DONE: Record<DrawOrderMove, string> = { front: "brought to front", back: "sent to back", above: "moved above", under: "moved under" };

export function runDrawOrder(doc: SketchDocument, selection: readonly EntityId[], argument: string | undefined): DrawOrderResult {
  const words = (argument ?? "").trim().split(/\s+/).filter(Boolean);
  const move = MOVES[words[0]?.toLowerCase() ?? ""];
  if (!move) return { command: null, message: "draworder: front, back, above NAME or under NAME" };
  if (selection.length === 0) return { command: null, message: "draworder: select something first" };
  let reference: EntityId | undefined;
  if (move === "above" || move === "under") {
    const name = words.slice(1).join(" ").toLowerCase();
    reference = name ? doc.all().find((e) => e.name?.toLowerCase() === name)?.id : undefined;
    if (!reference) return { command: null, message: name ? `draworder: nothing is named ${words.slice(1).join(" ")}` : `draworder ${move}: name the entity to go ${move}` };
    if (selection.includes(reference)) return { command: null, message: "draworder: the reference is part of the selection" };
  }
  const [command] = drawOrderCommands(doc, selection, move, reference);
  return command ? { command, message: DONE[move] } : { command: null, message: "already in that order" };
}

export function runAnnotationOrder(doc: SketchDocument, which: "textToFront" | "hatchToBack", space: string | null): DrawOrderResult {
  const [command] = annotationDrawOrderCommands(doc, which, space);
  const message = which === "textToFront" ? "text and dimensions brought to front" : "hatches sent to back";
  return command ? { command, message } : { command: null, message: "nothing to reorder" };
}
