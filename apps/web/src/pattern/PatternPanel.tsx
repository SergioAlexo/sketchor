import { useEffect, useState } from "react";
import { centroidOfEntities, pathOf, pathPatternCopyCount, patternCopyCount, patternOf, type Entity, type EntityId, type PathArraySpec, type PathPattern, type PatternExpressions, type PatternSpec } from "@sketchor/core";
import { type PatternText, type PatternTexts, NEW_TEXTS, PatternInput, readPattern, textsOf } from "./PatternInput";
import { applyPathArray, applyPattern, doc, explodePattern, updatePattern, useApp } from "../state/store";
import { getTool } from "../tools";
import type { ArrayPathTool } from "../tools/arrayPathTool";
import { t } from "../i18n";

/**
 * Pattern (array) panel: repeats the current selection in a grid, around a
 * circle or along a path. The copies are ordinary entities added in one undoable step; the
 * array is also recorded (SK-09), so selecting any of its members brings its
 * parameters back here to be changed.
 */
export function PatternPanel({ onClose }: { onClose: () => void }) {
  const selection = useApp((s) => s.selection);
  const revision = useApp((s) => s.revision);

  const [kind, setKind] = useState<PatternSpec["kind"] | "path">("rectangular");
  // T-35: kept here, not in the tab, so switching tabs does not lose the picked path.
  const [path, setPath] = useState<PathDraft>(NEW_PATH);
  const [texts, setTexts] = useState<PatternTexts>(NEW_TEXTS);
  const setText: PatternText = (field, text) => setTexts((now) => ({ ...now, [field]: text }));
  const [rotateItems, setRotateItems] = useState(true);
  const [extent, setExtent] = useState(false);
  const [centred, setCentred] = useState(false);
  const [followLine, setFollowLine] = useState(false);

  // Default the circular centre to the selection's centroid, recomputed as the
  // selection changes so it stays sensible without extra fiddling.
  const selectionEntities = selection.map((id) => doc.get(id)).filter((e): e is Entity => !!e);
  const centroid = selectionEntities.length ? centroidOfEntities(selectionEntities) : { x: 0, y: 0 };
  const [centerOverride, setCenterOverride] = useState<{ x: string; y: string } | null>(null);
  const center = centerOverride
    ? { x: Number(centerOverride.x) || 0, y: Number(centerOverride.y) || 0 }
    : centroid;

  // SK-09: the recorded array the selection belongs to, whose values the fields then show.
  const current = selection.map((id) => patternOf(doc, id)).find((p) => !!p) ?? null;
  const currentKey = current ? JSON.stringify([current.name, current.spec, current.expressions]) : "";
  useEffect(() => {
    if (!current) return;
    const s = current.spec;
    if (s.kind === "path" || s.kind === "mirror") return;
    setKind(s.kind);
    setTexts((now) => ({ ...now, ...textsOf(s, current.expressions) }));
    if (s.kind === "rectangular") {
      setExtent(!!s.extent);
      setCentred(!!s.centred);
      setFollowLine(!!s.direction);
    } else {
      setRotateItems(s.rotateItems);
      setCenterOverride({ x: String(s.center.x), y: String(s.center.y) });
    }
    // Only when another pattern (or new values of this one) comes into view, not on every render.
  }, [currentKey]);

  // The grid's direction: a recorded array keeps its own line, a new one takes the line selected last.
  const recordedLine = current?.spec.kind === "rectangular" ? current.spec.direction : undefined;
  const line = recordedLine ?? (selectionEntities.length > 1 ? [...selectionEntities].reverse().find((e) => e.type === "line")?.id : undefined);
  const direction = followLine ? line : undefined;

  const { values, valid, expressions } = readPattern(kind === "circular" ? "circular" : "rectangular", texts);
  const { columns, rows, columnSpacing, rowSpacing, count, totalAngle } = values;
  const spec: PatternSpec =
    kind !== "circular"
      ? { kind: "rectangular", columns, rows, columnSpacing, rowSpacing, ...(extent ? { extent } : {}), ...(centred ? { centred } : {}), ...(direction ? { direction } : {}) }
      : { kind, count, center, totalAngle, rotateItems };

  const sourceCount = selection.filter((id) => id !== (spec.kind === "rectangular" ? spec.direction : undefined)).length;
  const willAdd = sourceCount ? patternCopyCount(spec, sourceCount) : 0;

  if (current && current.spec.kind === "mirror") {
    return <LinkedMirror name={current.name} followsLine={!!current.spec.line} onClose={onClose} />;
  }

  if (current && current.spec.kind === "path") {
    return <PathArrayFields key={currentKey} name={current.name} spec={current.spec} recorded={current.expressions} onClose={onClose} />;
  }

  return (
    <aside className="diagpanel" data-testid="pattern-panel">
      <div className="diagpanel-header">
        <span>{t("pattern.heading")}</span>
        <button className="btn ghost" onClick={onClose} title={t("common.hidePanel")}>
          ✕
        </button>
      </div>

      <div className="filexplorer-toolbar">
        <div className="filexplorer-toggle" role="group" aria-label={t("pattern.type")}>
          <button
            className={kind === "rectangular" ? "active" : ""}
            onClick={() => setKind("rectangular")}
            data-testid="pattern-kind-rect"
          >
            {t("pattern.grid")}
          </button>
          <button
            className={kind === "circular" ? "active" : ""}
            onClick={() => setKind("circular")}
            data-testid="pattern-kind-circular"
          >
            {t("pattern.circular")}
          </button>
          <button className={kind === "path" ? "active" : ""} onClick={() => setKind("path")} data-testid="pattern-kind-path">
            {t("pattern.alongPath")}
          </button>
        </div>
      </div>

      {kind === "path" && <NewPathArray draft={path} setDraft={setPath} selection={selection} revision={revision} />}

      {kind !== "path" && (<>
      <div className="diagpanel-options">
        {kind === "rectangular" ? (
          <>
            <label>
              {t("pattern.columns")}
              <PatternInput field="columns" texts={texts} setText={setText} testId="pattern-columns" />
            </label>
            <label>
              {extent ? t("pattern.totalWidth") : t("pattern.columnSpacing")}
              <PatternInput field="columnSpacing" texts={texts} setText={setText} testId="pattern-col-spacing" />
            </label>
            <label>
              {t("pattern.rows")}
              <PatternInput field="rows" texts={texts} setText={setText} testId="pattern-rows" />
            </label>
            <label>
              {extent ? t("pattern.totalHeight") : t("pattern.rowSpacing")}
              <PatternInput field="rowSpacing" texts={texts} setText={setText} testId="pattern-row-spacing" />
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={extent} onChange={(e) => setExtent(e.target.checked)} data-testid="pattern-extent" />
              {t("pattern.extent")}
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={centred} onChange={(e) => setCentred(e.target.checked)} data-testid="pattern-centred" />
              {t("pattern.centred")}
            </label>
            {line && (
              <label className="checkbox" title={t("pattern.followTitle")}>
                <input type="checkbox" checked={followLine} onChange={(e) => setFollowLine(e.target.checked)} data-testid="pattern-direction" />
                {t("pattern.follow")}
              </label>
            )}
          </>
        ) : (
          <>
            <label>
              {t("pattern.count")}
              <PatternInput field="count" texts={texts} setText={setText} testId="pattern-count" />
            </label>
            <label>
              {t("pattern.sweep")}
              <PatternInput field="totalAngle" texts={texts} setText={setText} testId="pattern-angle" />
            </label>
            <label>
              {t("pattern.centreX")}
              <input
                type="number"
                value={centerOverride ? centerOverride.x : Math.round(centroid.x * 1000) / 1000}
                onChange={(e) =>
                  setCenterOverride({ x: e.target.value, y: centerOverride?.y ?? String(centroid.y) })
                }
                data-testid="pattern-center-x"
              />
            </label>
            <label>
              {t("pattern.centreY")}
              <input
                type="number"
                value={centerOverride ? centerOverride.y : Math.round(centroid.y * 1000) / 1000}
                onChange={(e) =>
                  setCenterOverride({ x: centerOverride?.x ?? String(centroid.x), y: e.target.value })
                }
                data-testid="pattern-center-y"
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={rotateItems}
                onChange={(e) => setRotateItems(e.target.checked)}
                data-testid="pattern-rotate"
              />
              {t("pattern.rotate")}
            </label>
            {centerOverride && (
              <button className="btn ghost sm" onClick={() => setCenterOverride(null)}>
                {t("pattern.resetCentre")}
              </button>
            )}
          </>
        )}
      </div>

      <div className="diagpanel-actions">
        {current && (
          <>
            <button className="btn primary" disabled={!valid} onClick={() => updatePattern(current.name, spec, expressions)} data-testid="pattern-update">
              {t("pattern.update", { name: current.name })}
            </button>
            <button className="btn" onClick={() => explodePattern(current.name)} title={t("pattern.explodeTitle")} data-testid="pattern-explode">
              {t("common.explode")}
            </button>
          </>
        )}
        <button
          className="btn primary"
          onClick={() => applyPattern(spec, expressions)}
          disabled={!valid || willAdd === 0}
          data-testid="pattern-apply"
        >
          {t("pattern.apply", { count: willAdd })}
        </button>
      </div>

      <div className="diagpanel-list">
        <div className="diagpanel-empty" data-revision={revision}>
          {selection.length === 0
            ? t("pattern.selectFirst")
            : t("pattern.summary", { sources: sourceCount, count: willAdd })}
        </div>
      </div>
      </>)}
    </aside>
  );
}

