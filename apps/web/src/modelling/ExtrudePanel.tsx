import { useEffect, useMemo, useRef, useState } from "react";
import {
  EXTRUDE_MESSAGES, FEATURE_MESSAGES, featureList, findRegion, lengthInput, MAX_DEPTH, MIN_DEPTH, newFeatureId, nextFeatureName, paramEnv, PARAMS_TABLE, profileRegions,
  regionsInput, sketchShapes, solidByDefault, type FeatureRecord, type FeatureValue, type ProfileRegion, type RegionRef,
} from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { bus, doc, useApp } from "../state/store";
import { factorFromMm, formatArea } from "../units";
import { useEscape } from "../useEscape";
import { useExtrudeUi } from "./extrudeUi";
import { usePart } from "./partStore";

/**
 * Makes an Extrude feature of the drawing's closed shapes, or changes one. The regions are picked in a small picture of the
 * drawing until the drawing and the part share one view (MD-04d).
 */
export function ExtrudePanel() {
  const open = useExtrudeUi((s) => s.open);
  const editing = useExtrudeUi((s) => s.editing);
  return open ? <Panel editing={editing} onClose={() => useExtrudeUi.getState().setOpen(false)} /> : null;
}

/** Which regions are on to begin with: the feature's own; for a new one those the selected shapes enclose, else the usual ones. */
function firstChoice(regions: readonly ProfileRegion[], feature: FeatureRecord | undefined): Set<number> {
  const where = (wanted: (r: ProfileRegion) => boolean): Set<number> => new Set(regions.flatMap((r, i) => (wanted(r) ? [i] : [])));
  const saved = feature?.inputs.regions;
  if (Array.isArray(saved)) {
    const found = new Set((saved as RegionRef[]).map((ref) => findRegion(regions, ref)));
    return where((r) => found.has(r));
  }
  const selected = new Set(useApp.getState().selection);
  if (!feature && selected.size > 0) {
    const enclosed = where((r) => r.loops[0].every((c) => selected.has(c.name) || selected.has(c.name.replace(/\.\d+$/, ""))));
    if (enclosed.size > 0) return enclosed;
  }
  return where(solidByDefault);
}

/** A saved length as the user would type it: an expression as it was, a number in the display unit. */
function lengthText(value: FeatureValue | undefined, factor: number): string {
  if (typeof value === "object" && "expr" in value) return value.expr;
  return typeof value === "number" ? String(Math.round(value * factor * 1e6) / 1e6) : "";
}

function pathOf(region: ProfileRegion): string {
  return [region.outline, ...region.holes].map((ring) => `M${ring.map((p) => `${p.x} ${-p.y}`).join("L")}Z`).join("");
}

