/**
 * The orientation cube in the viewer's top-right corner, laid out as
 * Onshape's: it turns with the camera, a face, edge or corner looks from
 * there, the arrows step the view, and a menu lists the named views.
 */
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { t, tOr } from "../i18n";
import { coreText } from "../i18n/coreText";
import type { ViewPreset } from "./modelScene";
import { CUBE_FACES, faceMatrix, spotDirection, stepDegrees, stepDirection, toCss, type Vec } from "./viewCubeMath";

const HALF = 32;
const NAMED: readonly { preset: ViewPreset; label: string; key?: string }[] = [
  { preset: "iso", label: "Isometric", key: "1" },
  { preset: "top", label: "Top", key: "2" },
  { preset: "front", label: "Front", key: "3" },
  { preset: "right", label: "Right", key: "4" },
  { preset: "bottom", label: "Bottom" },
  { preset: "back", label: "Back" },
  { preset: "left", label: "Left" },
];
const AXES: readonly { name: string; to: Vec }[] = [
  { name: "X", to: [1, -1, -1] },
  { name: "Y", to: [-1, 1, -1] },
  { name: "Z", to: [-1, -1, 1] },
];
const ARROWS = [
  { id: "up", right: 0, up: 1, glyph: "▲" },
  { id: "down", right: 0, up: -1, glyph: "▼" },
  { id: "left", right: -1, up: 0, glyph: "◀" },
  { id: "right", right: 1, up: 0, glyph: "▶" },
] as const;

export interface ViewCubeHandle {
  /** Turns the cube to the camera's world→view matrix (column-major). */
  sync(view: ArrayLike<number>): void;
}

interface Props {
  /** The direction the camera looks from now. */
  direction(): Vec | null;
  onDirection(direction: Vec): void;
  onNamed(preset: ViewPreset): void;
  onFit(): void;
}

export const ViewCube = forwardRef<ViewCubeHandle, Props>(function ViewCube({ direction, onDirection, onNamed, onFit }, ref) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ArrayLike<number>>([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  const [hover, setHover] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);

  // Written straight to the DOM: it runs on every frame of an orbit.
  const draw = () => {
    const root = rootRef.current;
    if (!root) return;
    const m = viewRef.current;
    for (const face of CUBE_FACES) {
      const el = root.querySelector<HTMLElement>(`[data-face="${face.id}"]`);
      if (el) el.style.transform = faceMatrix(m, face, HALF);
    }
    const origin = toCss(m, [-1, -1, -1]);
    for (const axis of AXES) {
      const end = toCss(m, axis.to.map((v) => (v === 1 ? 1.55 : -1)) as Vec);
      const line = root.querySelector(`[data-axis="${axis.name}"]`);
      line?.setAttribute("x1", String(origin[0] * HALF));
      line?.setAttribute("y1", String(origin[1] * HALF));
      line?.setAttribute("x2", String(end[0] * HALF));
      line?.setAttribute("y2", String(end[1] * HALF));
      const text = root.querySelector(`[data-axis-label="${axis.name}"]`);
      text?.setAttribute("x", String(end[0] * HALF * 1.08));
      text?.setAttribute("y", String(end[1] * HALF * 1.08));
    }
  };
  useImperativeHandle(ref, () => ({
    sync(view) {
      viewRef.current = view;
      draw();
    },
  }));
  useLayoutEffect(draw);

  return (
    <div className="viewcube" ref={rootRef} data-testid="view-cube">
      {ARROWS.map((a) => (
        <button
          key={a.id}
          className={`viewcube-arrow ${a.id}`}
          title={tOr(`viewcube.turn.${a.id}`, `Turn ${a.id} 15° (Shift 90°, Ctrl 5°)`)}
          data-testid={`view-cube-${a.id}`}
          onClick={(e) => {
            const from = direction();
            if (from) onDirection(stepDirection(from, a.right, a.up, stepDegrees(e)));
          }}
        >
          {a.glyph}
        </button>
      ))}
      <div className="viewcube-stage" onPointerLeave={() => setHover(null)}>
        <svg className="viewcube-axes" viewBox="-60 -60 120 120" aria-hidden="true">
          {AXES.map((a) => (
            <g key={a.name} className={`axis-${a.name.toLowerCase()}`}>
              <line data-axis={a.name} />
              <text data-axis-label={a.name}>{a.name}</text>
            </g>
          ))}
        </svg>
        <div className="viewcube-box">
          {CUBE_FACES.map((face) => (
            <div key={face.id} className="viewcube-face" data-face={face.id}>
              {[1, 0, -1].flatMap((j) =>
                [-1, 0, 1].map((i) => {
                  const dir = spotDirection(face, i, j);
                  const key = dir.join();
                  const middle = i === 0 && j === 0;
                  return (
                    <button
                      key={key}
                      className={`viewcube-spot ${hover === key ? "hover" : ""}`}
                      tabIndex={middle ? 0 : -1}
                      aria-label={middle ? t("viewcube.faceView", { view: coreText(face.label) }) : undefined}
                      data-testid={`view-cube-face-${face.id}${middle ? "" : `:${i},${j}`}`}
                      onPointerEnter={() => setHover(key)}
                      onClick={() => onDirection(dir)}
                    >
                      {middle ? coreText(face.label) : null}
                    </button>
                  );
                }),
              )}
            </div>
          ))}
        </div>
      </div>
      <button className="viewcube-menu-button" title={t("viewcube.named")} data-testid="view-cube-menu" onClick={() => setMenu((v) => !v)}>
        ▾
      </button>
      {menu && (
        <div className="viewcube-menu">
          {NAMED.map((v) => (
            <button
              key={v.preset}
              className="btn ghost sm"
              data-testid={`view-cube-named-${v.preset}`}
              onClick={() => {
                setMenu(false);
                onNamed(v.preset);
              }}
            >
              <span>{coreText(v.label)}</span>
              <span className="viewcube-key">{v.key}</span>
            </button>
          ))}
          <button
            className="btn ghost sm"
            data-testid="view-cube-fit"
            onClick={() => {
              setMenu(false);
              onFit();
            }}
          >
            <span>{t("viewcube.zoomToFit")}</span>
            <span className="viewcube-key">F</span>
          </button>
        </div>
      )}
    </div>
  );
});