interface PathDraft extends PathLayout {
  path: EntityId | null;
  replaceSource: boolean;
  linked: boolean;
}

const NEW_PATH: PathDraft = { path: null, mode: "count", texts: { ...NEW_TEXTS, count: "5" }, align: true, replaceSource: false, linked: true };

/** T-35: the form for a new array along a path. The path is clicked on the canvas (it need not be selected). */
function NewPathArray({ draft, setDraft, selection, revision }: { draft: PathDraft; setDraft: (next: (d: PathDraft) => PathDraft) => void; selection: EntityId[]; revision: number }) {
  const { path, linked, texts, mode, align, replaceSource } = draft;
  const { values, valid, expressions } = readPattern("path", texts, mode);
  const layout = { mode, align, count: values.count, spacing: values.spacing, replaceSource: !linked && replaceSource };
  const target = path ? doc.get(path) : undefined;
  const usable = !!target && pathOf(target) !== null;
  const set = (patch: Partial<PathDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const sources = selection.filter((id) => id !== path).map((id) => doc.get(id)).filter((e): e is Entity => !!e);
  const willAdd = usable && path && valid ? pathPatternCopyCount(doc, { ...layout, path }, sources) : 0;
  const pick = () => {
    // The tool switch first: it cancels whatever was running, which would also drop the request.
    useApp.getState().setTool("arraypath");
    (getTool("arraypath") as ArrayPathTool).choosePath((id) => set({ path: id }));
  };
  return (
    <>
      <div className="diagpanel-options">
        <button className="btn" onClick={pick} title={t("pattern.pickPathTitle")} data-testid="pattern-pick-path">
          {usable ? t("pattern.pathChange", { name: target.name ?? target.type }) : t("pattern.pickPath")}
        </button>
        <PathLayoutFields draft={draft} set={set} />
        <label className="checkbox" title={t("pattern.linkedTitle")}>
          <input type="checkbox" checked={linked} onChange={(e) => set({ linked: e.target.checked })} data-testid="pattern-path-linked" />
          {t("pattern.linked")}
        </label>
        {!linked && (
          <label className="checkbox">
            <input type="checkbox" checked={draft.replaceSource} onChange={(e) => set({ replaceSource: e.target.checked })} data-testid="pattern-path-replace" />
            {t("pattern.deleteOriginals")}
          </label>
        )}
      </div>
      <div className="diagpanel-actions">
        <button className="btn primary" disabled={willAdd === 0} onClick={() => path && applyPathArray({ ...layout, path }, linked, expressions)} data-testid="pattern-apply">
          {t("pattern.apply", { count: willAdd })}
        </button>
      </div>
      <div className="diagpanel-list">
        <div className="diagpanel-empty" data-revision={revision}>
          {sources.length === 0
            ? t("pattern.selectThenPath")
            : !usable
              ? t("pattern.needPath")
              : t("pattern.summary", { sources: sources.length, count: willAdd })}
        </div>
      </div>
    </>
  );
}

type PathLayout = Pick<PathPattern, "mode" | "align"> & { texts: PatternTexts };

/** Count or spacing, and whether the copies turn: shared by a new and a recorded path array. */
function PathLayoutFields({ draft, set }: { draft: PathLayout; set: (patch: Partial<PathLayout>) => void }) {
  const byCount = draft.mode === "count";
  return (
    <>
      <label className="checkbox">
        <input type="checkbox" checked={!byCount} onChange={(e) => set({ mode: e.target.checked ? "spacing" : "count" })} data-testid="pattern-path-by-spacing" />
        {t("pattern.bySpacing")}
      </label>
      <label>
        {byCount ? t("pattern.count") : t("pattern.spacing")}
<PatternInput
          key={draft.mode}
          field={draft.mode}
          texts={draft.texts}
          setText={(field, text) => set({ texts: { ...draft.texts, [field]: text } })}
          testId="pattern-path-value"
        />
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={draft.align} onChange={(e) => set({ align: e.target.checked })} data-testid="pattern-path-align" />
        {t("pattern.align")}
      </label>
    </>
  );
}

/** SK-09: the values of a recorded array along a path (made here or by the `arraypath` tool with `keep`). */
function PathArrayFields({ name, spec, recorded, onClose }: { name: string; spec: PathArraySpec; recorded?: PatternExpressions; onClose: () => void }) {
  const [draft, setDraft] = useState<PathLayout>({ mode: spec.mode, align: spec.align, texts: { ...NEW_TEXTS, ...textsOf(spec, recorded) } });
  const { values, valid, expressions } = readPattern("path", draft.texts, draft.mode);
  return (
    <aside className="diagpanel" data-testid="pattern-panel">
      <div className="diagpanel-header">
        <span>{t("pattern.arrayAlongPath")}</span>
        <button className="btn ghost" onClick={onClose} title={t("common.hidePanel")}>
          ✕
        </button>
      </div>
      <div className="diagpanel-options">
        <PathLayoutFields draft={draft} set={(patch) => setDraft({ ...draft, ...patch })} />
      </div>
      <div className="diagpanel-actions">
        <button className="btn primary" disabled={!valid} onClick={() => updatePattern(name, { ...spec, mode: draft.mode, align: draft.align, count: values.count, spacing: values.spacing }, expressions)} data-testid="pattern-update">
          {t("pattern.update", { name })}
        </button>
        <button className="btn" onClick={() => explodePattern(name)} title={t("pattern.explodeTitle")} data-testid="pattern-explode">
          {t("common.explode")}
        </button>
      </div>
    </aside>
  );
}

/** SK-09: a mirror made with "keep linked". It has no numbers to edit, only the link to drop. */
function LinkedMirror({ name, followsLine, onClose }: { name: string; followsLine: boolean; onClose: () => void }) {
  return (
    <aside className="diagpanel" data-testid="pattern-panel">
      <div className="diagpanel-header">
        <span>{t("pattern.linkedMirror")}</span>
        <button className="btn ghost" onClick={onClose} title={t("common.hidePanel")}>
          ✕
        </button>
      </div>
      <div className="diagpanel-actions">
        <button className="btn" onClick={() => explodePattern(name)} title={t("pattern.mirrorExplodeTitle")} data-testid="pattern-explode">
          {t("common.explode")}
        </button>
      </div>
      <div className="diagpanel-list">
        <div className="diagpanel-empty">
          {t("pattern.mirrorNote", { name, line: followsLine ? t("pattern.mirrorLine") : "" })}
        </div>
      </div>
    </aside>
  );
}