function Panel({ editing, onClose }: { editing: string | null; onClose: () => void }) {
  const unit = useApp((s) => s.displayUnit);
  const feature = useMemo(() => featureList(doc).find((f) => f.name === editing), [editing]);
  const regions = useMemo(() => profileRegions(sketchShapes(doc)), []);
  const [on, setOn] = useState<ReadonlySet<number>>(() => firstChoice(regions ?? [], feature));
  const [depth, setDepth] = useState(feature ? lengthText(feature.inputs.depth, factorFromMm(unit)) : unit === "in" ? "0.5" : unit === "mm" ? "10" : "1");
  const [symmetric, setSymmetric] = useState(feature?.inputs.symmetric === true);
  const [flip, setFlip] = useState(feature?.inputs.flip === true);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEscape(true, onClose);
  useEffect(() => field.current?.select(), []);

  const view = useMemo(() => {
    const pts = (regions ?? []).flatMap((r) => r.outline);
    if (pts.length === 0) return null;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pts) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, -p.y);
      y1 = Math.max(y1, -p.y);
    }
    const pad = Math.max(x1 - x0, y1 - y0) * 0.04;
    return `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`;
  }, [regions]);

  const toggle = (i: number): void => {
    const next = new Set(on);
    if (!next.delete(i)) next.add(i);
    setOn(next);
    setError(null);
  };

  const create = (): void => {
    const typed = lengthInput(depth, paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
    if (!typed.ok) {
      setError(coreText(typed.error));
      return;
    }
    const size = Math.abs(typed.mm);
    if (size < MIN_DEPTH || size > MAX_DEPTH || on.size === 0) {
      setError(coreText(on.size === 0 ? EXTRUDE_MESSAGES.regions : EXTRUDE_MESSAGES.depth));
      return;
    }
    const chosen = regionsInput(regions!, regions!.filter((_, i) => on.has(i)));
    onClose();
    if (feature) {
      bus.execute({ type: "update-feature", name: feature.name, changes: { inputs: { regions: chosen, depth: typed.value, symmetric: symmetric || null, flip: flip || null } } });
      return;
    }
    // A new feature goes in above the rollback bar: it is made from the part as it is shown.
    const rollback = usePart.getState().parts[useApp.getState().activeSessionId]?.rollback ?? null;
    const index = featureList(doc).findIndex((f) => f.id === rollback);
    // The name is saved in the file, so it is English like a layer's.
    const made: FeatureRecord = {
      name: nextFeatureName(doc, "Extrude"), id: newFeatureId(), order: 0, type: "extrude",
      inputs: { regions: chosen, depth: typed.value, ...(symmetric ? { symmetric } : {}), ...(flip ? { flip } : {}) },
    };
    bus.execute({ type: "add-feature", feature: made, ...(index >= 0 ? { index } : {}) });
    usePart.setState({ show3d: true });
    // The 3D view has just taken half of the drawing's width: bring all of the drawing back into what is left.
    if (featureList(doc).length === 1) requestAnimationFrame(() => requestAnimationFrame(() => useApp.getState().requestFit()));
  };

  const none = regions !== null && regions.length === 0;
  // Big shapes first, so that a small one inside stays on top and can be clicked.
  const order = (regions ?? []).map((_, i) => i).sort((a, b) => regions![b].area - regions![a].area);
  const area = (regions ?? []).reduce((sum, r, i) => (on.has(i) ? sum + r.area : sum), 0);
  return (
    <div className="cmdpalette-backdrop settings-backdrop" onMouseDown={onClose} onKeyDown={(e) => e.stopPropagation()} data-testid="extrude-panel">
      <form
        className="shortcuts-panel settings-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("extrude.title")}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <div className="shortcuts-panel-head">
          <h2>{feature ? feature.name : t("extrude.title")}</h2>
          <button type="button" className="shortcuts-panel-close" onClick={onClose} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="shortcuts-panel-body">
          {view === null ? (
            <p className="extrude-note" data-testid="extrude-none">
              {none ? t("extrude.nothingClosed") : coreText(FEATURE_MESSAGES.tooLarge)}
            </p>
          ) : (
            <>
              <svg className="extrude-regions" viewBox={view} role="group" aria-label={t("extrude.regions")}>
                {order.map((i) => (
                  <path
                    key={i}
                    d={pathOf(regions![i])}
                    fillRule="evenodd"
                    className={on.has(i) ? "on" : undefined}
                    role="checkbox"
                    aria-checked={on.has(i)}
                    aria-label={t("extrude.region", { number: i + 1 })}
                    tabIndex={0}
                    data-testid={`extrude-region-${i}`}
                    onClick={() => toggle(i)}
                    onKeyDown={(e) => {
                      if (e.key !== " ") return;
                      e.preventDefault();
                      toggle(i);
                    }}
                  />
                ))}
              </svg>
              <p className="extrude-note">{t("extrude.hint", { on: on.size, count: regions!.length, area: formatArea(area, unit) })}</p>
              <label className="settings-row">
                <span className="settings-text">
                  {t("extrude.depth")}
                  <small>{t("extrude.depthNote")}</small>
                </span>
                <input ref={field} type="text" className="extrude-depth" data-testid="extrude-depth" value={depth} onChange={(e) => setDepth(e.target.value)} />
              </label>
              <label className="settings-row">
                <span className="settings-text">{t("extrude.symmetric")}</span>
                <input type="checkbox" data-testid="extrude-symmetric" checked={symmetric} onChange={(e) => setSymmetric(e.target.checked)} />
              </label>
              <label className="settings-row">
                <span className="settings-text">{t("extrude.flip")}</span>
                <input type="checkbox" data-testid="extrude-flip" checked={flip} disabled={symmetric} onChange={(e) => setFlip(e.target.checked)} />
              </label>
              {error && (
                <p className="extrude-note error" role="alert" data-testid="extrude-error">
                  {error}
                </p>
              )}
              <div className="extrude-actions">
                <button type="submit" className="btn primary" data-testid="extrude-create">
                  {feature ? t("common.save") : featureList(doc).length > 0 ? t("extrude.add") : t("extrude.create")}
                </button>
              </div>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
