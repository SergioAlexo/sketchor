import { lazy, Suspense, useEffect, useRef } from "react";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { usePart } from "./partStore";

// three.js comes with the viewer, so a drawing without features never loads it.
const PartViewport = lazy(() => import("../model3d/ModelViewport").then((m) => ({ default: m.PartViewport })));

/** The 3D view beside the drawing, with the bar that shares the width between the two. */
export function PartPane({ name }: { name: string }) {
  const tab = useApp((s) => s.activeSessionId);
  const part = usePart((s) => s.parts[tab]);
  const share = usePart((s) => s.share);
  const focus = usePart((s) => s.focus);
  const pane = useRef<HTMLDivElement>(null);
  // Gone with the pane, or the drawing would stay deaf to the keyboard.
  useEffect(() => () => usePart.setState({ focus: "drawing" }), []);

  const resize = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = pane.current!.getBoundingClientRect();
    const other = e.currentTarget.previousElementSibling!.getBoundingClientRect();
    // On a narrow screen the views stand one above the other.
    const stacked = other.bottom <= box.top + 1;
    const [from, to, at] = stacked ? [other.top, box.bottom, e.clientY] : [other.left, box.right, e.clientX];
    usePart.setState({ share: Math.min(0.85, Math.max(0.15, (to - at) / (to - from))) });
  };
  return (
    <>
      <div
        className="pane-divider"
        role="separator"
        aria-label={t("features.divider")}
        data-testid="part-divider"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={resize}
        onDoubleClick={() => usePart.setState({ share: 0.5 })}
      />
      <div ref={pane} className={`stage-pane part${focus === "model" ? " focused" : ""}`} style={{ flexGrow: share }} data-testid="part-pane" onPointerDownCapture={() => usePart.setState({ focus: "model" })}>
        {part?.model ? (
          <Suspense fallback={<div className="model-stage" />}>
            <PartViewport key={tab} model={part.model} name={name} />
          </Suspense>
        ) : (
          <div className="model-stage part-empty" data-testid="part-empty">
            {t(part?.building ? "features.building" : "features.noPart")}
          </div>
        )}
      </div>
    </>
  );
}
