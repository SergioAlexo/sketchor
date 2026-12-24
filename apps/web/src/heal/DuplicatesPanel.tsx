import { duplicateIssueLabel } from "@sketchor/core";
import { fixAllDuplicatesAction, fixOneDuplicate, rescanDuplicates, useApp } from "../state/store";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * Lists redundant-geometry findings (duplicate circles, duplicate points,
 * overlapping/duplicate lines) from the most recent scan — the "holes on
 * holes" case — with a tolerance input and fix-selected / fix-all / re-scan
 * actions. Mirrors DiagnosticsPanel's layout for the unjointed-line scan.
 *
 * Also lists line crossings from the same scan — two edges that cross
 * mid-span. These are read-only: unlike a duplicate, a genuine crossing has
 * no unambiguous "extra" copy to delete, so there's no Fix button here, only
 * "frame this finding" for manual review.
 */
export function DuplicatesPanel({ onClose }: { onClose: () => void }) {
  const issues = useApp((s) => s.duplicateIssues);
  const crossings = useApp((s) => s.crossingIssues);
  const options = useApp((s) => s.duplicateOptions);
  const setOptions = useApp((s) => s.setDuplicateOptions);
  const setFocus = useApp((s) => s.setDuplicateFocus);

  const [before, after] = t("heal.none").split("{button}");

  return (
    <aside className="diagpanel" data-testid="duplicates-panel">
      <div className="diagpanel-header">
        <span>{t("heal.duplicates")}</span>
        <button className="btn ghost" onClick={onClose} title={t("common.hidePanel")}>
          ✕
        </button>
      </div>

      <div className="diagpanel-options">
        <label>
          {t("heal.tolerance")}
          <input
            type="number"
            min="0"
            step="0.1"
            value={options.tolerance}
            onChange={(e) => setOptions({ tolerance: Math.max(0, Number(e.target.value) || 0) })}
          />
        </label>
      </div>

      <div className="diagpanel-actions">
        <button className="btn ghost" onClick={rescanDuplicates} data-testid="dup-rescan">
          {t("heal.rescan")}
        </button>
        <button
          className="btn primary"
          onClick={fixAllDuplicatesAction}
          disabled={issues.length === 0}
          data-testid="dup-fix-all"
        >
          {t("validate.fixAll", { count: issues.length })}
        </button>
      </div>

      <div className="diagpanel-list">
        {issues.length === 0 ? (
          <div className="diagpanel-empty">
            {before}
            <strong>{t("heal.rescan")}</strong>
            {after}
          </div>
        ) : (
          issues.map((issue) => (
            <div key={issue.id} className="diag-row" data-testid="dup-row">
              <button
                className="diag-row-main"
                onClick={() => setFocus({ ...issue.location })}
                title={t("heal.frame")}
              >
                <span className="diag-row-label">{coreText(duplicateIssueLabel(issue))}</span>
                <span className="diag-row-entities">{t("heal.entities", { count: issue.entityIds.length })}</span>
              </button>
              <button className="btn ghost" onClick={() => fixOneDuplicate(issue.id)} data-testid="dup-fix-one">
                {t("validate.fix")}
              </button>
            </div>
          ))
        )}
      </div>

      {crossings.length > 0 && (
        <>
          <div className="diagpanel-header">
            <span>{t("heal.crossings", { count: crossings.length })}</span>
          </div>
          <div className="diagpanel-list">
            {crossings.map((issue) => (
              <div key={issue.id} className="diag-row" data-testid="crossing-row">
                <button
                  className="diag-row-main"
                  onClick={() => setFocus({ ...issue.location })}
                  title={t("heal.frameCrossing")}
                >
                  <span className="diag-row-label">{t("heal.lineCrossing")}</span>
                  <span className="diag-row-entities">{t("heal.entities", { count: issue.entityIds.length })}</span>
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </aside>
  );
}
