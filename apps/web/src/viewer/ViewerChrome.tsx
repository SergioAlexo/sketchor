import { useEffect, useState } from "react";
import { layerOf } from "@sketchor/core";
import { openDrawing } from "../io/drawingFile";
import { t } from "../i18n";
import { useSpaceState } from "../layouts/layoutState";
import { printDrawing } from "../print/printDrawing";
import { closeTab, doc, getSessions, isModelSession, measurementText, switchToSession, useApp } from "../state/store";
import { ThemePicker } from "../theme/ThemePicker";
import { DISPLAY_UNITS, type DisplayUnit } from "../units";
import { awaitingSecondPoint } from "./tapMeasure";
import { useViewMode } from "./viewMode";

/**
 * The whole interface of view mode (see viewMode.ts): one row on top (open,
 * which file, layers, menu) and one at the bottom (fit, measure, edit), with
 * the measurement between the drawing and the thumb. A 3D tab keeps its own
 * toolbar and only borrows the readout.
 */

const S = { stroke: "currentColor", strokeWidth: 1.9, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;
const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d={d} {...S} />
  </svg>
);
const ICON = {
  open: "M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z",
  layers: "M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5",
  menu: "M12 5v.01M12 12v.01M12 19v.01",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  measure: "M3 15L15 3l6 6L9 21zM14 4l2 2M11 7l2 2M8 10l2 2M5 13l2 2",
  edit: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z",
  eyeOff: "M4 4l16 16M9.6 5.2A9.9 9.9 0 0112 5c6.5 0 10 6 10 6a17 17 0 01-3.3 3.8M6.5 7.3A17 17 0 002 11s3.5 6 10 6a9.7 9.7 0 003.3-.6",
};

function useActiveSession() {
  const activeId = useApp((s) => s.activeSessionId);
  useApp((s) => s.sessionsVersion);
  return getSessions().find((s) => s.id === activeId);
}

export function ViewerTopBar() {
  const session = useActiveSession();
  const sessions = getSessions();
  const model = isModelSession(session);
  const { panel, togglePanel, closePanel, setEnabled } = useViewMode();
  const unit = useApp((s) => s.displayUnit);
  const setUnit = useApp((s) => s.setDisplayUnit);
  useApp((s) => s.revision);
  const empty = !model && doc.all().length === 0;

  useEffect(() => {
    if (panel !== "menu" && panel !== "theme") return;
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest(".action-menu-wrap")) closePanel();
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [panel, closePanel]);

  return (
    <header className="viewer-top" data-testid="viewer-top">
      <button className="viewer-icon" aria-label={t("viewer.open")} title={t("viewer.open")} data-testid="open-file" onClick={() => void openDrawing()}>
        <Icon d={ICON.open} />
      </button>
      {sessions.length > 1 ? (
        <select className="viewer-title" aria-label={t("viewer.files")} data-testid="viewer-files" value={session?.id} onChange={(e) => switchToSession(e.target.value)}>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      ) : (
        <span className="viewer-title">{empty ? "Sketchor" : session?.name}</span>
      )}
      {!empty && (
        <button
          className={`viewer-icon ${panel === "layers" ? "active" : ""}`}
          aria-label={t(model ? "structure.heading" : "layers.heading")}
          title={t(model ? "structure.heading" : "layers.heading")}
          aria-pressed={panel === "layers"}
          data-testid="toggle-layers"
          onClick={() => togglePanel("layers")}
        >
          <Icon d={ICON.layers} />
        </button>
      )}
      <div className="action-menu-wrap">
        <button className="viewer-icon" aria-label={t("viewer.menu")} title={t("viewer.menu")} aria-expanded={panel === "menu"} data-testid="viewer-menu" onClick={() => togglePanel("menu")}>
          <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
            <path d={ICON.menu} {...S} strokeWidth={3.2} />
          </svg>
        </button>
        {panel === "menu" && (
          <div className="action-menu viewer-menu" data-testid="viewer-menu-list">
            <button data-testid="viewer-edit" onClick={() => setEnabled(false)}>
              {t("viewer.editTools")}
            </button>
            <label className="viewer-menu-row">
              {t("core.Units")}
              <select value={unit} data-testid="unit-select" onChange={(e) => setUnit(e.target.value as DisplayUnit)}>
                {DISPLAY_UNITS.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </select>
            </label>
            {!model && !empty && (
              <button
                data-testid="print"
                onClick={() => {
                  closePanel();
                  printDrawing();
                }}
              >
                {t("viewer.print")}
              </button>
            )}
            <button data-testid="viewer-theme" onClick={() => togglePanel("theme")}>
              {t("viewer.theme")}
            </button>
            {session && !empty && (
              <button
                data-testid="viewer-close-file"
                onClick={() => {
                  closePanel();
                  closeTab(session.id);
                }}
              >
                {t("viewer.closeFile")}
              </button>
            )}
          </div>
        )}
        {panel === "theme" && <ThemePicker onClose={closePanel} language />}
      </div>
    </header>
  );
}

/** Shown instead of an empty grid: the one thing to do is to open something. */
export function ViewerEmpty() {
  useApp((s) => s.revision);
  const session = useActiveSession();
  if (!session || isModelSession(session) || doc.all().length > 0) return null;
  return (
    <div className="viewer-empty" data-testid="viewer-empty">
      <button className="viewer-open" data-testid="viewer-open" onClick={() => void openDrawing()}>
        <Icon d={ICON.open} />
        {t("viewer.open")}
      </button>
      <p>{t("viewer.emptyHint")}</p>
    </div>
  );
}

const HINT_KEY = "sketchor.viewerHint.v1";
function hintSeen(): boolean {
  try {
    return localStorage.getItem(HINT_KEY) === "1";
  } catch {
    return false;
  }
}

/** The measurement, or what to tap next. */
function Readout() {
  const measurement = useApp((s) => s.measurement);
  const unit = useApp((s) => s.displayUnit);
  const measuring = useApp((s) => s.tool === "measure");
  const setMeasurement = useApp((s) => s.setMeasurement);
  const space = useSpaceState();
  const [seen, setSeen] = useState(hintSeen);
  const [copied, setCopied] = useState(false);

  // The "tap something" tip has done its job once anything was measured.
  useEffect(() => {
    if (!measurement || seen) return;
    setSeen(true);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* storage blocked: the tip shows again next time */
    }
  }, [measurement, seen]);
  useEffect(() => setCopied(false), [measurement]);

  if (measuring && (!measurement || awaitingSecondPoint(measurement))) {
    return <div className="viewer-hint" data-testid="viewer-hint">{t(measurement ? "viewer.tapSecond" : "viewer.tapFirst")}</div>;
  }
  if (!measurement) return seen ? null : <div className="viewer-hint" data-testid="viewer-hint">{t("viewer.tapObject")}</div>;
  const text = measurementText(measurement, unit);
  return (
    <div className="viewer-readout" data-testid="measure-readout">
      <span className="viewer-readout-text">
        {text}
        {/* A sheet is drawn in paper millimetres; its views are usually scaled. */}
        {space.layout && !space.mspace && <small>{t("viewer.onPaper")}</small>}
      </span>
      <button className="btn ghost" data-testid="measure-copy" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined)}>
        {t(copied ? "common.copied" : "common.copy")}
      </button>
      <button className="btn ghost" aria-label={t("common.clear")} title={t("common.clear")} data-testid="viewer-clear" onClick={() => setMeasurement(null)}>
        ✕
      </button>
    </div>
  );
}

