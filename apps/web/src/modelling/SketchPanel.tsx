import { useEffect, useMemo, useState } from "react";
import {
  angleInput, lengthInput, modelList, newFeatureId, nextFeatureName, PARAMS_TABLE, paramEnv, planeFrame, sketchList,
  type FaceRef, type MainPlane, type PlaneFrame, type Scalar, type SketchPlane, type SketchRecord,
} from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { useViewer } from "../model3d/viewerStore";
import { bus, doc, useApp } from "../state/store";
import { factorFromMm } from "../units";
import { useEscape } from "../useEscape";
import { lengthText } from "./ExtrudePanel";
import { pickedFace, shownTopology } from "./picked";
import { usePart, useRolledBackTo } from "./partStore";
import { done, endPanel, openSketch, useSketchUi, type SketchPanelState } from "./sketchUi";
import { boxOnPlane, clearStage, useStage } from "./stage";

/** Chooses the plane of a new sketch, or another one for an old sketch: a main plane, or a flat face picked on the part. */
export function SketchPanel() {
  const panel = useSketchUi((s) => s.panel);
  return panel ? <Panel key={panel.editing ?? ""} panel={panel} /> : null;
}

const MAIN: readonly MainPlane[] = ["xy", "xz", "yz"];

function Panel({ panel }: { panel: SketchPanelState }) {
  const unit = useApp((s) => s.displayUnit);
  const tab = useApp((s) => s.activeSessionId);
  const part = usePart((s) => s.parts[tab]);
  const selection = useViewer((s) => s.selection);
  const sketch = useMemo(() => sketchList(doc).find((s) => s.name === panel.editing), [panel]);
  const [on, setOn] = useState<MainPlane | FaceRef>(sketch?.plane?.on ?? "xy");
  const [offset, setOffset] = useState(lengthText(sketch?.plane?.offset ?? 0, factorFromMm(unit)));
  const [tiltX, setTiltX] = useState(lengthText(sketch?.plane?.tiltX ?? 0, 1));
  const [tiltY, setTiltY] = useState(lengthText(sketch?.plane?.tiltY ?? 0, 1));
  const [error, setError] = useState<string | null>(null);
  useRolledBackTo(tab, sketch?.id ?? null);
  useEscape(true, () => endPanel(false));

  // Clicking a flat face chooses it.
  useEffect(() => {
    const face = part && pickedFace(part, selection);
    if (face) setOn(face);
  }, [selection, part]);

  const env = paramEnv(doc.records(PARAMS_TABLE));
  const made = ((): { plane: SketchPlane | undefined } | { error: string } => {
    const [move, x, y] = [lengthInput(offset.trim() || "0", env, 1 / factorFromMm(unit)), angleInput(tiltX.trim() || "0", env), angleInput(tiltY.trim() || "0", env)];
    for (const r of [move, x, y]) if (!r.ok) return { error: r.error };
    const given = (r: typeof move | typeof x): Scalar | undefined => (r.ok && r.value !== 0 ? r.value : undefined);
    const [o, tx, ty] = [given(move), given(x), given(y)];
    const plane: SketchPlane = { on, ...(o !== undefined ? { offset: o } : {}), ...(tx !== undefined ? { tiltX: tx } : {}), ...(ty !== undefined ? { tiltY: ty } : {}) };
    return { plane: on === "xy" && Object.keys(plane).length === 1 ? undefined : plane };
  })();

  // The plane itself, as a square as large as the part.
  const shown = "plane" in made ? JSON.stringify(made.plane ?? null) : null;
  useEffect(() => {
    const face = typeof on === "object" ? shownTopology(part) : null;
    let frame: PlaneFrame | null = null;
    if (shown !== null) {
      const plane = (JSON.parse(shown) as SketchPlane | null) ?? undefined;
      const at = planeFrame(plane, env, face);
      if ("frame" in at) frame = at.frame;
    }
    const box = part?.model?.bounds;
    const half = box ? Math.hypot(...box.max.map((v, k) => v - box.min[k])) * 0.6 : 50;
    const on2d = box && frame ? boxOnPlane(box, frame) : { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    const [cx, cy] = [(on2d.minX + on2d.maxX) / 2, (on2d.minY + on2d.maxY) / 2];
    const outline = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => ({ x: cx + x * half, y: cy + y * half }));
    useStage.setState({ regions: frame ? [{ region: { outline, holes: [], area: 4 * half * half }, frame, on: true }] : [], preview: [], onRegion: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, part]);
  useEffect(() => clearStage, []);

  const save = (): void => {
    if ("error" in made) {
      setError(coreText(made.error));
      return;
    }
    const { plane } = made;
    if (sketch) {
      const same = JSON.stringify(sketch.plane) === JSON.stringify(plane);
      if (!same && !done(() => bus.execute({ type: "update-sketch", name: sketch.name, changes: { plane: plane ?? null } }))) {
        setError(t("sketches.planeRefused"));
        return;
      }
      endPanel(true);
      return;
    }
    const rollback = part?.rollback ?? null;
    const index = modelList(doc).findIndex((i) => i.id === rollback);
    const record: SketchRecord = { name: nextFeatureName(doc, "Sketch"), id: newFeatureId(), order: 0, ...(plane ? { plane } : {}) };
    if (!done(() => bus.execute({ type: "add-sketch", sketch: record, ...(index >= 0 ? { index } : {}) }))) return;
    endPanel(true);
    openSketch(record.id);
  };

  const main = (p: MainPlane): string => (p === "xy" ? t("sketches.planeXy") : p === "xz" ? t("sketches.planeXz") : t("sketches.planeYz"));
  return (
    <form
      className="feature-dialog"
      role="dialog"
      aria-label={t("sketches.title")}
      data-testid="sketch-panel"
      onKeyDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <h2>{sketch ? sketch.name : t("sketches.newTitle")}</h2>
      <label className="settings-row">
        <span className="settings-text">{t("sketches.plane")}</span>
        <select data-testid="sketch-plane" value={typeof on === "string" ? on : "face"} onChange={(e) => e.target.value !== "face" && setOn(e.target.value as MainPlane)}>
          {MAIN.map((p) => (
            <option key={p} value={p}>
              {main(p)}
            </option>
          ))}
          {typeof on === "object" && <option value="face">{t("sketches.planeFace")}</option>}
        </select>
      </label>
      {part?.model && <p className="extrude-note">{t("sketches.faceHint")}</p>}
      <label className="settings-row">
        <span className="settings-text">{t("sketches.offset")}</span>
        <input type="text" className="extrude-depth" data-testid="sketch-offset" value={offset} onChange={(e) => setOffset(e.target.value)} />
      </label>
      <label className="settings-row">
        <span className="settings-text">{t("sketches.tiltX")}</span>
        <input type="text" className="extrude-depth" data-testid="sketch-tilt-x" value={tiltX} onChange={(e) => setTiltX(e.target.value)} />
      </label>
      <label className="settings-row">
        <span className="settings-text">{t("sketches.tiltY")}</span>
        <input type="text" className="extrude-depth" data-testid="sketch-tilt-y" value={tiltY} onChange={(e) => setTiltY(e.target.value)} />
      </label>
      {error && (
        <p className="extrude-note error" role="alert" data-testid="sketch-error">
          {error}
        </p>
      )}
      <div className="extrude-actions">
        <button type="button" className="btn ghost" data-testid="sketch-cancel" onClick={() => endPanel(false)}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn primary" data-testid="sketch-create">
          {sketch ? t("common.save") : t("sketches.start")}
        </button>
      </div>
    </form>
  );
}
