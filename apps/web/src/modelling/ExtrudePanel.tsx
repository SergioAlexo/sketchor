import { useEffect, useMemo, useRef, useState } from "react";
import { extrudeSpec, paramEnv, PARAMS_TABLE, profileRegions, solidByDefault, typedNumber, type ProfileRegion } from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { doc, getActiveSession, openModelIntoSession, selectableEntities, useApp } from "../state/store";
import { factorFromMm, formatArea } from "../units";
import { useEscape } from "../useEscape";
import { buildPart, partAsStep } from "./engine";
import { useExtrudeUi } from "./extrudeUi";

/**
 * MD-03: the closed shapes of the drawing become a solid part, in a 3D tab of its own. A temporary window: once drawings
 * have a feature list (MD-04) regions are picked in the drawing itself and the part stays with it.
 */
export function ExtrudePanel() {
  const open = useExtrudeUi((s) => s.open);
  return open ? <Panel onClose={() => useExtrudeUi.getState().setOpen(false)} /> : null;
}

/** The selected shapes if they enclose anything, else the whole drawing. */
function findRegions(): ProfileRegion[] | null {
  const all = selectableEntities();
  const chosen = new Set(useApp.getState().selection);
  if (chosen.size > 0) {
    const some = profileRegions(all.filter((e) => chosen.has(e.id)));
    if (some && some.length > 0) return some;
  }
  return profileRegions(all);
}

function pathOf(region: ProfileRegion): string {
  return [region.outline, ...region.holes].map((ring) => `M${ring.map((p) => `${p.x} ${-p.y}`).join("L")}Z`).join("");
}

function Panel({ onClose }: { onClose: () => void }) {
  const unit = useApp((s) => s.displayUnit);
  const regions = useMemo(findRegions, []);
  const [on, setOn] = useState<ReadonlySet<number>>(() => new Set((regions ?? []).flatMap((r, i) => (solidByDefault(r) ? [i] : []))));
  const [depth, setDepth] = useState(unit === "in" ? "0.5" : unit === "mm" ? "10" : "1");
  const [symmetric, setSymmetric] = useState(false);
  const [flip, setFlip] = useState(false);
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
    const typed = typedNumber(depth, "length", paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
    if (!typed.ok) {
      setError(coreText(typed.error));
      return;
    }
    const made = extrudeSpec((regions ?? []).filter((_, i) => on.has(i)), { depth: typed.value, symmetric, flip });
    if ("error" in made) {
      setError(coreText(made.error));
      return;
    }
    // Becomes a file name, so it stays English like every other one.
    const name = `${getActiveSession().name.replace(/\.[^.]+$/, "")} part`;
    onClose();
    openModelIntoSession(name, buildPart(made.specs, name), null, null, null, () => partAsStep(made.specs, name));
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
          <h2>{t("extrude.title")}</h2>
          <button type="button" className="shortcuts-panel-close" onClick={onClose} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="shortcuts-panel-body">
          {view === null ? (
            <p className="extrude-note" data-testid="extrude-none">
              {t(none ? "extrude.nothingClosed" : "extrude.tooLarge")}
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
                  {t("extrude.create")}
                </button>
              </div>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
