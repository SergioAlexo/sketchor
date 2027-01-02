import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as THREE from "three";
import type { DocSession } from "../state/store";
import { normalOf, offPlane, paperSpec, screenToWorld, STANDARD_VIEWS, viewCommand, viewSheetCommand, xOf, type PlaneFrame, type Vec3 } from "@sketchor/core";
import { setActiveLayout } from "../layouts/layoutState";
import { bus, getActiveSession, openNamedTab, useApp } from "../state/store";
import { matchesBinding } from "../keybindings";
import { createWheelDoubleClick } from "../wheelDoubleClick";
import { formatArea, formatLength, formatMass, formatVolume } from "../units";
import {
  buildLights,
  buildModelObjects,
  EDGE_COLOR,
  fitClipPlanes,
  HOVER_COLOR,
  SELECT_COLOR,
  STAGE_BACKGROUND,
  wireColor,
  toBox3,
  type ModelObjects,
  type ViewPreset,
  viewDirection,
  setHiddenParts,
} from "./modelScene";
import { coreCounted, coreText } from "../i18n/coreText";
import { useTheme } from "../theme/themeStore";
import { formatBytes } from "./importError";
import { measureSelection, partOf, refLabel, type MeasureSegment, type SelRef } from "./measure";
import { ViewCube, type ViewCubeHandle } from "./ViewCube";
import { anglesOf, stepAngles, type Vec } from "./viewCubeMath";
import { attachViewControls } from "./viewControls";
import {
  anglesAt, backOf, type Ball, between, eyeOf, fit, isUpright, pixelSize, placeFlat, placePerspective, type Pose, rolled,
  poseBetween, squareTo, targetDepth, turnedOnScreen, uprightAt, upOf,
} from "./viewPose";
import { useViewPrefs3d } from "./viewPrefs3d";
import { faceOutlineBlocker, outlineOfFace, type ViewRequest } from "./faceTo2d";
import { drawModelAsync, loadViewPrefs, saveViewPrefs, VIEW_SHEETS, type ViewPrefs } from "./viewTo2d";
import { decimateParts, exportBytes, exportFileName, exportProblems, modelToMeshParts, repairParts, type MeshExportFormat, type MeshExportUnit } from "./exportMesh";
import { saveBytesAs } from "../io/saveBytes";
import { pickEdge, pickVertex, type Projector } from "./picking";
import { NO_PART } from "./topology";
import { useOpenLoads } from "./stepImport";
import type { Model3D } from "./types";
import { reorientModel, saveUpAxis, savedUpAxis, type UpAxis } from "./upAxis";
import { isUnitless, MESH_UNITS, MESH_UNIT_LABEL, MM_PER_UNIT, saveMeshUnit, savedMeshUnit, scaleModel, unitHint, type MeshUnit } from "./meshUnits";
import { useViewer } from "./viewerStore";
import { canvasView, onCanvasView } from "../modelling/cameraLink";
import { activePartStep } from "../modelling/partStore";
import { useSketchUi } from "../modelling/sketchUi";
import { regionUnder, type Box, type StagePreview, type StageRegion } from "../modelling/stage";
import { StageObjects } from "../modelling/stageObjects";
import { buildModel } from "./buildModel";
import { useViewMode } from "../viewer/viewMode";
import { t } from "../i18n";

/**
 * The 3D viewer that replaces the drawing canvas in a model tab.
 *
 * Mouse: left-drag orbits, right/middle-drag pans, wheel zooms toward the
 * cursor, double-click frames what is under it, double-clicking the wheel fits everything. Clicking picks **topology**,
 * the way Onshape does — the vertex, edge or face under the cursor, in that
 * order of preference — and the bottom bar says what it measures:
 * a length, a radius, an area, or the distance and angle between two picks.
 * Each click adds to the selection (again removes it, empty space clears); the Structure panel picks whole parts. Touch: one finger
 * orbits, two fingers pinch-zoom and pan, tap selects, double-tap frames,
 * long-press hides the part under the finger. Keys: F fits all,
 * H hides the selected part, Shift+H shows everything, E toggles edges,
 * Y hides the part under the mouse, Shift+Y brings the last one back,
 * B turns to isometric and frames the selected parts, P switches perspective,
 * Z the "Keep Z up" lock (these five can be rebound), Esc clears the measurement / selection,
 * 1/2/3/4 jump to iso/top/front/right; the view cube (ViewCube.tsx) does the rest.
 *
 * Measuring is not a separate mode: selecting *is* measuring. One pick
 * reports what that thing is (a length, a radius, an area, a volume); a
 * second reports the distance between them, broken into ΔX/ΔY/ΔZ, and the
 * viewer draws the span it measured — a solid dimension line between the
 * two points it used, with dashed legs for the three components. The
 * overlay is screen-space SVG, re-projected after every render so it
 * sticks to the geometry while the camera moves. Nothing is stored — a
 * measurement is a readout, not data.
 *
 * Rendering is on demand — a frame is drawn only when the camera or the
 * scene changed — so an open model tab costs nothing while idle.
 *
 * Everything the file parsed into is one merged mesh (see Model3D), so
 * per-part operations work on index/colour *ranges* rather than objects:
 * selecting a part rewrites its vertex colours, hiding one collapses its
 * triangles and edge segments to degenerate zero-area ones. That keeps a
 * 3,000-part assembly at two draw calls, and part offsets stable so picking
 * needs no bookkeeping.
 */

interface Props {
  session: DocSession;
}

export function ModelViewport({ session }: Props) {
  const model = session.model ?? null;
  if (session.modelError) return <ModelError name={session.name} message={session.modelError} preview={session.modelPreview} onPickParts={session.modelPickParts} />;
  if (!model) return <ModelLoading name={session.name} />;
  return <OrientedViewer key={keyOf(model)} model={model} onSketches={session.modelSketches ?? null} onPickParts={(model.filesMissing && session.modelPickParts) || null} />;
}

// Shared, never written to: a new one on every render would count as a change.
const NOTHING: SelRef[] = [];
const NO_PARTS: Set<number> = new Set();

/** MD-04d: what the stage shows besides the part, and the sketch it is seen from. */
export interface Stage {
  lines: { numbers: number[]; color: string }[];
  regions: StageRegion[];
  preview: StagePreview[];
  accent: string;
  /** Part and sketches together: what "fit" frames. */
  around: Box;
  /** The plane of the open sketch: the camera looks straight at it and moves with the drawing canvas above. */
  follow: PlaneFrame | null;
  followKey: string;
  onRegion: ((index: number) => void) | null;
}

/** A stage with sketches and no part yet. */
const NO_PART_YET: Model3D = buildModel({ success: true, root: { name: "", meshes: [], children: [] }, meshes: [] }, "", "part:none", "part");

/**
 * MD-04b: the part made from the drawing's sketches. Every rebuild gives a new model, but it is the same part to the user: the view
 * stays where it was, and there is no up axis or unit to choose.
 */
export function PartViewport({ model, name, stage }: { model: Model3D | null; name: string; stage: Stage }) {
  // Exports are called after the drawing, which may have been saved under a new name since.
  const named = useMemo(() => ({ ...(model ?? NO_PART_YET), name }), [model, name]);
  return <Viewer model={named} up="z" onToggleUp={null} unit={null} onUnit={() => undefined} onSketches={null} onPickParts={null} step={model && activePartStep} live keys={!stage.follow} stage={stage} />;
}

/** A new viewer for every model loaded: an assembly opened again with another folder has the same hash. */
const keys = new WeakMap<Model3D, number>();
let nextKey = 1;
function keyOf(model: Model3D): number {
  if (!keys.has(model)) keys.set(model, nextKey++);
  return keys.get(model)!;
}

/**
 * Owns the file's up axis: the header's guess unless the user overrode it
 * for this file. The viewer is handed the model already turned upright
 * (see upAxis.ts), so nothing below it knows there is a choice.
 */
function OrientedViewer({ model, onSketches, onPickParts }: { model: Model3D; onSketches: (() => void) | null; onPickParts: (() => void) | null }) {
  const [up, setUp] = useState<UpAxis>(() => savedUpAxis(model.hash) ?? model.detectedUp ?? "z");
  // F-11: unitless meshes (STL/OBJ/PLY) can be re-read in another unit; the view is scaled, the cache keeps the file as read.
  const [unit, setUnit] = useState<MeshUnit>(() => (isUnitless(model.format) ? savedMeshUnit(model.hash) ?? "mm" : "mm"));
  const shown = useMemo(() => scaleModel(reorientModel(model, up), MM_PER_UNIT[unit]), [model, up, unit]);
  const changeUnit = (u: MeshUnit) => {
    saveMeshUnit(model.hash, u);
    setUnit(u);
  };
  const toggleUp = () => {
    const next: UpAxis = up === "z" ? "y" : "z";
    saveUpAxis(model.hash, next);
    setUp(next);
    // The file browser's picture of this file was drawn the old way up.
    void import("./modelThumbnail").then(({ refreshThumbnail }) => refreshThumbnail(model)).catch(() => undefined);
  };
  return <Viewer model={shown} up={up} onToggleUp={toggleUp} unit={isUnitless(model.format) ? unit : null} onUnit={changeUnit} onSketches={onSketches} onPickParts={onPickParts} step={null} />;
}

