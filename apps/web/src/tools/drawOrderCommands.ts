import type { Command, DrawOrderMove, EntityId, SketchDocument } from "@sketchor/core";
import { annotationDrawOrderCommands, drawOrderCommands } from "@sketchor/core";
import { t } from "../i18n";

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

export function runDrawOrder(doc: SketchDocument, selection: readonly EntityId[], argument: string | undefined): DrawOrderResult {
  const words = (argument ?? "").trim().split(/\s+/).filter(Boolean);
  const move = MOVES[words[0]?.toLowerCase() ?? ""];
  if (!move) return { command: null, message: t("draworder.usage") };
  if (selection.length === 0) return { command: null, message: t("draworder.selectFirst") };
  let reference: EntityId | undefined;
  if (move === "above" || move === "under") {
    const name = words.slice(1).join(" ").toLowerCase();
    reference = name ? doc.all().find((e) => e.name?.toLowerCase() === name)?.id : undefined;
    if (!reference) return { command: null, message: name ? t("draworder.noSuchName", { name: words.slice(1).join(" ") }) : t("draworder.needName", { move }) };
    if (selection.includes(reference)) return { command: null, message: t("draworder.referenceSelected") };
  }
  const [command] = drawOrderCommands(doc, selection, move, reference);
  return command ? { command, message: t(`draworder.${move}`) } : { command: null, message: t("draworder.same") };
}

export function runAnnotationOrder(doc: SketchDocument, which: "textToFront" | "hatchToBack", space: string | null): DrawOrderResult {
  const [command] = annotationDrawOrderCommands(doc, which, space);
  const message = which === "textToFront" ? t("draworder.textFront") : t("draworder.hatchBack");
  return command ? { command, message } : { command: null, message: t("draworder.nothing") };
}
