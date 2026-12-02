import { useState } from "react";
import { layoutList, type PlotStyle } from "@sketchor/core";
import { doc } from "../state/store";
import { publishLayouts } from "./publish";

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
      <strong>Publish sheets to one PDF</strong>
      <div className="fill-row">
        <button className="btn ghost sm" data-testid="publish-all" onClick={() => setPicked(new Set(names))}>All</button>
        <button className="btn ghost sm" data-testid="publish-none" onClick={() => setPicked(new Set())}>None</button>
        {current && (
          <button className="btn ghost sm" data-testid="publish-current" onClick={() => setPicked(new Set([current]))}>Current only</button>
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
          Plot style{" "}
          <select value={style} data-testid="publish-style" onChange={(e) => setStyle(e.target.value as PlotStyle | "")}>
            <option value="">As each page setup says</option>
            <option value="as displayed">As displayed</option>
            <option value="monochrome">Monochrome</option>
            <option value="grayscale">Grayscale</option>
          </select>
        </label>
      </div>
      <div className="fill-row">
        <button className="btn" data-testid="publish-ok" disabled={chosen.length === 0} onClick={publish}>
          Publish {chosen.length} sheet{chosen.length === 1 ? "" : "s"}
        </button>
        <button className="btn ghost" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}
