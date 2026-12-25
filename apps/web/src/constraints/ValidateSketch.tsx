import { useEffect, useState } from "react";
import { AUTO_KINDS, type Finding, type FindingKind } from "@sketchor/core";
import { useApp } from "../state/store";
import { applyFindings, scanSketch, tolerances } from "./validate";
import { t, tOr } from "../i18n";

const LABELS: Record<FindingKind, string> = {
  degenerate: "Zero-size geometry",
  coincident: "Ends that meet, not tied",
  horizontal: "Nearly horizontal",
  vertical: "Nearly vertical",
  equal: "Equal size (optional)",
};

/** One tolerance; anything that is not a positive number up to `max` is ignored. */
function Tolerance({ label, field, max, onChange }: { label: string; field: keyof typeof tolerances; max: number; onChange: () => void }) {
  const [draft, setDraft] = useState(String(tolerances[field]));
  return (
    <label className="constraint-name">
      {label}{" "}
      <input
        className="propspanel-input"
        style={{ width: 56 }}
        value={draft}
        data-testid={`validate-${field}`}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          setDraft(e.target.value);
          const v = Number(e.target.value);
          if (v > 0 && v <= max) {
            tolerances[field] = v;
            onChange();
          }
        }}
      />
    </label>
  );
}

/** SK-02: find what an imported drawing is missing and add it, by kind or all at once. */
export function ValidateSketch() {
  const revision = useApp((s) => s.revision);
  const setSelection = useApp((s) => s.setSelection);
  const [findings, setFindings] = useState<Finding[] | null>(null);
  // The report describes one state of the drawing; after any edit it is read again.
  useEffect(() => {
    setFindings((old) => (old ? scanSketch() : old));
  }, [revision]);

  const kinds = (Object.keys(LABELS) as FindingKind[]).filter((k) => findings?.some((f) => f.kind === k));
  const automatic = findings?.filter((f) => AUTO_KINDS.includes(f.kind)).length ?? 0;

  return (
    <div className="constraint-validate">
      <div className="constraint-listhead">
        <button
          className="btn ghost sm"
          title={t("validate.title")}
          data-testid="validate-sketch"
          onClick={() => setFindings(scanSketch())}
        >
          {t("validate.button")}
        </button>
        {automatic > 0 && (
          <button className="btn ghost sm" data-testid="validate-fix-all" onClick={() => applyFindings(findings!)}>
            {t("validate.fixAll", { count: automatic })}
          </button>
        )}
      </div>
      {findings && (
        <div className="constraint-row">
          <Tolerance label={t("validate.gap")} field="distance" max={100} onChange={() => setFindings(scanSketch())} />
          <Tolerance label={t("validate.lean")} field="degrees" max={20} onChange={() => setFindings(scanSketch())} />
        </div>
      )}
      {findings && kinds.length === 0 && <div className="constraint-empty">{t("validate.nothing")}</div>}
      {kinds.map((kind) => {
        const list = findings!.filter((f) => f.kind === kind);
        return (
          <div key={kind} className="constraint-row" data-testid={`validate-${kind}`}>
            <span
              className="constraint-name"
              title={t("validate.select")}
              onClick={() => setSelection([...new Set(list.flatMap((f) => f.ids))])}
            >
              {t("validate.row", { kind: tOr(`validate.kind.${kind}`, LABELS[kind]), count: list.length })}
            </span>
            <button className="btn ghost sm" data-testid={`validate-fix-${kind}`} onClick={() => applyFindings(list, [kind])}>
              {t("validate.fix")}
            </button>
          </div>
        );
      })}
    </div>
  );
}
