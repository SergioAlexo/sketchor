import { useEffect, useMemo, useState } from "react";
import type { Constraint, Entity } from "@sketchor/core";
import {
  buildConstraints,
  constraintEntityIds,
  constraintOptions,
  removeAxisAlignment,
  newConstraintId,
  resolveConflictCommand,
  type ConstraintKind,
} from "@sketchor/core";
import { constraintValueCommand, constraintValueKind, constraintValueText, paramEnv } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { factorFromMm, formatLength } from "../units";
import { ValidateSketch } from "./ValidateSketch";
import { constraintHint, constraintLabel } from "./constraintText";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * T-45: a distance / radius / angle constraint's value, editable in place. Takes numbers (display unit / degrees),
 * unit suffixes and expressions over the drawing's parameters; Enter or leaving the field applies it in one undo
 * step, Esc puts the old value back, and text that cannot be read stays red with the reason as its tooltip.
 */
function ConstraintValueField({ c, unitToMm }: { c: Constraint; unitToMm: number }) {
  const shown = constraintValueText(c, unitToMm);
  const [draft, setDraft] = useState(shown);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setDraft(shown);
    setError(null);
  }, [shown]);
  const commit = () => {
    if (draft.trim() === shown) return setError(null);
    const r = constraintValueCommand(c, draft, paramEnv(doc.records("params")), unitToMm);
    if ("error" in r) return setError(r.error);
    setError(null);
    bus.execute(r.command);
  };
  return (
    <input
      className="propspanel-input constraint-value"
      value={draft}
      spellCheck={false}
      data-testid={`constraint-value-${c.id}`}
      title={(error && coreText(error)) ?? (constraintValueKind(c) === "angle" ? t("constraints.angleValue") : t("constraints.lengthValue"))}
      style={{ width: 72, ...(error ? { borderColor: "var(--danger, #e5484d)" } : {}) }}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        else if (e.key === "Escape") {
          setDraft(shown);
          setError(null);
        }
      }}
    />
  );
}

/**
 * The constraints panel (roadmap T-41): apply a constraint to what's
 * selected, and see what the sketch already has.
 *
 * Onshape's model — select the geometry, then press the constraint —
 * rather than a modal tool per constraint. Which buttons light up is
 * decided by `constraintBuilder.ts` in the core, and a disabled one says
 * what it would need instead of just being grey.
 *
 * The list below is the other half of the feature: constraints are
 * invisible by nature, so a sketch you can't inspect is a sketch you
 * can't fix. Hovering a row highlights the geometry it holds; the ✕
 * removes it; conflicting ones are called out, since those are the reason
 * a sketch stops behaving.
 */

/** Compact glyphs, in the spirit of the ones every CAD app draws next to constrained geometry. */
export const CONSTRAINT_GLYPHS: Record<ConstraintKind, string> = {
  coincident: "●",
  horizontal: "—",
  vertical: "|",
  parallel: "∥",
  perpendicular: "⊥",
  tangent: "◡",
  equal: "=",
  distance: "↔",
  radius: "R",
  angle: "∠",
  anglePoints: "∠",
  arclength: "⌒",
  fix: "⚓",
  rotation: "↻",
  concentric: "◎",
  midpoint: "◐",
  symmetric: "⋈",
  collinear: "⋯",
  rigid: "▣",
  "point-on-curve": "⊙",
};