/* ------------------------------ loading/error --------------------------- */

/** Above this, the loading card calls out the size — reading dominates wall time on a big assembly. */
const LARGE_FILE_BYTES = 20 * 1024 * 1024;

function ModelLoading({ name }: { name: string }) {
  const loads = useOpenLoads();
  const load = loads.find((l) => l.name === name) ?? loads[0];
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);
  const seconds = load ? Math.floor((Date.now() - load.startedAt) / 1000) : 0;
  const phase =
    load?.phase === "queued"
      ? t("model.waiting")
      : load?.phase === "cached"
        ? t("model.fromCache")
        : load?.phase === "hashing"
          ? t("model.readingFile")
          : load?.total
            ? t("model.readingParts", { n: load.done! + 1, total: load.total })
            : t("model.readingGeometry");
  return (
    <div className="model-stage model-loading" data-testid="model-loading">
      <div className="model-loading-card">
        <div className="model-loading-spinner" />
        <div className="model-loading-title">{name}</div>
        <div className="model-loading-phase">{phase}</div>
        <div className="model-loading-hint">
          {/\.iam$/i.test(name) ? seconds > 0 && `${seconds}s` /* read afresh each time: its parts may have changed */ : t("model.firstTime", { elapsed: seconds > 0 ? `${seconds}s · ` : "" })}
        </div>
        {load && load.bytes > LARGE_FILE_BYTES && (
          <div className="model-loading-hint" data-testid="model-loading-size-hint">
            {t("model.largeFile", { size: formatBytes(load.bytes) })}
          </div>
        )}
      </div>
    </div>
  );
}

function ModelError({ name, message, preview, onPickParts }: { name: string; message: string; preview?: string | null; onPickParts?: (() => void) | null }) {
  return (
    <div className="model-stage model-loading" data-testid="model-error">
      <div className="model-loading-card error">
        <div className="model-loading-title">{t("model.couldNotOpen", { name })}</div>
        <div className="model-loading-phase">{message}</div>
        {onPickParts && (
          <button type="button" className="btn primary" onClick={onPickParts} data-testid="model-pick-parts">
            {t("model.pickPartsTitle")}
          </button>
        )}
        {preview && (
          <>
            <img className="model-error-preview" src={preview} alt="" draggable={false} data-testid="model-error-preview" />
            <div className="model-loading-phase">{t("model.savedPreview")}</div>
          </>
        )}
      </div>
    </div>
  );
}

/* ------------------------------ highlighting ----------------------------- */

const rgbToHex = (rgb: readonly [number, number, number]): number => (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
// Read live, not cached at module load: SELECT_COLOR/HOVER_COLOR (modelScene.ts)
// are reassigned by the theme store, and a function call picks up whatever
// they are when a viewer mounts rather than freezing in the first theme seen.
const highlightSelect = (): number => rgbToHex(SELECT_COLOR);
const highlightHover = (): number => rgbToHex(HOVER_COLOR);

/** Push the edges and vertices of `refs` into the overlay line/point objects. */
function setOverlay(lines: THREE.LineSegments, points: THREE.Points, model: Model3D, refs: readonly SelRef[]) {
  const linePts: number[] = [];
  const pointPts: number[] = [];
  for (const r of refs) {
    if (r.kind === "edge") {
      const start = model.edgeTable.segStart[r.index];
      const count = model.edgeTable.segCount[r.index];
      for (let i = 0; i < count; i++) {
        const o = (start + i) * 6;
        for (let k = 0; k < 6; k++) linePts.push(model.edges[o + k]);
      }
    } else if (r.kind === "vertex") {
      const o = r.index * 3;
      pointPts.push(model.nodes.xyz[o], model.nodes.xyz[o + 1], model.nodes.xyz[o + 2]);
    }
  }
  setPositions(lines.geometry, linePts);
  setPositions(points.geometry, pointPts);
}

function setPositions(g: THREE.BufferGeometry, values: number[]) {
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(values), 3));
  g.computeBoundingSphere();
}

/* --------------------------------- viewer -------------------------------- */

interface Scene {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  /** The camera of the projection in use; both are placed from {@link pose}. */
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly pose: Pose;
  setPose(pose: Pose): void;
  /** Moved and drawn at once, in step with the canvas above. */
  drawAt(pose: Pose): void;
  overlay: StageObjects;
  /** What the whole scene spans, when the sketches change it. */
  setBall(ball: Ball): void;
  /** Turned to `q` and backed off until `bounds` fits. */
  fitTo(bounds: Model3D["bounds"], q: THREE.Quaternion): void;
  /** Swap the projection, keeping the direction, the centre and the size of what is in the middle. */
  setFlat(flat: boolean): void;
  objects: ModelObjects;
  raycaster: THREE.Raycaster;
  partBoxes: THREE.Box3[];
  /** Selection/hover overlays: picked edges and vertices, drawn over the shaded model. */
  selLines: THREE.LineSegments;
  hoverLines: THREE.LineSegments;
  selPoints: THREE.Points;
  hoverPoints: THREE.Points;
  requestRender: () => void;
  /** Called after each frame with the camera settled — the measure overlay re-projects itself here. */
  afterRender: { current: (() => void) | null };
  dispose: () => void;
}

interface ViewerProps {
  model: Model3D;
  up: UpAxis;
  onToggleUp: (() => void) | null;
  unit: MeshUnit | null;
  onUnit: (u: MeshUnit) => void;
  onSketches: (() => void) | null;
  onPickParts: (() => void) | null;
  /** Writes the model as exact STEP, for a part made here. */
  step: (() => Promise<Uint8Array>) | null;
  /** The next model is this one rebuilt: keep the view. */
  live?: boolean;
  /** False while the keyboard belongs to the drawing above it. */
  keys?: boolean;
  stage?: Stage;
}

