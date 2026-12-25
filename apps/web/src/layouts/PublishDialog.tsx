import { useState } from "react";
import { layoutList, type PlotStyle } from "@sketchor/core";
import { doc } from "../state/store";
import { publishLayouts } from "./publish";
import { t } from "../i18n";

/**
 * L-06: which sheets go into the PDF, and optionally one plot style for all of them. Pages come out in tab order,
 * whatever order the boxes were ticked in.
 */
export function PublishDialog({ current, onClose }: { current: string | null; onClose: () => void }) {
  const names = layoutList(doc).map((l) => l.name);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(names));
  const [style, setStyle] = useState<PlotStyle | "">("");
  const toggle = (name: string) => {
    const next = new Set(picked);
    if (!next.delete(name)) next.add(name);
    setPicked(next);
  };
  const chosen = names.filter((n) => picked.has(n));
  const publish = () => {
    if (publishLayouts(chosen, style ? { plotStyle: style } : {})) onClose();
  };

  return (
    <div className="fill-panel" data-testid="publish-dialog" style={{ minWidth: 300, top: "15%", position: "fixed" }}>
      <strong>{t("publish.heading")}</strong>
      <div className="fill-row">
        <button className="btn ghost sm" data-testid="publish-all" onClick={() => setPicked(new Set(names))}>{t("publish.all")}</button>
        <button className="btn ghost sm" data-testid="publish-none" onClick={() => setPicked(new Set())}>{t("publish.none")}</button>
        {current && (
          <button className="btn ghost sm" data-testid="publish-current" onClick={() => setPicked(new Set([current]))}>{t("publish.current")}</button>
        )}
      </div>
      {names.map((n) => (
        <div className="fill-row" key={n}>
          <label>
            <input type="checkbox" checked={picked.has(n)} data-testid={`publish-sheet-${n}`} onChange={() => toggle(n)} /> {n}
          </label>
        </div>
      ))}
      <div className="fill-row">
        <label>
          {t("pagesetup.plotStyle")}{" "}
          <select value={style} data-testid="publish-style" onChange={(e) => setStyle(e.target.value as PlotStyle | "")}>
            <option value="">{t("publish.asPage")}</option>
            <option value="as displayed">{t("publish.asDisplayed")}</option>
            <option value="monochrome">{t("publish.monochrome")}</option>
            <option value="grayscale">{t("publish.grayscale")}</option>
          </select>
        </label>
      </div>
      <div className="fill-row">
        <button className="btn" data-testid="publish-ok" disabled={chosen.length === 0} onClick={publish}>
          {t("publish.go", { count: chosen.length })}
        </button>
        <button className="btn ghost" onClick={onClose}>{t("common.cancel")}</button>
      </div>
    </div>
  );
}
