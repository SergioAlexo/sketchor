import { useEffect, useState } from "react";
import { centroidOfEntities, pathOf, pathPatternCopyCount, patternCopyCount, patternOf, type Entity, type EntityId, type PathArraySpec, type PathPattern, type PatternSpec } from "@sketchor/core";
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
  const [columns, setColumns] = useState(3);
  const [rows, setRows] = useState(1);
  const [columnSpacing, setColumnSpacing] = useState(50);
  const [rowSpacing, setRowSpacing] = useState(50);
  const [count, setCount] = useState(6);
  const [totalAngle, setTotalAngle] = useState(360);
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
  const currentKey = current ? JSON.stringify([current.name, current.spec]) : "";
  useEffect(() => {
    if (!current) return;
    const s = current.spec;
    if (s.kind === "path" || s.kind === "mirror") return;
    setKind(s.kind);
    if (s.kind === "rectangular") {
      setColumns(s.columns);
      setRows(s.rows);
      setColumnSpacing(s.columnSpacing);
      setRowSpacing(s.rowSpacing);
      setExtent(!!s.extent);
      setCentred(!!s.centred);
      setFollowLine(!!s.direction);
    } else {
      setCount(s.count);
      setTotalAngle(Math.round(((s.totalAngle * 180) / Math.PI) * 1e6) / 1e6);
      setRotateItems(s.rotateItems);
      setCenterOverride({ x: String(s.center.x), y: String(s.center.y) });
    }
    // Only when another pattern (or new values of this one) comes into view, not on every render.
  }, [currentKey]);

  // The grid's direction: a recorded array keeps its own line, a new one takes the line selected last.
  const recordedLine = current?.spec.kind === "rectangular" ? current.spec.direction : undefined;
  const line = recordedLine ?? (selectionEntities.length > 1 ? [...selectionEntities].reverse().find((e) => e.type === "line")?.id : undefined);
  const direction = followLine ? line : undefined;

  const spec: PatternSpec =
    kind !== "circular"
      ? { kind: "rectangular", columns, rows, columnSpacing, rowSpacing, ...(extent ? { extent } : {}), ...(centred ? { centred } : {}), ...(direction ? { direction } : {}) }
      : { kind, count, center, totalAngle: (totalAngle * Math.PI) / 180, rotateItems };

  const sourceCount = selection.filter((id) => id !== (spec.kind === "rectangular" ? spec.direction : undefined)).length;
  const willAdd = sourceCount ? patternCopyCount(spec, sourceCount) : 0;

  if (current && current.spec.kind === "mirror") {
    return <LinkedMirror name={current.name} followsLine={!!current.spec.line} onClose={onClose} />;
  }

  if (current && current.spec.kind === "path") {
    return <PathArrayFields key={currentKey} name={current.name} spec={current.spec} onClose={onClose} />;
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
              <input
                type="number"
                min="1"
                value={columns}
                onChange={(e) => setColumns(Math.max(1, Number(e.target.value) || 1))}
                data-testid="pattern-columns"
              />
            </label>
            <label>
              {extent ? t("pattern.totalWidth") : t("pattern.columnSpacing")}
              <input
                type="number"
                value={columnSpacing}
                onChange={(e) => setColumnSpacing(Number(e.target.value) || 0)}
                data-testid="pattern-col-spacing"
              />
            </label>
            <label>
              {t("pattern.rows")}
              <input
                type="number"
                min="1"
                value={rows}
                onChange={(e) => setRows(Math.max(1, Number(e.target.value) || 1))}
                data-testid="pattern-rows"
              />
            </label>
            <label>
              {extent ? t("pattern.totalHeight") : t("pattern.rowSpacing")}
              <input
                type="number"
                value={rowSpacing}
                onChange={(e) => setRowSpacing(Number(e.target.value) || 0)}
                data-testid="pattern-row-spacing"
              />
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
              <input
                type="number"
                min="1"
                value={count}
                onChange={(e) => setCount(Math.max(1, Number(e.target.value) || 1))}
                data-testid="pattern-count"
              />
            </label>
            <label>
              {t("pattern.sweep")}
              <input
                type="number"
                value={totalAngle}
                onChange={(e) => setTotalAngle(Number(e.target.value) || 0)}
                data-testid="pattern-angle"
              />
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
            <button className="btn primary" onClick={() => updatePattern(current.name, spec)} data-testid="pattern-update">
              {t("pattern.update", { name: current.name })}
            </button>
            <button className="btn" onClick={() => explodePattern(current.name)} title={t("pattern.explodeTitle")} data-testid="pattern-explode">
              {t("common.explode")}
            </button>
          </>
        )}
        <button
          className="btn primary"
          onClick={() => applyPattern(spec)}
          disabled={willAdd === 0}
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

interface PathDraft extends Omit<PathPattern, "path"> {
  path: EntityId | null;
  linked: boolean;
}

const NEW_PATH: PathDraft = { path: null, mode: "count", count: 5, spacing: 10, align: true, replaceSource: false, linked: true };

/** T-35: the form for a new array along a path. The path is clicked on the canvas (it need not be selected). */
function NewPathArray({ draft, setDraft, selection, revision }: { draft: PathDraft; setDraft: (next: (d: PathDraft) => PathDraft) => void; selection: EntityId[]; revision: number }) {
  const { path, linked, ...rest } = draft;
  const target = path ? doc.get(path) : undefined;
  const usable = !!target && pathOf(target) !== null;
  const set = (patch: Partial<PathDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const sources = selection.filter((id) => id !== path).map((id) => doc.get(id)).filter((e): e is Entity => !!e);
  const willAdd = usable && path ? pathPatternCopyCount(doc, { ...rest, path, replaceSource: !linked && !!rest.replaceSource }, sources) : 0;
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
            <input type="checkbox" checked={!!draft.replaceSource} onChange={(e) => set({ replaceSource: e.target.checked })} data-testid="pattern-path-replace" />
            {t("pattern.deleteOriginals")}
          </label>
        )}
      </div>
      <div className="diagpanel-actions">
        <button className="btn primary" disabled={willAdd === 0} onClick={() => path && applyPathArray({ ...rest, path }, linked)} data-testid="pattern-apply">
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

type PathLayout = Pick<PathPattern, "mode" | "count" | "spacing" | "align">;

/** Count or spacing, and whether the copies turn: shared by a new and a recorded path array. */
function PathLayoutFields({ draft, set }: { draft: PathLayout; set: (patch: Partial<PathLayout>) => void }) {
  const byCount = draft.mode === "count";
  return (
    <>
      <label className="checkbox">
        <input type="checkbox" checked={!byCount} onChange={(e) => set({ mode: e.target.checked ? "spacing" : "count", spacing: draft.spacing > 0 ? draft.spacing : 10 })} data-testid="pattern-path-by-spacing" />
        {t("pattern.bySpacing")}
      </label>
      <label>
        {byCount ? t("pattern.count") : t("pattern.spacing")}
        <input
          type="number"
          value={byCount ? draft.count : draft.spacing}
          onChange={(e) => {
            const v = Number(e.target.value) || 0;
            set(byCount ? { count: Math.max(1, Math.floor(v)) } : { spacing: v });
          }}
          data-testid="pattern-path-value"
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
function PathArrayFields({ name, spec, onClose }: { name: string; spec: PathArraySpec; onClose: () => void }) {
  const [draft, setDraft] = useState(spec);
  const byCount = draft.mode === "count";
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
        <button className="btn primary" disabled={!byCount && !(draft.spacing > 0)} onClick={() => updatePattern(name, draft)} data-testid="pattern-update">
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