export function ConstraintPanel({ onClose }: { onClose: () => void }) {
  const selection = useApp((s) => s.selection);
  const revision = useApp((s) => s.revision);
  const unit = useApp((s) => s.displayUnit);
  const setSelection = useApp((s) => s.setSelection);
  const showGlyphs = useApp((s) => s.showConstraintGlyphs);
  const setShowGlyphs = useApp((s) => s.setShowConstraintGlyphs);
  const highlight = useApp((s) => s.highlightedConstraint);
  const setHighlight = useApp((s) => s.setHighlightedConstraint);

  const entities = useMemo(
    () => selection.map((id) => doc.get(id)).filter((e): e is Entity => !!e),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, revision],
  );
  const options = useMemo(() => constraintOptions(entities), [entities]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const constraints = useMemo(() => doc.constraints(), [revision]);
  const solve = useMemo(() => bus.lastSolve, [revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const conflicts = new Set(solve?.conflicts ?? []);
  const redundant = new Set(solve?.redundant ?? []);
  const showDof = useApp((s) => s.showDofColours);
  const setShowDof = useApp((s) => s.setShowDofColours);
  // Conflicts can include constraints derived from driving dimensions, which doc.constraints() doesn't list.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const conflicting = useMemo(() => doc.solverConstraints().filter((c) => conflicts.has(c.id)), [revision, solve]);

  const apply = (kind: ConstraintKind) => {
    const result = buildConstraints(kind, entities, { newId: newConstraintId });
    if ("error" in result) return;
    // One batch: the constraints and the geometry the solver then moves
    // are a single act, and a single undo.
    bus.execute(
      result.constraints.length === 1
        ? { type: "add-constraint", constraint: result.constraints[0] }
        : { type: "batch", commands: result.constraints.map((constraint) => ({ type: "add-constraint", constraint })) },
    );
  };

  const describe = (c: Constraint): string => {
    const label = constraintLabel(c.type);
    if (c.type === "distance") return `${label} ${formatLength(c.value, unit)}`;
    if (c.type === "radius") return `${label} ${formatLength(c.value, unit)}`;
    if (c.type === "angle") return `${label} ${Math.round((c.value * 180) / Math.PI)}°`;
    return label;
  };

  return (
    <aside className="propspanel" data-testid="constraint-panel">
      <div className="layerpanel-header">
        <span>{t("constraints.heading")}</span>
        <button className="btn ghost sm" onClick={onClose} title={t("common.close")}>
          ✕
        </button>
      </div>

      <div className="constraint-grid" data-testid="constraint-buttons">
        {options.map((option) => (
          <button
            key={option.kind}
            className="constraint-btn"
            disabled={!option.enabled}
            title={t("constraints.button", { name: constraintLabel(option.kind), hint: constraintHint(option) })}
            data-testid={`constraint-${option.kind}`}
            onClick={() => apply(option.kind)}
          >
            <span className="constraint-glyph">{CONSTRAINT_GLYPHS[option.kind]}</span>
            <span className="constraint-name">{constraintLabel(option.kind)}</span>
          </button>
        ))}
      </div>

      <ValidateSketch />

      {constraints.some((c) => c.type === "horizontal" || c.type === "vertical") && (
        <div className="constraint-listhead">
          <button
            className="btn ghost sm"
            title={t("constraints.removeAxisTitle")}
            data-testid="remove-axis-alignment"
            onClick={() => {
              const commands = removeAxisAlignment(doc.constraints(), selection);
              if (commands.length) bus.execute({ type: "batch", commands });
            }}
          >
            {t("constraints.removeAxis")}
          </button>
        </div>
      )}

      <div className="constraint-listhead">
        <span>{t("constraints.count", { count: constraints.length })}</span>
        <label title={t("constraints.glyphsTitle")}>
          <input type="checkbox" checked={showGlyphs} onChange={(e) => setShowGlyphs(e.target.checked)} data-testid="toggle-glyphs" />
          {t("constraints.glyphs")}
        </label>
        <label title={t("constraints.dofTitle")}>
          <input type="checkbox" checked={showDof} onChange={(e) => setShowDof(e.target.checked)} data-testid="toggle-dof-colours" />
          {t("constraints.dof")}
        </label>
      </div>

      {conflicting.length > 0 && (
        <div className="constraint-conflicts" data-testid="constraint-conflicts">
          <div className="constraint-listhead">
            <span>{t("solve.conflicting", { count: conflicting.length })}</span>
          </div>
          {conflicting.map((c) => {
            const isDim = c.id.startsWith("dim:");
            const fix = resolveConflictCommand(c.id, (id) => doc.get(id));
            return (
              <div key={c.id} className="constraint-row conflict" onPointerEnter={() => setHighlight(c.id)} data-testid={`conflict-row-${c.id}`}>
                <span className="constraint-glyph">{CONSTRAINT_GLYPHS[c.type]}</span>
                <span className="constraint-name">{describe(c)}</span>
                <button
                  className="btn ghost sm"
                  disabled={!fix}
                  title={isDim ? t("constraints.makeReferenceTitle") : t("constraints.removeTitle")}
                  data-testid={`conflict-fix-${c.id}`}
                  onClick={() => fix && bus.execute(fix)}
                >
                  {isDim ? t("constraints.makeReference") : t("constraints.delete")}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="constraint-list" onPointerLeave={() => setHighlight(null)}>
        {constraints.length === 0 && <div className="constraint-empty">{t("constraints.empty")}</div>}
        {constraints.map((c) => (
          <div
            key={c.id}
            className={`constraint-row ${conflicts.has(c.id) ? "conflict" : ""} ${redundant.has(c.id) ? "redundant" : ""} ${c.active === false ? "inactive" : ""} ${highlight === c.id ? "hovered" : ""}`}
            data-testid={`constraint-row-${c.id}`}
            onPointerEnter={() => setHighlight(c.id)}
            onClick={() => setSelection(constraintEntityIds(c).filter((id) => !!doc.get(id)))}
            title={
              conflicts.has(c.id)
                ? t("constraints.rowConflict")
                : redundant.has(c.id)
                  ? t("constraints.rowRedundant")
                  : t("constraints.rowSelect")
            }
          >
            <span className="constraint-glyph">{CONSTRAINT_GLYPHS[c.type]}</span>
            {constraintValueKind(c) ? (
              <>
                <span className="constraint-name">{constraintLabel(c.type)}</span>
                <ConstraintValueField c={c} unitToMm={1 / factorFromMm(unit)} />
              </>
            ) : (
              <span className="constraint-name">{describe(c)}</span>
            )}
            <button
              className="layer-del"
              title={c.active === false ? t("constraints.switchOn") : t("constraints.switchOff")}
              data-testid={`constraint-active-${c.id}`}
              onClick={(e) => {
                e.stopPropagation();
                const { active, ...rest } = c;
                bus.execute({ type: "update-constraint", constraint: active === false ? rest : { ...rest, active: false } });
              }}
            >
              {c.active === false ? "○" : "●"}
            </button>
            <button
              className="layer-del"
              title={c.hidden ? t("constraints.showGlyph") : t("constraints.hideGlyph")}
              data-testid={`constraint-hide-${c.id}`}
              onClick={(e) => {
                e.stopPropagation();
                const { hidden, ...rest } = c;
                bus.execute({ type: "update-constraint", constraint: hidden ? rest : { ...rest, hidden: true } });
              }}
            >
              {c.hidden ? "◇" : "◆"}
            </button>
            <button
              className="layer-del"
              title={t("constraints.removeTitle")}
              data-testid={`constraint-remove-${c.id}`}
              onClick={(e) => {
                e.stopPropagation();
                bus.execute({ type: "remove-constraint", id: c.id });
              }}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </aside>
  );
}