function Viewer({ model, up, onToggleUp, unit, onUnit, onSketches, onPickParts, step, live = false, keys = true, stage }: ViewerProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const themeResolved = useTheme((s) => s.tokens);
  // Numbers picked in the previous model (before a rebuild, or in another tab) mean something else in this one.
  const selection = useViewer((v) => (v.modelHash === model.hash ? v.selection : NOTHING));
  const hover = useViewer((v) => (v.modelHash === model.hash ? v.hover : null));
  const hidden = useViewer((v) => (v.modelHash === model.hash ? v.hidden : NO_PARTS));
  const frameRequest = useViewer((v) => v.frameRequest);
  const fitRequest = useViewer((v) => v.fitRequest);
  const pickInto = useViewer((v) => v.pick);
  const setHover = useViewer((v) => v.setHover);
  const hidePart = useViewer((v) => v.hide);
  const showAllParts = useViewer((v) => v.showAll);
  const unhideLast = useViewer((v) => v.unhideLast);
  const isolate = useViewer((v) => v.isolate);
  const useModel = useViewer((v) => v.useModel);
  const density = useViewer((v) => v.density);
  const setDensity = useViewer((v) => v.setDensity);
  const [showEdges, setShowEdges] = useState(true);
  // F-11: the reader's notes for this file, until dismissed (per model, so the next file shows its own).
  const [notesDismissedFor, setNotesFor] = useState<string | null>(null);
  const hint = unit === "mm" ? unitHint(model) : null;
  const notes = notesDismissedFor === model.hash ? [] : [...(model.importNotes ?? []).map(coreText), ...(hint ? [hint] : [])];
  /** The span the current selection measures; the overlay re-projects it every frame. */
  const segmentRef = useRef<MeasureSegment | null>(null);
  /** The overlay's re-projection, so a new measurement can draw itself without waiting for a frame. */
  const syncOverlayRef = useRef<(() => void) | null>(null);
  const overlayRef = useRef<SVGSVGElement>(null);
  const [measureSlot, setMeasureSlot] = useState<HTMLElement | null>(null);
  // View mode has its own bottom bar, so its own slot.
  const viewing = useViewMode((s) => s.enabled);
  useEffect(() => setMeasureSlot(document.getElementById("model-measure-slot")), [viewing]);
  const labelRef = useRef<HTMLDivElement>(null);
  const cubeRef = useRef<ViewCubeHandle>(null);
  /** The running view-cube turn, so a new one or a drag can stop it, and where it is going. */
  const turnRef = useRef(0);
  const turnGoal = useRef<THREE.Quaternion | null>(null);
  const stopTurn = () => {
    cancelAnimationFrame(turnRef.current);
    turnGoal.current = null;
  };
  const perspective = useViewPrefs3d((s) => s.perspective);
  const keepUp = useViewPrefs3d((s) => s.keepUp);
  const togglePref = useViewPrefs3d((s) => s.toggle);
  const displayUnit = useApp((s) => s.displayUnit);
  /** Where the mouse rests over the canvas, in client pixels; null when it is elsewhere, and on touch screens. */
  const cursorRef = useRef<{ x: number; y: number } | null>(null);
  /** Surface point under a client position — refreshed every render so the scene's listeners see current hidden parts. */
  const surfaceRef = useRef<(x: number, y: number) => THREE.Vector3 | null>(() => null);

  const lastPose = useRef<Pose | null>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const keysRef = useRef(keys);
  keysRef.current = keys;

  // ---- scene lifetime: one per model --------------------------------------
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(STAGE_BACKGROUND, 1);

    const scene = new THREE.Scene();
    const cameras = { perspective: new THREE.PerspectiveCamera(), flat: new THREE.OrthographicCamera() };
    scene.add(...buildLights(cameras.perspective), cameras.flat);
    const objects = buildModelObjects(model);
    scene.add(objects.group);

    let ball = ballOf(stageRef.current?.around ?? model.bounds);
    let flat = !useViewPrefs3d.getState().perspective;
    let aspect = 1;
    const openingView = () => fit(viewAt("iso"), ball, aspect);
    let pose = (live ? lastPose.current : null) ?? openingView();
    // How far back the opening view stands depends on the pane's shape, which is only known in `resize`
    // (and settles as panels appear), so it is framed again there until anything else moves the camera.
    let opening = !live || lastPose.current === null;

    const place = () => {
      if (flat) placeFlat(cameras.flat, pose, aspect, ball);
      else placePerspective(cameras.perspective, pose, aspect);
      // The headlight goes with whichever camera is looking.
      const [on, off] = flat ? [cameras.flat, cameras.perspective] : [cameras.perspective, cameras.flat];
      if (off.children.length > 0) on.add(...off.children);
      requestRender();
    };
    const setPose = (next: Pose) => {
      opening = false;
      pose = next;
      place();
    };

    // ---- navigation feel (Onshape / SolidWorks) -----------------------------
    // Orbit pivots on the surface point under the cursor at drag start, and
    // that point stays put on screen while the model turns. The wheel zooms
    // toward the surface point under the cursor by a fixed *fraction* of the
    // distance to it.
    const detach = attachViewControls(canvas, {
      pose: () => pose,
      move: (next) => {
        stopTurn();
        setPose(next);
      },
      keepUp: () => useViewPrefs3d.getState().keepUp,
      surface: (x, y) => surfaceRef.current(x, y),
      onTargetPlane: (x, y) => {
        const rect = canvas.getBoundingClientRect();
        const s = pixelSize(pose, rect.height);
        const off = new THREE.Vector3((x - rect.left - rect.width / 2) * s, (rect.top + rect.height / 2 - y) * s, 0);
        return off.applyQuaternion(pose.q).add(pose.target);
      },
      holdDepth: (at) => {
        pose = targetDepth(pose, at, flat);
      },
      limit: (factor, at) => {
        if (factor >= 1) return Math.min(factor, Math.max(1, (ball.radius * 40) / pose.dist));
        const left = flat ? pose.dist : eyeOf(pose).distanceTo(at);
        return Math.max(factor, Math.min(1, (ball.radius * 1e-4) / Math.max(left, 1e-9)));
      },
    });

    let pending = false;
    const afterRender: Scene["afterRender"] = { current: null };
    const requestRender = () => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => {
        // Drawn meanwhile, with the canvas above.
        if (pending) drawNow();
      });
    };
    const drawNow = () => {
      pending = false;
      // Clip planes follow the camera: a fixed near plane eats the model once you are close,
      // and a loose one costs depth precision (edges z-fight faces) once you zoom out.
      if (!flat) fitClipPlanes(cameras.perspective, ball.center, ball.radius);
      const camera = flat ? cameras.flat : cameras.perspective;
      renderer.render(scene, camera);
      cubeRef.current?.sync(camera.matrixWorldInverse.elements);
      afterRender.current?.();
    };

    const resize = () => {
      const w = Math.max(1, host.clientWidth);
      const h = Math.max(1, host.clientHeight);
      // Re-read the ratio: the window may have moved to a different-DPI screen.
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      aspect = w / h;
      if (opening) pose = openingView();
      place();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // Selection overlays. depthTest off so a picked edge stays visible when
    // it sits a hair behind the surface it bounds — the same call Onshape makes.
    const lineObject = (color: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
      const o = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest: false }));
      o.renderOrder = 10;
      o.frustumCulled = false;
      return o;
    };
    const pointObject = (color: number, size: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
      const o = new THREE.Points(g, new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false }));
      o.renderOrder = 11;
      o.frustumCulled = false;
      return o;
    };
    const selLines = lineObject(highlightSelect());
    const hoverLines = lineObject(highlightHover());
    const selPoints = pointObject(highlightSelect(), 11);
    const hoverPoints = pointObject(highlightHover(), 9);
    const overlay = new StageObjects();
    scene.add(selLines, hoverLines, selPoints, hoverPoints, overlay.group);

    const partBoxes = model.parts.map((p) => toBox3(p.bounds));
    const s: Scene = {
      renderer,
      scene,
      get camera() {
        return flat ? cameras.flat : cameras.perspective;
      },
      get pose() {
        return pose;
      },
      setPose,
      drawAt: (next) => {
        setPose(next);
        drawNow();
      },
      overlay,
      setBall: (next) => {
        ball = next;
        if (opening) pose = openingView();
        place();
      },
      fitTo: (bounds, q) => setPose(fit(q, ballOf(bounds), aspect)),
      setFlat: (next) => {
        if (next === flat) return;
        // What is in the middle keeps its size: a surface there, else the model's own depth.
        const rect = canvas.getBoundingClientRect();
        pose = targetDepth(pose, surfaceRef.current(rect.left + rect.width / 2, rect.top + rect.height / 2) ?? ball.center, flat);
        flat = next;
        place();
      },
      objects,
      raycaster: new THREE.Raycaster(),
      partBoxes,
      selLines,
      hoverLines,
      selPoints,
      hoverPoints,
      requestRender,
      afterRender,
      dispose() {
        observer.disconnect();
        detach();
        objects.dispose();
        overlay.clear();
        for (const o of [selLines, hoverLines, selPoints, hoverPoints]) {
          o.geometry.dispose();
          (o.material as THREE.Material).dispose();
        }
        renderer.dispose();
      },
    };
    sceneRef.current = s;
    return () => {
      // Not the framing it opened with, which goes on adapting to the part until the user takes over.
      lastPose.current = opening ? null : pose;
      s.dispose();
      sceneRef.current = null;
    };
  }, [model]);

  // Live theme switch (Z-03): the scene above only reads STAGE_BACKGROUND/
  // EDGE_COLOR/SELECT_COLOR/HOVER_COLOR once, at creation, so a theme change
  // needs to push the new colours onto the already-built renderer/materials
  // itself — a part's own baked colour is unaffected (see theme.ts's doc).
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.renderer.setClearColor(STAGE_BACKGROUND, 1);
    (s.objects.edges.material as THREE.LineBasicMaterial).color.setHex(EDGE_COLOR);
    (s.objects.wires?.material as THREE.LineBasicMaterial | undefined)?.color.setHex(wireColor());
    (s.selLines.material as THREE.LineBasicMaterial).color.setHex(highlightSelect());
    (s.selPoints.material as THREE.PointsMaterial).color.setHex(highlightSelect());
    (s.hoverLines.material as THREE.LineBasicMaterial).color.setHex(highlightHover());
    (s.hoverPoints.material as THREE.PointsMaterial).color.setHex(highlightHover());
    s.requestRender();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [themeResolved]);

  // ---- derived scene state ------------------------------------------------
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.objects.edges.visible = showEdges;
    s.requestRender();
  }, [showEdges]);

  // The state that belongs to this model, not the previous one.
  useEffect(() => {
    useModel(model.hash);
  }, [model, useModel]);

  /**
   * Highlighting. Faces and parts are painted into the shared colour
   * attribute (restored from the model's pristine colours each time);
   * edges and vertices go into the overlay objects, since they aren't
   * surfaces. Hover paints first so a selected thing stays selected-coloured.
   */
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const attr = s.objects.geometry.getAttribute("color") as THREE.BufferAttribute;
    const arr = attr.array as Uint8Array;
    arr.set(model.colors);
    const paint = (refs: readonly SelRef[], rgb: readonly number[]) => {
      for (const r of refs) {
        if (r.kind === "face") {
          const start = model.faces.triStart[r.index];
          const count = model.faces.triCount[r.index];
          for (let t = 0; t < count; t++) {
            for (let k = 0; k < 3; k++) {
              const vi = model.indices[(start + t) * 3 + k];
              arr[vi * 3] = rgb[0];
              arr[vi * 3 + 1] = rgb[1];
              arr[vi * 3 + 2] = rgb[2];
            }
          }
        } else if (r.kind === "part") {
          const p = model.parts[r.index];
          if (!p) continue;
          for (let i = p.vertexStart; i < p.vertexStart + p.vertexCount; i++) {
            arr[i * 3] = rgb[0];
            arr[i * 3 + 1] = rgb[1];
            arr[i * 3 + 2] = rgb[2];
          }
        }
      }
    };
    if (hover) paint([hover], HOVER_COLOR);
    paint(selection, SELECT_COLOR);
    attr.needsUpdate = true;

    setOverlay(s.selLines, s.selPoints, model, selection);
    setOverlay(s.hoverLines, s.hoverPoints, model, hover ? [hover] : []);
    s.requestRender();
  }, [selection, hover, model]);

  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    setHiddenParts(s.objects, model, hidden);
    s.requestRender();
    // Picks on something that is now hidden would go on being measured.
    const { selection: picked, setSelection } = useViewer.getState();
    const kept = picked.filter((r) => !hidden.has(partOf(model, r)));
    if (kept.length !== picked.length) setSelection(kept);
    // What is under a resting mouse has changed too: light up what a second press would hide.
    const at = cursorRef.current;
    const lit = useViewer.getState().hover;
    if (at) setHover(pickRef(at.x, at.y, false));
    else if (lit && lit.kind !== "part" && hidden.has(partOf(model, lit))) setHover(null);
  }, [hidden, model]);

  // The Structure panel can't drive the camera, so it asks through the store.
  useEffect(() => {
    if (!frameRequest) return;
    const p = model.parts[frameRequest.part];
    if (p) frame(p.bounds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameRequest]);

  // Isolating ends with a fit, so what survived fills the screen.
  useEffect(() => {
    if (fitRequest > 0) fitAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);

  // ---- picking ------------------------------------------------------------
  /**
   * Everything a pick needs from one ray: the nearest surface hit (with the
   * triangle, which names the face), the parts the ray passes through, and a
   * world→pixel projector for the screen-space edge and vertex search.
   *
   * Coarse pass on part boxes, then exact triangles only inside candidate
   * parts (via drawRange) — a click on a million-triangle assembly stays
   * instant.
   */
  const probe = (clientX: number, clientY: number) => {
    const s = sceneRef.current;
    const canvas = canvasRef.current;
    if (!s || !canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const cursor = { x: clientX - rect.left, y: clientY - rect.top };
    const ndc = new THREE.Vector2((cursor.x / rect.width) * 2 - 1, -(cursor.y / rect.height) * 2 + 1);
    s.raycaster.setFromCamera(ndc, s.camera);
    const ray = s.raycaster.ray;
    const at = new THREE.Vector3();
    const candidates: { part: number; dist: number }[] = [];
    for (let i = 0; i < s.partBoxes.length; i++) {
      if (hidden.has(i)) continue;
      if (ray.intersectBox(s.partBoxes[i], at)) candidates.push({ part: i, dist: at.distanceTo(ray.origin) });
    }
    candidates.sort((a, b) => a.dist - b.dist);
    const geometry = s.objects.geometry;
    let hit: { part: number; triangle: number; point: THREE.Vector3; dist: number } | null = null;
    for (const c of candidates) {
      if (hit && c.dist > hit.dist) break;
      const p = model.parts[c.part];
      geometry.setDrawRange(p.indexStart, p.indexCount);
      const hits = s.raycaster.intersectObject(s.objects.mesh, false);
      if (hits.length > 0 && (!hit || hits[0].distance < hit.dist)) {
        hit = { part: c.part, triangle: hits[0].faceIndex ?? 0, point: hits[0].point.clone(), dist: hits[0].distance };
      }
    }
    geometry.setDrawRange(0, Infinity);

    const v = new THREE.Vector3();
    const flat = s.camera instanceof THREE.OrthographicCamera;
    const ahead = backOf(s.pose);
    const project: Projector = (p) => {
      v.set(p[0], p[1], p[2]);
      // As the raycaster measures it: along the ray, which in the flat view is straight ahead for every pixel.
      const depth = flat ? -v.clone().sub(s.camera.position).dot(ahead) : v.distanceTo(s.camera.position);
      v.project(s.camera);
      return { x: ((v.x + 1) / 2) * rect.width, y: ((1 - v.y) / 2) * rect.height, visible: v.z < 1, depth };
    };
    const worldPerPixel = (d: number) => pixelSize(flat ? s.pose : { ...s.pose, dist: d }, canvas.clientHeight);
    return { cursor, hit, candidates, project, worldPerPixel };
  };

  surfaceRef.current = (x, y) => probe(x, y)?.hit?.point ?? null;

  /** The topology under the cursor: vertex, then edge, then the face the ray landed on. */
  const pickRef = (clientX: number, clientY: number, touch: boolean): SelRef | null => {
    const pr = probe(clientX, clientY);
    if (!pr) return null;
    const tolPx = touch ? 14 : 7;
    // Only the part the ray actually hit competes for edges and vertices;
    // with nothing hit, the few parts the ray passes near do.
    // Free curves and points (F-06) are always in reach: they belong to no part a ray could hit.
    const parts = [...(pr.hit ? [pr.hit.part] : pr.candidates.slice(0, 8).map((c) => c.part)), NO_PART];
    const opts = {
      tolPx,
      maxDepth: pr.hit ? pr.hit.dist + pr.worldPerPixel(pr.hit.dist) * (tolPx + 2) : Infinity,
    };
    for (const part of parts) {
      const v = pickVertex(model, part, pr.cursor, pr.project, opts);
      if (v !== null) return { kind: "vertex", index: v };
    }
    for (const part of parts) {
      const e = pickEdge(model, part, pr.cursor, pr.project, opts);
      if (e !== null) return { kind: "edge", index: e };
    }
    if (pr.hit) return { kind: "face", index: model.faceOfTriangle[pr.hit.triangle] ?? 0 };
    return null;
  };

  const pick = (clientX: number, clientY: number): number | null => probe(clientX, clientY)?.hit?.part ?? null;


  /**
   * The dimension drawing. Re-projected imperatively after each render
   * rather than through React state, so orbiting with a measurement on
   * screen doesn't re-render the component once per frame.
   *
   * Three dashed legs run from one end to the other along X, then Y, then
   * Z — the same numbers the ΔX ΔY ΔZ row gives, in the place they
   * actually apply. A leg shorter than a few pixels is left out; an
   * axis-aligned span would otherwise draw a degenerate staircase on top
   * of itself.
   */
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const sync = () => {
      const svg = overlayRef.current;
      const label = labelRef.current;
      const canvas = canvasRef.current;
      if (!svg || !label || !canvas) return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      const seg = segmentRef.current;
      const v = new THREE.Vector3();
      const project = (p: readonly [number, number, number]) => {
        v.set(p[0], p[1], p[2]).project(s.camera);
        return { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, visible: v.z < 1 };
      };
      const el = (id: string) => svg.querySelector(id) as SVGElement | null;
      const hide = (node: SVGElement | null) => {
        if (node) node.style.display = "none";
      };
      if (!seg) {
        for (const id of ["#m-a", "#m-b", "#m-line", "#m-dx", "#m-dy", "#m-dz"]) hide(el(id));
        label.style.display = "none";
        return;
      }
      const a = project(seg.from);
      const b = project(seg.to);
      const corners: [number, number, number][] = [
        seg.from,
        [seg.to[0], seg.from[1], seg.from[2]],
        [seg.to[0], seg.to[1], seg.from[2]],
        seg.to,
      ];
      const legs = [0, 1, 2].map((i) => ({ from: project(corners[i]), to: project(corners[i + 1]) }));
      const place = (node: SVGElement | null, p: { x: number; y: number; visible: boolean }) => {
        if (!node) return;
        node.style.display = p.visible ? "" : "none";
        node.setAttribute("cx", String(p.x));
        node.setAttribute("cy", String(p.y));
      };
      place(el("#m-a"), a);
      place(el("#m-b"), b);
      const span = (node: SVGElement | null, from: { x: number; y: number; visible: boolean }, to: { x: number; y: number; visible: boolean }) => {
        if (!node) return;
        const draw = from.visible && to.visible && Math.hypot(to.x - from.x, to.y - from.y) > 3;
        node.style.display = draw ? "" : "none";
        if (!draw) return;
        node.setAttribute("x1", String(from.x));
        node.setAttribute("y1", String(from.y));
        node.setAttribute("x2", String(to.x));
        node.setAttribute("y2", String(to.y));
      };
      span(el("#m-line"), a, b);
      span(el("#m-dx"), legs[0].from, legs[0].to);
      span(el("#m-dy"), legs[1].from, legs[1].to);
      span(el("#m-dz"), legs[2].from, legs[2].to);
      const both = a.visible && b.visible;
      label.style.display = both ? "" : "none";
      if (both) {
        label.style.left = `${(a.x + b.x) / 2}px`;
        label.style.top = `${(a.y + b.y) / 2}px`;
      }
    };
    s.afterRender.current = sync;
    syncOverlayRef.current = sync;
    sync();
    return () => {
      if (s.afterRender.current === sync) s.afterRender.current = null;
      if (syncOverlayRef.current === sync) syncOverlayRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);

  /** Frames `bounds` from a preset, or from wherever the camera is looking now, tilt and all. */
  const frame = (bounds: Model3D["bounds"], preset?: ViewPreset) => {
    const s = sceneRef.current;
    if (!s) return;
    const q = preset ? viewAt(preset) : (turnGoal.current ?? s.pose.q);
    stopTurn();
    s.fitTo(bounds, q);
  };
  const fitAll = (preset?: ViewPreset) => frame(stage && hidden.size === 0 ? stage.around : visibleBounds(model, hidden), preset);
  const fitPart = (part: number) => frame(model.parts[part].bounds);

  /** The view cube's turn: swings round what is on screen, keeping the zoom. */
  const turnTo = (goal: THREE.Quaternion) => {
    const s = sceneRef.current;
    if (!s) return;
    stopTurn();
    turnGoal.current = goal;
    const from = s.pose.q;
    const start = performance.now();
    const step = () => {
      const t = Math.min(1, Math.max(0, (performance.now() - start) / 250));
      s.setPose({ ...s.pose, q: between(from, goal, t * t * (3 - 2 * t)) });
      if (t < 1) turnRef.current = requestAnimationFrame(step);
      else turnGoal.current = null;
    };
    turnRef.current = requestAnimationFrame(step);
  };
  /** Where the view is, or is on its way to: quick presses of an arrow add up. */
  const heading = () => turnGoal.current ?? sceneRef.current?.pose.q ?? null;
  const stepView = (right: number, up: number, degrees: number) => {
    const q = heading();
    if (!q) return;
    const by = (degrees * Math.PI) / 180;
    turnTo(keepUp ? uprightAt(stepAngles(anglesAt(q), right, up, degrees)) : turnedOnScreen(q, right * by, up * by));
  };
  const rollView = (clockwise: number, degrees: number) => {
    const q = heading();
    if (q) turnTo(rolled(q, (clockwise * degrees * Math.PI) / 180));
  };
  useEffect(() => stopTurn, [model]);

  useEffect(() => {
    if (!stageRef.current?.follow) sceneRef.current?.setFlat(!perspective);
  }, [perspective]);

  // ---- the stage's sketches, and looking at one of them square on (MD-04d) --
  useEffect(() => {
    const s = sceneRef.current;
    if (!s || !stage) return;
    s.overlay.show(stage.lines, stage.regions, stage.preview, stage.accent);
    s.requestRender();
  }, [model, stage?.lines, stage?.regions, stage?.preview, stage?.accent]);
  useEffect(() => {
    if (stage) sceneRef.current?.setBall(ballOf(stage.around));
  }, [model, stage?.around]);

  /** The view to go back to when the sketch is finished, and the plane the camera stands square to. */
  const beforeSketch = useRef<Pose | null>(null);
  const squareOn = useRef("");
  const followKey = stage?.followKey ?? "";
  useEffect(() => {
    const s = sceneRef.current;
    const frame = stageRef.current?.follow;
    if (!s || !stageRef.current) return;
    const arrive = (goal: () => Pose, then: () => void) => {
      stopTurn();
      const from = s.pose;
      const start = performance.now();
      const step = () => {
        const k = Math.min(1, Math.max(0, (performance.now() - start) / 300));
        s.setPose(poseBetween(from, goal(), k * k * (3 - 2 * k)));
        if (k < 1) turnRef.current = requestAnimationFrame(step);
        else then();
      };
      turnRef.current = requestAnimationFrame(step);
    };
    if (!frame) {
      const back = beforeSketch.current;
      if (squareOn.current === "") return;
      squareOn.current = "";
      beforeSketch.current = null;
      const goal = back ?? fit(viewAt("iso"), ballOf(stageRef.current.around), 1);
      arrive(() => goal, () => s.setFlat(!useViewPrefs3d.getState().perspective));
      return stopTurn;
    }
    const goal = (): Pose => {
      const v = canvasView();
      const middle = offPlane(frame, screenToWorld(v, { x: v.width / 2, y: v.height / 2 }));
      return squareTo(xOf(frame), normalOf(frame), middle, 1 / v.scale, v.height);
    };
    s.setFlat(true);
    let off = (): void => undefined;
    const settle = () => {
      squareOn.current = followKey;
      s.drawAt(goal());
      off = onCanvasView(() => s.drawAt(goal()));
      useSketchUi.setState({ ready: true });
    };
    if (squareOn.current === followKey) settle(); // rebuilt while the sketch is open
    else {
      // From the sketch's own view there is nothing to come back to.
      if (squareOn.current === "") beforeSketch.current = lastPose.current ?? s.pose;
      squareOn.current = followKey;
      arrive(goal, settle);
    }
    return () => {
      stopTurn();
      off();
    };
  }, [model, followKey]);
  // Turning the lock on puts a tilted view straight.
  useEffect(() => {
    const q = heading();
    if (keepUp && q && !isUpright(q)) turnTo(uprightAt(anglesAt(q)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keepUp]);

  // ---- pointer + keys -----------------------------------------------------
  // Taps and clicks share one path. Touch gets a wider "didn't move" budget
  // (fingers wobble), its own double-tap detection (dblclick is unreliable
  // once touch-action is none), and a long-press to hide the part under the
  // finger — the touch stand-in for the H key. Orbit/pan/pinch themselves are
  // viewControls.ts's.
  const wheelClicks = useRef(createWheelDoubleClick());
  const downAt = useRef<{ x: number; y: number; id: number; touch: boolean } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const longPress = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelLongPress = () => {
    if (longPress.current) clearTimeout(longPress.current);
    longPress.current = null;
  };
  const slop = (touch: boolean) => (touch ? 12 : 4);

  const onPointerDown = (e: React.PointerEvent) => {
    const touch = e.pointerType === "touch";
    if (e.button === 1) wheelClicks.current.down(e.clientX, e.clientY, e.timeStamp);
    // A second finger means a pinch/pan gesture, never a tap.
    if (downAt.current && touch) {
      downAt.current = null;
      cancelLongPress();
      return;
    }
    downAt.current = { x: e.clientX, y: e.clientY, id: e.pointerId, touch };
    cancelLongPress();
    if (touch) {
      const { clientX, clientY } = e;
      longPress.current = setTimeout(() => {
        longPress.current = null;
        downAt.current = null;
        const part = pick(clientX, clientY);
        if (part === null) return;
        hidePart(part);
      }, 550);
    }
  };
  /** Hover highlighting, one pick per frame at most — the cursor moves far more often than that. */
  const hoverQueued = useRef(false);
  const onPointerMove = (e: React.PointerEvent) => {
    const d = downAt.current;
    if (d && d.id === e.pointerId && Math.hypot(e.clientX - d.x, e.clientY - d.y) > slop(d.touch)) cancelLongPress();
    wheelClicks.current.move(e.clientX, e.clientY);
    if (e.pointerType === "touch") return;
    cursorRef.current = { x: e.clientX, y: e.clientY };
    if (e.buttons !== 0) return;
    if (hoverQueued.current) return;
    hoverQueued.current = true;
    requestAnimationFrame(() => {
      hoverQueued.current = false;
      // The mouse may have left the canvas since.
      const at = cursorRef.current;
      if (at) setHover(pickRef(at.x, at.y, false));
    });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    cancelLongPress();
    const d = downAt.current;
    downAt.current = null;
    if (e.button === 1 && wheelClicks.current.up(e.clientX, e.clientY)) {
      fitAll();
      return;
    }
    // A drag is an orbit, not a click.
    if (!d || d.id !== e.pointerId || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > slop(d.touch)) return;
    if (d.touch) {
      const prev = lastTap.current;
      const now = performance.now();
      if (prev && now - prev.at < 350 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 30) {
        lastTap.current = null;
        frameAt(e.clientX, e.clientY);
        return;
      }
      lastTap.current = { at: now, x: e.clientX, y: e.clientY };
    }
    if (stage?.onRegion) {
      const ray = probe(e.clientX, e.clientY) && sceneRef.current?.raycaster.ray;
      const region = ray ? regionUnder(ray.origin.toArray() as Vec3, ray.direction.toArray() as Vec3, stage.regions) : null;
      if (region !== null) stage.onRegion(region);
      return;
    }
    // As in Onshape: each click adds to the selection (again on the same thing
    // removes it), and a click on empty space clears it. A modifier keeps the
    // selection through a miss.
    const ref = pickRef(e.clientX, e.clientY, d.touch);
    pickInto(ref, ref !== null || e.shiftKey || e.ctrlKey || e.metaKey);
  };
  const onPointerCancel = () => {
    cancelLongPress();
    downAt.current = null;
    wheelClicks.current.cancel();
  };
  const onPointerLeave = () => {
    cursorRef.current = null;
    setHover(null);
  };
  /** Y: the part under the mouse, here or in the Structure panel; with nothing under it, the selected parts. */
  const hideUnderCursor = () => {
    // Looked up now, not taken from the last hover: a wheel zoom or a view key moves the model under a resting mouse.
    const at = cursorRef.current;
    const ref = at ? pickRef(at.x, at.y, false) : useViewer.getState().hover;
    for (const p of partsOf(model, ref ? [ref] : selection)) hidePart(p);
  };
  /** Shift+Y: the hidden part whose Structure row the mouse is on, else the last one hidden. */
  const unhide = () => {
    const over = cursorRef.current ? null : useViewer.getState().hover;
    if (over?.kind === "part" && hidden.has(over.index)) useViewer.getState().toggleHidden(over.index);
    else unhideLast();
  };
  /** Double-click / double-tap: frame the part under the cursor, or everything. */
  const frameAt = (clientX: number, clientY: number) => {
    // Two quick clicks while choosing regions are two choices.
    if (stage?.onRegion) return;
    const part = pick(clientX, clientY);
    if (part !== null) fitPart(part);
    else fitAll();
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    // Touch double-taps are handled in onPointerUp.
    if ((e.nativeEvent as PointerEvent).pointerType === "touch") return;
    frameAt(e.clientX, e.clientY);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (!keysRef.current || e.ctrlKey || e.metaKey || e.altKey) return;
      if (onToggleUp && matchesBinding(e, "view.toggleUpAxis")) {
        e.preventDefault();
        onToggleUp();
        return;
      }
      if (matchesBinding(e, "model.hideUnderCursor")) {
        e.preventDefault();
        // A held key would strip the model bare.
        if (!e.repeat) hideUnderCursor();
        return;
      }
      if (matchesBinding(e, "model.unhideLast")) {
        e.preventDefault();
        if (!e.repeat) unhide();
        return;
      }
      for (const [id, pref] of [["model.togglePerspective", "perspective"], ["model.toggleKeepUp", "keepUp"]] as const) {
        if (!matchesBinding(e, id)) continue;
        e.preventDefault();
        if (!e.repeat) togglePref(pref);
        return;
      }
      if (matchesBinding(e, "model.isoFocus")) {
        e.preventDefault();
        const parts = partsOf(model, selection);
        if (parts.length > 0) frame(boundsOfParts(model, parts), "iso");
        else fitAll("iso");
        return;
      }
      switch (e.key) {
        case "f":
        case "F":
          fitAll();
          break;
        case "e":
        case "E":
          setShowEdges((v) => !v);
          break;
        case "h": {
          const last = selection[selection.length - 1];
          if (last && partOf(model, last) !== NO_PART) hidePart(partOf(model, last));
          break;
        }
        case "H":
          showAllParts();
          break;
        case "i":
        case "I": {
          // Isolate what is selected; with nothing selected, show everything.
          const parts = partsOf(model, selection);
          if (parts.length > 0) isolateParts(parts);
          else showAllParts();
          break;
        }
        case "Escape":
          pickInto(null, false);
          break;
        case "1":
          fitAll("iso");
          break;
        case "2":
          fitAll("top");
          break;
        case "3":
          fitAll("front");
          break;
        case "4":
          fitAll("right");
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, hidden, model, stage?.around]);

  const sizeOf = (b: Model3D["bounds"]) => [0, 1, 2].map((k) => formatLength(b.max[k] - b.min[k], displayUnit)).join(" × ");
  const size = useMemo(() => sizeOf(model.bounds), [model, displayUnit]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = hover ?? selection[selection.length - 1] ?? null;
  const shownPart = shown ? partOf(model, shown) : NO_PART;
  const statusPart = shownPart === NO_PART ? null : shownPart;
  const measurement = useMemo(
    () =>
      measureSelection(model, selection, {
        length: (v) => formatLength(v, displayUnit),
        area: (v) => formatArea(v, displayUnit),
        volume: (v) => formatVolume(v, displayUnit),
        // volume (mm³) × density (g/cm³) / 1000 = grams — the mm³↔cm³ factor.
        mass: (v) => formatMass((v * density) / 1000, displayUnit),
      }),
    [model, selection, displayUnit, density],
  );
  const rows = measurement.rows;
  const spanLength = measurement.segment
    ? formatLength(
        Math.hypot(
          measurement.segment.to[0] - measurement.segment.from[0],
          measurement.segment.to[1] - measurement.segment.from[1],
          measurement.segment.to[2] - measurement.segment.from[2],
        ),
        displayUnit,
      )
    : "";

  // Hand the span to the overlay. Drawn straight away rather than waiting
  // for the next frame: the camera hasn't moved, so the projection is
  // already valid, and a measurement that appears one frame late reads as
  // a glitch.
  useEffect(() => {
    segmentRef.current = measurement.segment;
    syncOverlayRef.current?.();
    sceneRef.current?.requestRender();
  }, [measurement]);

  /** How many parts are on screen — the Isolate button lights up when it's just the selection. */
  const visiblePartCount = model.parts.length - hidden.size;
  const isolateParts = (parts: number[]) => isolate(parts, model.parts.length);
  /** F-07: the picked flat face becomes a new 2D tab (lines, arcs, circles at the origin). */
  const lastRef = selection[selection.length - 1];
  const flatFace = lastRef && lastRef.kind === "face" && faceOutlineBlocker(model, lastRef.index) === null ? lastRef.index : null;
  const faceTo2d = () => {
    if (flatFace === null) return;
    const r = outlineOfFace(model, flatFace);
    if ("error" in r) {
      window.alert(coreText(r.error));
      return;
    }
    openNamedTab(r.name);
    // `bus` is a live binding to the tab just opened.
    bus.execute({ type: "batch", commands: r.entities.map((entity) => ({ type: "add-entity" as const, entity })) });
    useApp.getState().syncLayersFromDoc();
    useApp.getState().requestFit();
  };
  /** F-11: the visible parts as STL or 3MF, after a warning if a slicer would object to them. */
  const [exportMenu, setExportMenu] = useState(false);
  const [exportUnit, setExportUnit] = useState<MeshExportUnit>("mm");
  const [exportKeep, setExportKeep] = useState(1);
  const exportStep = async () => {
    setExportMenu(false);
    if (!step) return;
    try {
      await saveBytesAs(`${model.name}.step`, await step(), { description: t("model.exportStep"), mime: "model/step", ext: "step" });
    } catch (err) {
      useApp.getState().setSaveNotice({ kind: "error", message: t("model.exportFailed", { error: (err as Error).message }), at: Date.now() });
    }
  };
  const exportAs = async (format: MeshExportFormat) => {
    setExportMenu(false);
    let parts = modelToMeshParts(model, hidden);
    if (parts.length === 0) {
      useApp.getState().setSaveNotice({ kind: "error", message: t("model.nothingToExport"), at: Date.now() });
      return;
    }
    const problems = exportProblems(parts);
    let repairNote = "";
    if (problems.length > 0) {
      const list = problems.slice(0, 8).join("\n") + (problems.length > 8 ? t("model.andMore", { count: problems.length - 8 }) : "");
      if (window.confirm(t("model.confirmRepair", { list }))) {
        const fixed = repairParts(parts);
        parts = fixed.parts;
        repairNote = fixed.summary.join("; ");
      } else if (!window.confirm(t("model.confirmNoRepair"))) return;
    }
    let decimateNote = "";
    if (exportKeep < 1) {
      const reduced = decimateParts(parts, exportKeep);
      parts = reduced.parts;
      decimateNote = reduced.summary;
    }
    try {
      const bytes = await exportBytes(model, parts, format, exportUnit);
      const is3mf = format === "3mf";
      const saved = await saveBytesAs(exportFileName(model, format), bytes, is3mf ? { description: t("model.type3mf"), mime: "model/3mf", ext: "3mf" } : { description: t("model.typeStl"), mime: "model/stl", ext: "stl" });
      const notes = [repairNote && t("model.repaired", { parts: repairNote }), decimateNote].filter(Boolean).join("; ");
      if (saved && notes) useApp.getState().setSaveNotice({ kind: "saved", message: t("model.exported", { notes }), at: Date.now() });
    } catch (err) {
      useApp.getState().setSaveNotice({ kind: "error", message: t("model.exportFailed", { error: (err as Error).message }), at: Date.now() });
    }
  };
  /** F-07 / DR-04: project the visible parts along a view preset, the current camera, or all three standard views into a new 2D tab. */
  const [viewMenu, setViewMenu] = useState(false);
  const [viewPrefs, setViewPrefs] = useState(loadViewPrefs);
  const [projecting, setProjecting] = useState(false);
  const changeViewPrefs = (patch: Partial<ViewPrefs>) => {
    const next = { ...viewPrefs, ...patch };
    setViewPrefs(next);
    saveViewPrefs(next);
  };
  const viewTo2d = async (preset: keyof typeof STANDARD_VIEWS | "current" | "three") => {
    setViewMenu(false);
    if (projecting) return;
    let req: ViewRequest;
    if (preset === "three") req = { kind: "three", angle: viewPrefs.angle };
    else if (preset === "current") {
      const s = sceneRef.current;
      if (!s) return;
      const d = backOf(s.pose);
      const u = upOf(s.pose);
      // A top or bottom view sits a hair off the pole; project it exactly, so circles stay circles.
      if (Math.abs(d.z) > 0.999999) {
        d.set(0, 0, Math.sign(d.z));
        u.setZ(0).normalize();
      }
      req = { kind: "view", dir: d.toArray(), up: u.toArray(), label: "current" };
    } else {
      const { dir, up } = STANDARD_VIEWS[preset];
      req = { kind: "view", dir: [...dir], up: [...up], label: preset };
    }
    setProjecting(true);
    const r = await drawModelAsync(model, hidden, req);
    setProjecting(false);
    if ("error" in r) {
      window.alert(coreText(r.error));
      return;
    }
    openNamedTab(r.name);
    if (viewPrefs.sheet) {
      const made = viewSheetCommand(r, { hidden: viewPrefs.hiddenLines, paper: paperSpec(viewPrefs.sheet, "landscape"), title: r.name });
      bus.execute(made.command);
      if (made.layout) setActiveLayout(made.layout);
    } else bus.execute(viewCommand(r, { hidden: viewPrefs.hiddenLines }));
    useApp.getState().syncLayersFromDoc();
    useApp.getState().requestFit();
  };
  const readoutTitle = selection
    .slice(-2)
    // A part goes by its name in the file; only the words for faces, edges and points are ours.
    .map((r) => (r.kind === "part" ? refLabel(model, r) : coreText(refLabel(model, r))))
    .join(" ↔ ");

  return (
    <div className={`model-stage${notes.length > 0 ? " has-notes" : ""}`} ref={hostRef} data-testid="model-viewport" data-keys={keys ? "on" : "off"}>
      <canvas
        ref={canvasRef}
        className="model-canvas"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onPointerLeave={onPointerLeave}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      />
      {/* Measurement overlay: screen-space, re-projected after every render (see the sync effect). */}
      <svg ref={overlayRef} className="model-measure-overlay" data-testid="model-measure-overlay" aria-hidden="true">
        {/* The ΔX / ΔY / ΔZ staircase, drawn behind the direct span. */}
        <line id="m-dx" className="m-delta m-dx" style={{ display: "none" }} />
        <line id="m-dy" className="m-delta m-dy" style={{ display: "none" }} />
        <line id="m-dz" className="m-delta m-dz" style={{ display: "none" }} />
        <line id="m-line" style={{ display: "none" }} />
        <circle id="m-a" r="5" style={{ display: "none" }} />
        <circle id="m-b" r="5" style={{ display: "none" }} />
      </svg>
      <div ref={labelRef} className="model-measure-label" data-testid="model-measure-label" style={{ display: "none" }}>
        {spanLength}
      </div>
      {notes.length > 0 && (
        <div className="import-banner warn model-import-notes" data-testid="model-import-notes" role="status">
          <span className="import-banner-summary">{notes.join(" · ")}</span>
          <button className="btn ghost" onClick={() => setNotesFor(model.hash)} title={t("common.dismiss")}>
            ✕
          </button>
        </div>
      )}
      <ViewCube
        ref={cubeRef}
        onDirection={(d: Vec) => turnTo(uprightAt(anglesOf(d)))}
        onStep={stepView}
        onRoll={rollView}
        onNamed={(p) => fitAll(p)}
        onFit={() => fitAll()}
      />
      <div className="model-toolbar" data-testid="model-toolbar">
        {onToggleUp && (
          <>
            <ToolButton
              title={t("model.upAxisTitle")}
              label={up === "z" ? t("model.zUp") : t("model.yUp")}
              icon={ICONS.upAxis}
              active={up === "y"}
              onClick={onToggleUp}
              testId="model-up-axis"
            />
            <span className="model-toolbar-sep" />
          </>
        )}
        <ToolButton title={t("model.fitTitle")} label={t("model.fit")} icon={ICONS.fit} onClick={() => fitAll()} testId="model-fit" />
        <ToolButton
          title={t("model.edgesTitle")}
          label={t("model.edges")}
          icon={ICONS.edges}
          active={showEdges}
          onClick={() => setShowEdges((v) => !v)}
          testId="model-edges"
        />
        <ToolButton
          title={t("model.isolateTitle")}
          label={t("model.isolate")}
          icon={ICONS.isolate}
          active={hidden.size > 0 && hidden.size === model.parts.length - visiblePartCount}
          disabled={partsOf(model, selection).length === 0}
          onClick={() => isolateParts(partsOf(model, selection))}
          testId="model-isolate"
        />
        <ToolButton
          title={t("model.hideTitle")}
          label={t("common.hide")}
          icon={ICONS.hide}
          disabled={!lastRef || partOf(model, lastRef) === NO_PART}
          onClick={() => {
            if (lastRef) hidePart(partOf(model, lastRef));
          }}
          testId="model-hide"
        />
        {onPickParts && <ToolButton title={t("model.pickPartsTitle")} label={t("model.pickParts")} icon={ICONS.folder} onClick={onPickParts} testId="model-pick-parts" />}
        {!viewing && (<>
        {onSketches && <ToolButton title={t("model.sketchesTitle")} label={t("model.sketches")} icon={ICONS.to2d} onClick={onSketches} testId="model-sketches" />}
        <ToolButton
          title={flatFace === null ? t("model.to2dSelect") : t("model.to2dTitle")}
          label={t("model.to2d")}
          icon={ICONS.to2d}
          disabled={flatFace === null}
          onClick={faceTo2d}
          testId="model-face-to-2d"
        />
        <span style={{ position: "relative", display: "inline-flex" }}>
          <ToolButton
            title={t("model.viewTo2dTitle")}
            label={projecting ? t("model.projecting") : t("model.viewTo2d")}
            disabled={projecting}
            icon={ICONS.to2d}
            active={viewMenu}
            onClick={() => setViewMenu((v) => !v)}
            testId="model-view-to-2d"
          />
          {viewMenu && (
            <div className="model-view-menu" data-testid="model-view-to-2d-menu" style={{ position: "absolute", top: "100%", left: 0, zIndex: 20, display: "flex", flexDirection: "column", minWidth: 190, background: "var(--panel, #25262b)", border: "1px solid var(--border, #444)", borderRadius: 6, padding: 4 }}>
              {(["current", "front", "top", "right", "iso", "three"] as const).map((p) => (
                <button key={p} className="btn ghost sm" onClick={() => void viewTo2d(p)} data-testid={`model-view-to-2d-${p}`}>
                  {p === "current" ? t("model.currentView") : p === "three" ? t("model.threeViews") : coreText(p[0].toUpperCase() + p.slice(1))}
                </button>
              ))}
              <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 12 }} title={t("model.hiddenLinesTitle")}>
                <input type="checkbox" checked={viewPrefs.hiddenLines} onChange={(e) => changeViewPrefs({ hiddenLines: e.target.checked })} data-testid="model-view-hidden-lines" />
                {t("model.hiddenLines")}
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 12 }} title={t("model.angleTitle")}>
                {t("model.viewsIn")}
                <select value={viewPrefs.angle} onChange={(e) => changeViewPrefs({ angle: e.target.value === "third" ? "third" : "first" })} data-testid="model-view-angle">
                  <option value="first">{t("model.firstAngle")}</option>
                  <option value="third">{t("model.thirdAngle")}</option>
                </select>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 12 }} title={t("model.viewSheetTitle")}>
                {t("model.viewSheet")}
                <select value={viewPrefs.sheet} onChange={(e) => changeViewPrefs({ sheet: e.target.value })} data-testid="model-view-sheet">
                  <option value="">{t("model.viewSheetNone")}</option>
                  {VIEW_SHEETS.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </span>
        <span style={{ position: "relative", display: "inline-flex" }}>
          <ToolButton
            title={t("model.exportTitle")}
            label={t("common.export")}
            icon={ICONS.export}
            active={exportMenu}
            onClick={() => setExportMenu((v) => !v)}
            testId="model-export"
          />
          {exportMenu && (
            <div className="model-view-menu" data-testid="model-export-menu" style={{ position: "absolute", top: "100%", right: 0, zIndex: 20, display: "flex", flexDirection: "column", gap: 2, background: "var(--panel, #25262b)", border: "1px solid var(--border, #444)", borderRadius: 6, padding: 4, minWidth: 170 }}>
              {step && (
                <button className="btn ghost sm" onClick={() => void exportStep()} data-testid="model-export-step">
                  {t("model.exportStep")}
                </button>
              )}
              <button className="btn ghost sm" onClick={() => void exportAs("3mf")} data-testid="model-export-3mf" title={t("model.export3mfTitle")}>
                {t("model.export3mf")}
              </button>
              <button className="btn ghost sm" onClick={() => void exportAs("stl")} data-testid="model-export-stl">
                {t("model.exportStl")}
              </button>
              <button className="btn ghost sm" onClick={() => void exportAs("stl-ascii")} data-testid="model-export-stl-ascii">
                {t("model.exportStlText")}
              </button>
              <label className="model-export-unit" style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 12 }}>
                {t("core.Units")}
                <select value={exportUnit} onChange={(e) => setExportUnit(e.target.value as MeshExportUnit)} data-testid="model-export-unit">
                  <option value="mm">{t("core.mm")}</option>
                  <option value="in">{t("core.inch")}</option>
                  <option value="m">m</option>
                </select>
              </label>
              <label className="model-export-unit" style={{ display: "flex", alignItems: "center", gap: 6, padding: "4px 8px", fontSize: 12 }} title={t("model.trianglesTitle")}>
                {t("model.triangles")}
                <select value={exportKeep} onChange={(e) => setExportKeep(Number(e.target.value))} data-testid="model-export-decimate">
                  <option value={1}>{t("model.trianglesAll")}</option>
                  <option value={0.5}>50 %</option>
                  <option value={0.25}>25 %</option>
                  <option value={0.1}>10 %</option>
                </select>
              </label>
            </div>
          )}
        </span>
        </>)}
        <ToolButton
          title={t("model.showAllTitle")}
          label={t("model.showAll", { hidden: hidden.size > 0 ? ` (${hidden.size})` : "" })}
          icon={ICONS.showAll}
          disabled={hidden.size === 0}
          onClick={showAllParts}
          testId="model-show-all"
        />
      </div>
      <div className="model-status" data-testid="model-status">
        <span>{t("model.parts", { count: model.parts.length })}</span>
        {!viewing && <span>{t("model.triangleCount", { triangles: model.triangleCount.toLocaleString() })}</span>}
        <span title={statusPart !== null ? t("model.partBox") : t("model.box")}>
          {statusPart !== null ? sizeOf(model.parts[statusPart].bounds) : size}
        </span>
        {statusPart !== null && (
          <span className="model-status-part" data-testid="model-status-part">
            {model.parts[statusPart].name}
          </span>
        )}
        {hidden.size > 0 && (
          <span className="model-status-part" data-testid="model-status-hidden">
            {t("model.hidden", { count: hidden.size })}
          </span>
        )}
        {unit !== null && (
          <label className="model-status-units" title={t("model.unitsTitle")}>
            {t("core.Units")}
            <select value={unit} onChange={(e) => onUnit(e.target.value as MeshUnit)} data-testid="model-units">
              {MESH_UNITS.map((u) => (
                <option key={u} value={u}>
                  {coreText(MESH_UNIT_LABEL[u])}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {/* What the current picks measure, in the app's bottom bar. */}
      {rows.length > 0 && measureSlot && createPortal(
        <div className="model-measure-panel" data-testid="model-measure-panel">
          <span className="model-measure-panel-title" title={readoutTitle}>
            {readoutTitle}
          </span>
          {rows.map((r) => (
            <div className="model-measure-row" key={r.label}>
              <span className="model-measure-key">{coreCounted(r.label)}</span>
              <span className="model-measure-value" title={r.approx ? t("model.approx") : undefined}>
                {r.approx ? "≈ " : ""}
                {r.value}
              </span>
            </div>
          ))}
          {/* Mass depends on a material nobody told the viewer — shown right
              after the value it feeds, so the number and its assumption stay together. */}
          {rows.some((r) => r.label === "Mass" || r.label.startsWith("Total mass")) && (
            <div className="model-measure-row">
              <span className="model-measure-key">{t("model.density")}</span>
              <span>
                <input
                  type="number"
                  className="model-density-input"
                  data-testid="model-density-input"
                  min={0.001}
                  step={0.01}
                  value={density}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v > 0) setDensity(v);
                  }}
                  title={t("model.densityTitle")}
                />{" "}{t("model.densityUnit")}
              </span>
            </div>
          )}
          <button className="btn ghost sm" title={t("model.clearSelection")} onClick={() => pickInto(null, false)}>
            ✕
          </button>
        </div>,
        measureSlot,
      )}
    </div>
  );
}

/* ------------------------------- toolbar --------------------------------- */

interface ToolButtonProps {
  title: string;
  label: string;
  icon: JSX.Element;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  testId?: string;
}

/** A toolbar button: icon + label. In touch mode the stylesheet stacks them into a big tile. */
function ToolButton({ title, label, icon, active, disabled, onClick, testId }: ToolButtonProps) {
  return (
    <button
      className={`btn ghost sm model-tool ${active ? "active" : ""}`}
      title={title}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      {icon}
      <span className="model-tool-label">{label}</span>
    </button>
  );
}

const stroke = { stroke: "currentColor", strokeWidth: 1.8, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;

const ICONS = {
  folder: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M3 18V6h6l2 2h10v10z" {...stroke} />
    </svg>
  ),
  iso: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12L4 7.5M12 12v9" {...stroke} />
    </svg>
  ),
  upAxis: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M12 20V5M12 5l-3.5 3.5M12 5l3.5 3.5M5 20h14" {...stroke} />
    </svg>
  ),
  fit: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" {...stroke} />
      <rect x="9" y="9" width="6" height="6" {...stroke} />
    </svg>
  ),
  edges: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" {...stroke} />
      <path d="M12 12l8-4.5M12 12L4 7.5M12 12v9" {...stroke} strokeDasharray="2 2" />
    </svg>
  ),
  isolate: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M9 9h6v6H9z" {...stroke} />
      <path d="M4 4h3M4 4v3M20 4h-3M20 4v3M4 20h3M4 20v-3M20 20h-3M20 20v-3" {...stroke} />
    </svg>
  ),
  export: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M12 4v11M8 11l4 4 4-4" {...stroke} />
      <path d="M5 17v3h14v-3" {...stroke} />
    </svg>
  ),
  to2d: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M4 8l8-4 8 4-8 4z" {...stroke} />
      <path d="M12 12v4M9 16l3 3 3-3" {...stroke} />
    </svg>
  ),
  hide: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" {...stroke} />
      <path d="M4 4l16 16" {...stroke} />
    </svg>
  ),
  showAll: (
    <svg viewBox="0 0 24 24" width="18" height="18">
      <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" {...stroke} />
      <circle cx="12" cy="12" r="2.5" {...stroke} />
    </svg>
  ),
};

/** The parts a selection touches; free curves and points (F-06) belong to none, so they can't be hidden or isolated. */
const partsOf = (model: Model3D, refs: readonly SelRef[]): number[] => [...new Set(refs.map((r) => partOf(model, r)))].filter((p) => p !== NO_PART);

const viewAt = (preset: ViewPreset): THREE.Quaternion => uprightAt(anglesOf(viewDirection(preset).toArray()));

function ballOf(bounds: Model3D["bounds"]): Ball {
  const box = toBox3(bounds);
  return { center: box.getCenter(new THREE.Vector3()), radius: Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3) };
}

function visibleBounds(model: Model3D, hidden: Set<number>) {
  if (hidden.size === 0) return model.bounds;
  return boundsOfParts(model, model.parts.flatMap((_, i) => (hidden.has(i) ? [] : [i])));
}

function boundsOfParts(model: Model3D, parts: readonly number[]): Model3D["bounds"] {
  if (parts.length === 0) return model.bounds;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const i of parts) {
    const { bounds } = model.parts[i];
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], bounds.min[k]);
      max[k] = Math.max(max[k], bounds.max[k]);
    }
  }
  return { min, max };
}
