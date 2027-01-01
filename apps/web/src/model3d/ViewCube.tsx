/**
 * The orientation cube in the viewer's top-right corner, laid out as
 * Onshape's: it turns with the camera, a face, edge or corner looks from
 * there, the arrows step the view, the curved ones tilt it (only with free
 * rotation), and a menu lists the named views and the two view switches.
 */
import { type CSSProperties, forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { t, tOr } from "../i18n";
import { coreText } from "../i18n/coreText";
import type { ViewPreset } from "./modelScene";
import { bindingLabel, useKeybindings } from "../keybindings";
import { CUBE_PIECES, type CubePiece, faceMatrix, HALF, pieceSize, stepDegrees, toCss, type Vec } from "./viewCubeMath";
import { useViewPrefs3d } from "./viewPrefs3d";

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

const ROLLS = [
  { id: "left", clockwise: -1, path: "M20 15a10 10 0 0 0-14-7M10.5 4 5.5 8l5.5 3.5" },
  { id: "right", clockwise: 1, path: "M4 15a10 10 0 0 1 14-7M13.5 4l5 4-5.5 3.5" },
] as const;

/** How much darker a plate is for facing away from a light above the front left: 0 to 16 %. */
const shade = ({ n }: CubePiece) => Math.round(8 * (1 - (-0.3 * n[0] - 0.45 * n[1] + 0.84 * n[2])));

/** Size, outline and shade of each plate; only its place changes as the view turns. */
const PLATES = CUBE_PIECES.map((piece) => {
  const [w, h] = pieceSize(piece);
  return {
    piece,
    id: piece.face?.id ?? piece.dir.join(),
    style: {
      left: -w,
      top: -h,
      width: 2 * w,
      height: 2 * h,
      clipPath: `polygon(${piece.outline.map(([x, y]) => `${(w + x).toFixed(2)}px ${(h - y).toFixed(2)}px`).join(",")})`,
      "--shade": `${shade(piece)}%`,
    } as CSSProperties,
  };
});

/** The longest names ("Izquierda") have to fit the same face as "Top". */
const labelSize = (label: string) => Math.min(11, 68 / label.length);

export interface ViewCubeHandle {
  /** Turns the cube to the camera's world→view matrix (column-major). */
  sync(view: ArrayLike<number>): void;
}

interface Props {
  /** Look from here, upright. */
  onDirection(direction: Vec): void;
  /** Step the viewer round the model; `right` and `up` are -1, 0 or 1. */
  onStep(right: number, up: number, degrees: number): void;
  /** Tilt the picture: 1 clockwise, -1 the other way. */
  onRoll(clockwise: number, degrees: number): void;
  onNamed(preset: ViewPreset): void;
  onFit(): void;
}

export const ViewCube = forwardRef<ViewCubeHandle, Props>(function ViewCube({ onDirection, onStep, onRoll, onNamed, onFit }, ref) {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<ArrayLike<number>>([1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]);
  const { perspective, keepUp, toggle } = useViewPrefs3d();
  const bindings = useKeybindings((s) => s.bindings);
  const [menu, setMenu] = useState(false);

  // Written straight to the DOM: it runs on every frame of an orbit.
  const draw = () => {
    const root = rootRef.current;
    if (!root) return;
    const m = viewRef.current;
    root.querySelectorAll<HTMLElement>(".viewcube-piece").forEach((el, i) => {
      el.style.transform = faceMatrix(m, PLATES[i].piece, PLATES[i].piece.distance);
    });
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
          onClick={(e) => onStep(a.right, a.up, stepDegrees(e))}
        >
          {a.glyph}
        </button>
      ))}
      {!keepUp &&
        ROLLS.map((r) => (
          <button
            key={r.id}
            className={`viewcube-arrow roll-${r.id}`}
            title={r.clockwise > 0 ? t("viewcube.rollRight") : t("viewcube.rollLeft")}
            data-testid={`view-cube-roll-${r.id}`}
            onClick={(e) => onRoll(r.clockwise, stepDegrees(e))}
          >
            <svg viewBox="0 0 24 18" width="22" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d={r.path} />
            </svg>
          </button>
        ))}
      <div className="viewcube-stage">
        <svg className="viewcube-axes" viewBox="-60 -60 120 120" aria-hidden="true">
          {AXES.map((a) => (
            <g key={a.name} className={`axis-${a.name.toLowerCase()}`}>
              <line data-axis={a.name} />
              <text data-axis-label={a.name}>{a.name}</text>
            </g>
          ))}
        </svg>
        <div className="viewcube-box">
          {PLATES.map(({ piece, id, style }) => {
            const label = piece.face ? coreText(piece.face.label) : null;
            return (
              <button
                key={id}
                className={`viewcube-piece ${piece.kind}`}
                style={style}
                tabIndex={label ? 0 : -1}
                aria-label={label ? t("viewcube.faceView", { view: label }) : undefined}
                aria-hidden={label ? undefined : true}
                data-testid={`view-cube-face-${id}`}
                onClick={() => onDirection(piece.dir)}
              >
                {piece.kind !== "edge" && (
                  <span className="viewcube-panel" style={label ? { fontSize: labelSize(label) } : { clipPath: style.clipPath }}>
                    {label}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <button className="viewcube-menu-button" title={t("viewcube.named")} data-testid="view-cube-menu" onClick={() => setMenu((v) => !v)}>
        <svg viewBox="0 0 26 16" width="26" height="16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
          <path d="M8 1.5 14 4.5v7L8 14.5l-6-3v-7zM2 4.5l6 3 6-3M8 7.5v7" />
          <path d="M18 7h6l-3 3.5z" fill="currentColor" stroke="none" />
        </svg>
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
          <div className="viewcube-menu-sep" />
          <button
            className="btn ghost sm"
            role="menuitemcheckbox"
            aria-checked={perspective}
            title={t("viewcube.perspectiveTitle")}
            data-testid="view-cube-perspective"
            onClick={() => toggle("perspective")}
          >
            <span>{perspective ? "✓" : "\u2003"} {t("viewcube.perspective")}</span>
            <span className="viewcube-key">{bindingLabel(bindings["model.togglePerspective"])}</span>
          </button>
          <button
            className="btn ghost sm"
            role="menuitemcheckbox"
            aria-checked={keepUp}
            title={t("viewcube.keepUpTitle")}
            data-testid="view-cube-keep-up"
            onClick={() => toggle("keepUp")}
          >
            <span>{keepUp ? "✓" : "\u2003"} {t("viewcube.keepUp")}</span>
            <span className="viewcube-key">{bindingLabel(bindings["model.toggleKeepUp"])}</span>
          </button>
        </div>
      )}
    </div>
  );
});
