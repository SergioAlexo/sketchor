import { useState } from "react";
import { reliefCommands, withRepointedDimensions, type Entity, type ReliefStyle } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { t } from "../i18n";
import { parseLength } from "./typedInput";

const selected = (): Entity[] => useApp.getState().selection.map((id) => doc.get(id)).filter((e): e is Entity => !!e);

/** The cutter diameter last used, as typed. */
let lastCutter = "6 mm";

/** Finding the loops compares every piece with every other, so the form is not offered for a whole drawing. */
const MAX_PIECES = 500;

/**
 * MF-01: `dogbone 6` / `tbone 6` (the cutter's diameter, in the display unit) on the selection. Lines and arcs that
 * close a loop are joined first, in the same undo step. Returns the line to show.
 */
export function relieveSelection(style: ReliefStyle, cutter?: string): string {
  const app = useApp.getState();
  const diameter = parseLength(cutter?.trim() || lastCutter, app.displayUnit);
  if (diameter === null || !(diameter > 0)) return t("relief.needCutter");
  if (cutter?.trim()) lastCutter = cutter.trim();
  const plan = reliefCommands(selected(), diameter / 2, style);
  if (plan.loops === 0) return t("relief.needLoop");
  if (plan.commands.length) {
    bus.execute({ type: "batch", commands: withRepointedDimensions(doc, plan.commands) });
    app.setSelection(plan.outlines);
  }
  return t("relief.done", { count: plan.relieved }) + (plan.skipped ? t("relief.skipped", { count: plan.skipped }) : "");
}

/**
 * The same as a form for a properties panel, shown when several objects are selected and they hold a closed outline
 * (one closed polyline has its own row there).
 */
export function CornerRelief() {
  const selection = useApp((s) => s.selection);
  useApp((s) => s.revision);
  const [cutter, setCutter] = useState(lastCutter);
  const [note, setNote] = useState<{ text: string; selection: readonly string[] } | null>(null);
  if (selection.length < 2 || selection.length > MAX_PIECES || reliefCommands(selected(), 1e-3).loops === 0) return null;
  const run = (style: ReliefStyle) => {
    const text = relieveSelection(style, cutter || "0");
    setNote({ text, selection: useApp.getState().selection });
  };
  return (
    <div className="propspanel-section" data-testid="corner-relief">
      <div className="propspanel-row propspanel-actions" title={t("relief.title")}>
        <span>{t("relief.cutter")}</span>
        <input type="text" value={cutter} aria-label={t("relief.cutter")} data-testid="relief-cutter" style={{ width: 56 }} onChange={(e) => setCutter(e.target.value)} />
        <button className="btn ghost sm" data-testid="relief-dogbone" onClick={() => run("dogbone")}>
          {t("relief.dogbone")}
        </button>
        <button className="btn ghost sm" data-testid="relief-tbone" onClick={() => run("t-bone")}>
          {t("relief.tbone")}
        </button>
      </div>
      {note?.selection === selection && <div className="propspanel-note">{note.text}</div>}
    </div>
  );
}
