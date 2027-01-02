import { lazy, Suspense, useEffect, useMemo } from "react";
import { openSketchOf, sketchList } from "@sketchor/core";
import { t } from "../i18n";
import { doc, getActiveSession, hiddenLayerSet, useApp } from "../state/store";
import { useTheme } from "../theme/themeStore";
import { usePart } from "./partStore";
import { finishSketch, useSketchUi } from "./sketchUi";
import { boxOf, frameOfSketch, sketchSegments, useStage, type Box } from "./stage";

// three.js comes with the viewer, so a plain drawing never loads it.
const PartViewport = lazy(() => import("../model3d/ModelViewport").then((m) => ({ default: m.PartViewport })));

/** MD-04d: the part, filling the stage. With a sketch open it lies faded under the drawing canvas and follows its view. */
export function PartStage({ name, open }: { name: string; open: boolean }) {
  const tab = useApp((s) => s.activeSessionId);
  const revision = useApp((s) => s.revision);
  const layers = useApp((s) => s.layers);
  const part = usePart((s) => s.parts[tab]);
  const version = useSketchUi((s) => s.version);
  const tokens = useTheme((s) => s.tokens);
  const regions = useStage((s) => s.regions);
  const preview = useStage((s) => s.preview);
  const onRegion = useStage((s) => s.onRegion);

  const sketches = useMemo(() => {
    const hidden = hiddenLayerSet();
    const current = openSketchOf(doc);
    const all = doc.all();
    return sketchList(doc).flatMap((s) => {
      const frame = frameOfSketch(doc, s, part?.frames);
      return frame ? [{ id: s.id, frame, shown: !s.hidden && !(open && s.id === current), numbers: s.hidden ? [] : sketchSegments(all, s.id, frame, hidden) }] : [];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, layers, version, tab, open, part?.frames]);

  const lines = useMemo(() => sketches.filter((s) => s.shown).map((s) => ({ numbers: s.numbers, color: tokens.canvas.entity })), [sketches, tokens]);
  const around = useMemo<Box>(() => {
    let box: Box | null = part?.model ? { min: [...part.model.bounds.min], max: [...part.model.bounds.max] } : null;
    for (const s of sketches) box = boxOf(s.numbers, box);
    return box ?? { min: [-50, -50, -50], max: [50, 50, 50] };
  }, [sketches, part?.model]);
  const follow = open ? (sketches.find((s) => s.id === openSketchOf(doc))?.frame ?? null) : null;
  // Every sketch opened is arrived at, also one on the plane the camera already looks at.
  const key = follow && `${version} ${follow.join()}`;
  // A sketch whose face is not built yet, or is gone, has no place in space: the drawing is shown by itself.
  useEffect(() => {
    if (open && !key) useSketchUi.setState({ ready: true });
  }, [open, key]);

  return (
    <div className={`part-stage${open ? " under" : ""}`} data-testid="part-stage">
      <Suspense fallback={<div className="model-stage" />}>
        <PartViewport
          key={tab}
          model={part?.model ?? null}
          name={name}
          stage={{ lines, regions, preview, accent: tokens.ui.accent, around, follow, followKey: key ?? "", onRegion }}
        />
      </Suspense>
    </div>
  );
}

/** Which sketch is open, over its top edge, with the way back to the part. */
export function SketchBar() {
  useApp((s) => s.revision);
  useSketchUi((s) => s.version);
  const sketch = sketchList(doc).find((s) => s.id === openSketchOf(doc));
  return (
    <div className="sketch-bar" data-testid="sketch-bar">
      <span>{sketch?.name ?? getActiveSession().name}</span>
      <button type="button" className="btn primary sm" data-testid="finish-sketch" title={t("sketches.finishTitle")} onClick={finishSketch}>
        {t("sketches.finish")}
      </button>
    </div>
  );
}
