import { useState } from "react";
import { DynamicPanel } from "./DynamicPanel";
import { activeBlockEdit, discardBlockEdit, saveBlockEdit, toggleBlockEditContext, useApp } from "../state/store";
import { t } from "../i18n";

/**
 * B-04: the bar shown while a tab is editing a block definition. Edits are
 * already live in the drawing's instances; Save commits them as one undoable
 * update, Discard restores the old body.
 */
export function BlockEditBar() {
  const name = useApp((s) => s.editingBlock);
  const setTool = useApp((s) => s.setTool);
  const [error, setError] = useState("");
  const [authoring, setAuthoring] = useState(false);
  useApp((st) => st.revision);
  if (!name) return null;
  const be = activeBlockEdit();
  return (
    <div className="fill-panel block-edit-bar" data-testid="block-edit-bar" style={{ flexDirection: "row", alignItems: "center", top: 8 }}>
      <strong>{t("blockedit.editing", { name })}</strong>
      <button className="btn" data-testid="block-edit-save" onClick={() => setError(saveBlockEdit() ?? "")}>{t("common.save")}</button>
      <button className="btn ghost" data-testid="block-edit-discard" onClick={() => discardBlockEdit()}>{t("common.discard")}</button>
      <button className="btn ghost" data-testid="block-edit-base" onClick={() => setTool("blockbase")}>{t("blockedit.basePoint")}</button>
      <button className="btn ghost" data-testid="block-edit-authoring" title={t("blockedit.authoringTitle")} onClick={() => setAuthoring((a) => !a)}>{t("blockedit.authoring")}</button>
      {be?.contextInsert && (
        <button className="btn ghost" data-testid="block-edit-context" title={t("blockedit.contextTitle")} onClick={() => toggleBlockEditContext()}>
          {be.showContext === false ? t("blockedit.showContext") : t("blockedit.hideContext")}
        </button>
      )}
      {authoring && <DynamicPanel onClose={() => setAuthoring(false)} />}
      {error && <span className="straighten-hint" data-testid="block-edit-error">{error}</span>}
    </div>
  );
}
