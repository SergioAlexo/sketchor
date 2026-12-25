import { useEffect, useRef, useState } from "react";
import { diffToCommands, parseCode, toCode, type ParseIssue } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * Two-way code view of the sketch.
 *
 * Drawing on canvas regenerates the text; editing the text and applying
 * turns the diff into ordinary undoable commands. This same text format
 * is the surface an AI agent will use to read and modify drawings.
 */
export function CodePanel() {
  const revision = useApp((s) => s.revision);
  const [text, setText] = useState(() => toCode(doc));
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<ParseIssue[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!dirty) {
      setText(toCode(doc));
      setErrors([]);
    }
  }, [revision, dirty]);

  const apply = () => {
    const result = parseCode(text);
    if (result.errors.length > 0) {
      setErrors(result.errors);
      return;
    }
    const commands = diffToCommands(doc, result.entities, result.params);
    if (commands.length === 1) {
      bus.execute(commands[0]);
    } else if (commands.length > 1) {
      bus.execute({ type: "batch", commands });
    }
    setDirty(false);
    setErrors([]);
    setText(toCode(doc));
  };

  const revert = () => {
    setDirty(false);
    setErrors([]);
    setText(toCode(doc));
  };

  return (
    <aside className="codepanel">
      <div className="codepanel-header">
        <span>{t("code.title")}</span>
        <div className="codepanel-actions">
          <button className="btn ghost" onClick={revert} disabled={!dirty} title={t("code.revertTitle")}>
            {t("code.revert")}
          </button>
          <button
            className="btn primary"
            onClick={apply}
            disabled={!dirty}
            title={t("code.applyTitle")}
            data-testid="code-apply"
          >
            {t("common.apply")}
          </button>
        </div>
      </div>
      <textarea
        ref={textareaRef}
        className="codepanel-text"
        data-testid="code-text"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
        onKeyDown={(e) => {
          if (e.ctrlKey && e.key === "Enter") {
            e.preventDefault();
            apply();
          }
        }}
      />
      {errors.length > 0 && (
        <div className="code-errors" data-testid="code-errors">
          {errors.map((err, i) => (
            <div key={i}>
              {t("code.error", { line: err.line, message: coreText(err.message) })}
            </div>
          ))}
        </div>
      )}
      <div className="codepanel-footer">
        <code>line L1 from (x, y) to (x, y)</code>
        <code>circle C1 at (x, y) r 20</code>
        <code>param width = 100</code>
        <span className="soon">{t("code.soon")} constraint &middot; dim</span>
      </div>
    </aside>
  );
}
