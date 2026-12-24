import { applyStraighten, useApp, type StraightenAxis, type StraightenPivot } from "../state/store";
import { t } from "../i18n";

const axes = (): { id: StraightenAxis; label: string }[] => [
  { id: "horizontal", label: t("straighten.horizontal") },
  { id: "vertical", label: t("straighten.vertical") },
];

const pivots = (): { id: StraightenPivot; label: string }[] => [
  { id: "center", label: t("straighten.selectionCenter") },
  { id: "edge-mid", label: t("straighten.edgeMidpoint") },
  { id: "edge-start", label: t("straighten.edgeStart") },
];

/**
 * Floating toolbar for the straighten tool: pick the target axis and
 * pivot, then commit the rigid rotation. Only shown while the straighten
 * tool is active (see App.tsx).
 */
export function StraightenPanel() {
  const referenceEdgeId = useApp((s) => s.referenceEdgeId);
  const axis = useApp((s) => s.straightenAxis);
  const pivot = useApp((s) => s.straightenPivot);
  const setAxis = useApp((s) => s.setStraightenAxis);
  const setPivot = useApp((s) => s.setStraightenPivot);
  const selection = useApp((s) => s.selection);

  return (
    <div className="straighten-panel" data-testid="straighten-panel">
      <div className="straighten-row">
        <span className="straighten-label">{t("straighten.axis")}</span>
        {axes().map((a) => (
          <button
            key={a.id}
            className={`btn ghost ${axis === a.id ? "toggled" : ""}`}
            onClick={() => setAxis(a.id)}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div className="straighten-row">
        <span className="straighten-label">{t("straighten.pivot")}</span>
        <select value={pivot} onChange={(e) => setPivot(e.target.value as StraightenPivot)}>
          {pivots().map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      <div className="straighten-row">
        <span className="straighten-hint" data-testid="straighten-status">
          {selection.length === 0
            ? t("straighten.selectFirst")
            : referenceEdgeId
              ? t("straighten.edgePicked")
              : t("straighten.pickEdge")}
        </span>
        <button
          className="btn primary"
          disabled={!referenceEdgeId}
          onClick={() => applyStraighten()}
          data-testid="straighten-apply"
        >
          {t("common.apply")}
        </button>
      </div>
    </div>
  );
}