export function ViewerBottomBar() {
  const model = isModelSession(useActiveSession());
  const measuring = useApp((s) => s.tool === "measure");
  const setTool = useApp((s) => s.setTool);
  const setMeasurement = useApp((s) => s.setMeasurement);
  const requestFit = useApp((s) => s.requestFit);
  const setEnabled = useViewMode((s) => s.setEnabled);
  const notice = useApp((s) => s.saveNotice);
  useApp((s) => s.revision);
  const empty = !model && doc.all().length === 0;
  return (
    <footer className="viewer-bottom" data-testid="viewer-bottom">
      {notice && (
        <div className={`viewer-notice ${notice.kind === "error" ? "error" : ""}`} role="status" data-testid="save-notice">
          {notice.message}
        </div>
      )}
      {/* The 3D viewer portals its measurement readout in here. */}
      {model && <div id="model-measure-slot" className="viewer-model-readout" />}
      {!model && !empty && (
        <>
          <Readout />
          <nav className="viewer-actions">
            <button className="viewer-action" data-testid="viewer-fit" onClick={requestFit}>
              <Icon d={ICON.fit} />
              {t("model.fit")}
            </button>
            <button
              className={`viewer-action ${measuring ? "active" : ""}`}
              aria-pressed={measuring}
              data-testid="viewer-measure"
              onClick={() => {
                setMeasurement(null);
                setTool(measuring ? "pan" : "measure");
              }}
            >
              <Icon d={ICON.measure} />
              {t("toolrail.measure")}
            </button>
            <button className="viewer-action" data-testid="viewer-edit-button" onClick={() => setEnabled(false)}>
              <Icon d={ICON.edit} />
              {t("common.edit")}
            </button>
          </nav>
        </>
      )}
    </footer>
  );
}

/** Layers as a viewer needs them: a tap on the row hides or shows it, nothing else. */
export function ViewerLayers() {
  const layers = useApp((s) => s.layers);
  const toggleLayer = useApp((s) => s.toggleLayer);
  useApp((s) => s.revision);
  const counts = new Map<string, number>();
  for (const e of doc.all()) counts.set(layerOf(e), (counts.get(layerOf(e)) ?? 0) + 1);
  const hidden = layers.filter((l) => !l.visible);
  return (
    <aside className="layerpanel" data-testid="viewer-layers">
      <div className="layerpanel-header">
        <span>{t("layers.heading")}</span>
        <button className="btn ghost" disabled={hidden.length === 0} data-testid="viewer-layers-all" onClick={() => hidden.forEach((l) => toggleLayer(l.name))}>
          {t("viewer.showAllLayers")}
        </button>
      </div>
      <div className="layerpanel-list">
        {layers.map((l) => (
          <button key={l.name} className={`viewer-layer ${l.visible ? "" : "off"}`} aria-pressed={l.visible} data-testid={`viewer-layer-${l.name}`} onClick={() => toggleLayer(l.name)}>
            <Icon d={l.visible ? ICON.eye : ICON.eyeOff} />
            <span className="layer-name">{l.name}</span>
            <span className="layer-count">{counts.get(l.name) ?? 0}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}

/** In the editor's toolbar: the way back to view mode. */
export function ViewModeButton() {
  const setEnabled = useViewMode((s) => s.setEnabled);
  return (
    <button className="action action-labeled" title={t("viewer.viewModeTitle")} data-testid="enter-view-mode" onClick={() => setEnabled(true)}>
      <Icon d={ICON.eye} />
      <span className="action-label">{t("viewer.viewMode")}</span>
    </button>
  );
}
