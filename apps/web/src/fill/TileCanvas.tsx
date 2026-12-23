import { useRef, useState } from "react";
import { formatTileLines, nearestTileSegment, parseTileLines, snapTilePoint, type TileSegment } from "@sketchor/core";

/**
 * H-06: draw a hatch tile with the mouse. Press, drag and release draws a line (ends snap to the 12-way grid and to
 * other lines' ends, so joints meet exactly); right-click removes the line under the cursor. The text form
 * (`x1,y1, x2,y2` per line) stays the source of truth - this only reads and rewrites it - and the eight
 * neighbouring tiles are drawn faintly so the repeat is visible while drawing.
 */
export function TileCanvas({ width, height, lines, onChange, size = 132 }: { width: number; height: number; lines: string; onChange: (lines: string) => void; size?: number }) {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ a: { x: number; y: number }; b: { x: number; y: number } } | null>(null);
  if (!(width > 0) || !(height > 0)) return <span className="straighten-hint">Tile size must be positive</span>;
  const segs = parseTileLines(lines);
  const k = size / Math.max(width, height);
  const w = width * k;
  const h = height * k;
  const pad = 0.5 * Math.min(w, h);
  // Tile coordinates have y up; the picture has y down.
  const toTile = (ev: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * (w + 2 * pad) - pad;
    const sy = ((ev.clientY - r.top) / r.height) * (h + 2 * pad) - pad;
    return { x: sx / k, y: (h - sy) / k };
  };
  const at = (p: { x: number; y: number }) => ({ x: p.x * k, y: h - p.y * k });
  const segLine = (s: TileSegment, key: string, dx: number, dy: number, faint: boolean) => {
    const a = at(s.a);
    const b = at(s.b);
    return <line key={key} x1={a.x + dx} y1={a.y + dy} x2={b.x + dx} y2={b.y + dy} stroke="currentColor" strokeWidth={faint ? 0.6 : 1.4} opacity={faint ? 0.3 : 1} />;
  };
  const grid: JSX.Element[] = [];
  for (let i = 0; i <= 12; i++)
    for (let j = 0; j <= 12; j++) grid.push(<circle key={`g${i}-${j}`} cx={(i * w) / 12} cy={(j * h) / 12} r={0.6} fill="currentColor" opacity={0.35} />);
  return (
    <svg
      ref={svg}
      data-testid="lib-tile-canvas"
      width={w + 2 * pad}
      height={h + 2 * pad}
      viewBox={`${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}`}
      style={{ cursor: "crosshair", touchAction: "none", background: "var(--panel-2, transparent)" }}
      onPointerDown={(ev) => {
        if (ev.button !== 0) return;
        (ev.target as Element).setPointerCapture?.(ev.pointerId);
        const p = snapTilePoint(toTile(ev), width, height, segs);
        setDrag({ a: p, b: p });
      }}
      onPointerMove={(ev) => drag && setDrag({ a: drag.a, b: snapTilePoint(toTile(ev), width, height, segs) })}
      onPointerUp={() => {
        if (drag && Math.hypot(drag.b.x - drag.a.x, drag.b.y - drag.a.y) > 1e-9) onChange(formatTileLines([...segs, drag]));
        setDrag(null);
      }}
      onContextMenu={(ev) => {
        ev.preventDefault();
        const i = nearestTileSegment(toTile(ev), segs, Math.max(width, height) / 20);
        if (i >= 0) onChange(formatTileLines(segs.filter((_, j) => j !== i)));
      }}
    >
      <title>Drag to draw a line; right-click a line to remove it</title>
      {[-1, 0, 1].flatMap((i) => [-1, 0, 1].flatMap((j) => (i === 0 && j === 0 ? [] : segs.map((s, n) => segLine(s, `r${i}${j}-${n}`, i * w, -j * h, true)))))}
      <rect x={0} y={0} width={w} height={h} fill="none" stroke="currentColor" strokeWidth={0.5} strokeDasharray="2 2" opacity={0.6} />
      {grid}
      {segs.map((s, n) => segLine(s, `s${n}`, 0, 0, false))}
      {drag && segLine(drag, "drag", 0, 0, false)}
    </svg>
  );
}
