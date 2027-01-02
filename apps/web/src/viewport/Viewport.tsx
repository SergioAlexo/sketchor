import { getSimplifyTolerance, parseSimplifyTolerance, setSimplifyTolerance } from "../simplifySettings";
import { settingsFromHatch } from "../tools/hatchTool";
import { runDimEdit } from "../tools/dimEditCommands";
import { relieveSelection } from "../tools/CornerRelief";
import { t, useLocale } from "../i18n";
import { coreText } from "../i18n/coreText";
import { setPendingTable } from "../tools/tableTool";
import { dropBlockCommand, endBlockDrag, isBlockDrag } from "../blocks/blockDrag";
import { layerProp } from "../tools/tool";
import { useTextStyleUi } from "../textstyles/textStyleUi";
import { runAnnotationOrder, runDrawOrder } from "../tools/drawOrderCommands";
import { hatchesTinted } from "./hatchRender";
import { useEffect, useRef, useState } from "react";
import { runCommand as runPluginCommand } from "../plugins/host/registries";
import { isPalletDeck, isPalletProduct } from "../plugins/builtins/palletSceneInteraction";
import { autoConstrainSuppressed, withAutoConstraints } from "../tools/autoConstrain";
import type { BoxSelectMode, ClosedRegion, Command, Entity, EntityId, InsertEntity, LayoutRecord, Point, TextEntity, ViewportEntity } from "@sketchor/core";
import { applyFindings, scanSketch } from "../constraints/validate";
import {
  openSketchOf,
  sketchSurface,
  applyGrip,
  gripPointRef,
  arcSweep,
  applyGripMenuAction,
  boundsOf,
  gripMenuActions,
  gripMenuLabel,
  quickEditCommands,
  convertHandMadeDimensions,
  quickEditPoint,
  quickEditTarget,
  cannotDrive,
  dimEditValue,
  dimValueKind,
  drivingCheck,
  dimTextAt,
  layoutOf,
  onHatchFillReady,
  explodeTextCommands,
  partsListSpec,
  paramEnv,
  parseDimValue,
  withDimValue,
  PARAMS_TABLE,
  type DimensionEntity,
  drawOrderOf,
  currentTextStyleFields,
  autoscaleCommands,
  autoscaleFactor,
  fromAnnotated,
  getBlock,
  paramChoices,
  withParamValue,
  gripsOf,
  type Grip,
  explodeCommands,
  joinCommands,
  measureLabels,
  fieldUnitFor,
  withRepointedDimensions,
  simplifyPolylineCommands,
  bulgeToArc,
  dist,
  distToArc,
  kindHitDistance,
  distToSegment,
  polylineSegments,
  constraintAnchors,
  entityDofStates,
  entitiesInBox,
  entitiesCrossedByFence,
  entitiesInPolygon,
  editableAttributes,
  insertContents,
  attributeTable,
  attributeCsv,
  simplifyPath,
  selectSimilar,
  entityPoints,
  findClosedRegions,
  profileEnds,
  imageCorners,
  regionContainingPoint,
  resolveSelection,
  constraintEntityIds,
  layerOf,
  newEntityId,
  nextEntityName,
  polylineLength,
  entityLength,
  textCorners,
  linearDimension,
  newGroupId,
  wholeGroupSelected,
  modelToPaper,
  pointInViewport,
} from "@sketchor/core";
import {
  applyStraighten,
  beginBlockEdit,
  blockEditBackdrop,
  activeBlockEdit,
  saveBlockEdit,
  discardBlockEdit,
  bus,
  closeTab,
  computeStraightenTransform,
  doc,
  getSessionView,
  groupSelection,
  hiddenLayerSet,
  lockedLayerSet,
  selectableEntities,
  selectableShapes,
  shownEntity,
  measurementText,
  referenceEdgeAngleDeg,
  setSessionView,
  ungroupSelection,
  useApp,
} from "../state/store";
import { openDrawing, saveCurrent } from "../io/drawingFile";
import { downloadText } from "../blocks/download";
import { useDimStyleUi } from "../dimstyles/dimStyleUi";
import { matchesBinding, matchesModifier } from "../keybindings";
import { createWheelDoubleClick } from "../wheelDoubleClick";
import { printDrawing } from "../print/printDrawing";
import { factorFromMm, formatArea, formatLength } from "../units";
import { CONSTRAINT_GLYPH_OFFSET, CONSTRAINT_GLYPH_SIZE, render } from "./renderer";
import { CONSTRAINT_GLYPHS } from "../constraints/ConstraintPanel";
import { setImageDecodeCallback } from "./imageCache";
import { startGpuDrawing, useGpuDrawing } from "./gpu/gpuDrawing";
import { installHatchOffload } from "./hatchOffload";
import { isViewing, useViewMode } from "../viewer/viewMode";
import { measureAt, nextDistance, TOUCH_HIT_PX, TOUCH_SNAP_PX } from "../viewer/tapMeasure";
import { findSnap, snapMovingSelection, snapRotation, SNAP_PX, type Snap } from "./snapping";
import { acquireLine, acquirePoint, parallelTrack, trackAlignment, trackingAngles, type TrackLine } from "./objectTracking";
import { fitToBounds, gridStep, screenToWorld, viewTurnedTo, wheelZoomFactor, worldToScreen, zoomAt, type View } from "./view";
import { getTool, type Pick, type PointerGesture, type ToolContext } from "../tools";
import { copySelectionToClipboard, pasteFromClipboard } from "../io/clipboard";
import { dragHeldBack, DragSolver } from "../tools/dragSolve";
import { applyTracking, trackingIncrement, useTracking } from "../tools/tracking";
import { useSnapSettings } from "../tools/snapSettings";
import { parseTypedInput, resolveTypedInput, startsTypedInput } from "../tools/typedInput";
import { useAssistantUi } from "../assistant/assistantUi";
import { parseCommand, type AppCommandId } from "../tools/commandLine";
import { COMMAND_LINE_ACTIONS } from "../metrics/actions";
import { track } from "../metrics/metrics";
import { useExtrudeUi } from "../modelling/extrudeUi";
import { publishCanvasView } from "../modelling/cameraLink";
import { partEdges } from "../modelling/partEdges";
import { stageShowsPart, startExtrude, useSketchUi } from "../modelling/sketchUi";
import { partHasKeys, usePart } from "../modelling/partStore";
import { CommandBar, type CommandEcho } from "../tools/CommandBar";
import { QuickEditBox } from "../tools/QuickEditBox";
import { DimValueBox } from "../tools/DimValueBox";
import type { GripEditTarget, GripMenuTarget } from "../tools";
import { EndGripMenu, GripEditBox } from "../tools/EndGripMenu";
import { parseLength, parseSize } from "../tools/typedInput";
import { useTheme } from "../theme/themeStore";
import { useMTextUi } from "../mtext/mtextUi";
import { activeSurface, getActiveLayoutRecord, getSpaceState, inActiveSpace, saveLayoutView, savedLayoutView, setMspace, useSpaceState } from "../layouts/layoutState";
import { sheetRect, viewportFromModelView, viewportScreenView } from "./sheetRender";

const LONG_PRESS_MS = 500;

type Interaction =
  | { kind: "idle" }
  /** `tapAt`: view mode - where the press landed, until it moves far enough to be a drag. */
  | { kind: "pan"; lastX: number; lastY: number; tapAt?: Point }
  /** Two fingers down: pan by the midpoint, zoom by the spread. Framework tools keep their own half-drawn state meanwhile. */
  | { kind: "pinch" }
  /**
   * A press with a fence-capable framework tool (trim, T-16): released after
   * a drag it is the tool's fence stroke, released near where it started it
   * is the ordinary click the tool would have got on press (`click`).
   */
  | { kind: "tool-fence"; startScreen: Point; points: Point[]; click: Pick; snapPoint: Point };


/** The grip of a selected entity within reach of a screen point, nearest first. */
function findGrip(selection: EntityId[], screen: Point, view: View, touch: boolean): { entityId: EntityId; grip: Grip } | null {
  // Grips only show for small selections; a hundred selected entities would be a field of squares.
  if (selection.length === 0 || selection.length > 8) return null;
  const reach = touch ? GRIP_HIT_PX * 2 : GRIP_HIT_PX;
  let best: { entityId: EntityId; grip: Grip; d: number } | null = null;
  for (const id of selection) {
    const entity = doc.get(id);
    if (!entity) continue;
    for (const grip of gripsOf(entity)) {
      const d = dist(worldToScreen(view, grip.point), screen);
      if (d <= reach && (!best || d < best.d)) best = { entityId: id, grip, d };
    }
  }
  return best;
}

/** Fixed pixel offset above a selected group's bounding box where its rotate handle is drawn/hit-tested. */
const GROUP_HANDLE_OFFSET_PX = 26;
const GROUP_HANDLE_HIT_PX = 8;
/** How close (screen px) a click must be to a grip to grab it. */
const GRIP_HIT_PX = 7;

function groupHandleScreenPos(view: View, bb: { minX: number; maxX: number; maxY: number }): Point {
  const s = worldToScreen(view, { x: (bb.minX + bb.maxX) / 2, y: bb.maxY });
  return { x: s.x, y: s.y - GROUP_HANDLE_OFFSET_PX };
}

/** Every vertex of the selection — the anchors a snapped move/rotate can align. */
function selectionVertices(ids: EntityId[]): Point[] {
  const out: Point[] = [];
  for (const id of ids) {
    const entity = doc.get(id);
    if (!entity) continue;
    for (const p of entityPoints(entity)) out.push(p);
  }
  return out;
}

/** The "mouse.freeMove" modifier (Ctrl/⌘ by default, rebindable) held during a drag turns off position and angle snapping. */
function noSnap(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }): boolean {
  return matchesModifier(e, "mouse.freeMove");
}

/**
 * Flips the current selection's `construction` flag (Z-04 — independent of
 * `linetype` now; before Z-04 this toggled the single `dashed` field that
 * conflated the two). Text has no construction concept and is skipped. If
 * every eligible entity is already construction, this clears them all;
 * otherwise it sets them all.
 */
function toggleConstruction(): void {
  const { selection } = useApp.getState();
  const targets = selection
    .map((id) => doc.get(id))
    .filter((e): e is Exclude<Entity, TextEntity> => !!e && e.type !== "text");
  if (targets.length === 0) return;
  const allConstruction = targets.every((e) => e.construction === true);
  const commands: Command[] = targets.map((e) => {
    const entity = { ...e };
    if (allConstruction) delete entity.construction;
    else entity.construction = true;
    return { type: "update-entity", entity };
  });
  bus.execute(commands.length === 1 ? commands[0] : { type: "batch", commands });
}

/** Snap kinds that mean the cursor is on a real feature point — trackable, and never overridden. */
const FEATURE_SNAP_KINDS = new Set<Snap["kind"]>([
  "origin",
  "endpoint",
  "midpoint",
  "center",
  "quadrant",
  "intersection",
  "node",
  "perpendicular",
  "tangent",
  "apparent",
]);

/**
 * Window or crossing for a freehand loop, by the same rule a box uses: the
 * net direction of the drag. Ending right of where you started means
 * "only what I enclosed"; ending left means "anything I touched".
 */
function freeSelectMode(points: readonly Point[]): BoxSelectMode {
  if (points.length < 2) return "window";
  return points[points.length - 1].x >= points[0].x ? "window" : "crossing";
}

/** What a cycling popover row says: the entity's name if it has one, else its type. */
function entityLabel(entity: Entity): string {
  const layer = layerOf(entity);
  return `${entity.name ?? entity.type}${layer === "0" ? "" : ` · ${layer}`}`;
}

/** The viewport being edited through (MSPACE), kept in step with the component's ref for the module-level hit test. */
let activeMspaceVp: ViewportEntity | null = null;

function sheetBounds(layout: LayoutRecord): { minX: number; minY: number; maxX: number; maxY: number } {
  const r = sheetRect(layout);
  return { minX: r.x, minY: r.y, maxX: r.x + r.w, maxY: r.y + r.h };
}

function hitTest(view: View, world: Point): EntityId | null {
  return hitCandidates(view, world)[0] ?? null;
}

/**
 * Everything within the pick aperture of `world`, nearest first — the list
 * selection cycling walks. A plain hit test is just its first element.
 */
function hitCandidates(view: View, world: Point): EntityId[] {
  // MSPACE: only what shows through the entered window can be picked (model entities clipped away are invisible).
  if (activeMspaceVp && !pointInViewport(activeMspaceVp, modelToPaper(activeMspaceVp, world))) return [];
  const tol = 6 / view.scale;
  const found: { id: EntityId; d: number; order: number }[] = [];
  for (const e of selectableShapes()) {
    // Per-kind distance (kinds/builtin.ts): filled shapes are clickable anywhere inside.
    const d = kindHitDistance(e, world);
    if (d <= tol) found.push({ id: e.id, d, order: drawOrderOf(e) });
  }
  // Nearest first; ties (two entities exactly under the cursor) go to the one
  // painted higher (H-08), else keep document order.
  return found.sort((a, b) => a.d - b.d || b.order - a.order).map((f) => f.id);
}

/**
 * The topmost closed shape (a `closed` polyline or a circle) whose interior
 * contains `world` — the "click anywhere inside" target for the Fill tool.
 * Later entities win, matching paint order.
 */
function closedEntityAt(world: Point): Entity | null {
  let found: Entity | null = null;
  for (const e of selectableShapes()) {
    if (e.type === "circle") {
      if (dist(world, e.center) <= e.radius) found = e;
    } else if (e.type === "polyline" && e.closed && pointInPolygon(world, e.points)) {
      found = e;
    }
  }
  return found;
}

function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<View>({ scale: 2, ox: 0, oy: 0 });
  const interactionRef = useRef<Interaction>({ kind: "idle" });
  /**
   * Fingers currently on the canvas, by pointer id, in screen space. One
   * finger is the tool (a tap clicks, a drag drags — exactly like the left
   * mouse button); the moment a second finger lands the gesture becomes a
   * two-finger pan/pinch-zoom from any tool, and a half-drawn line survives
   * it the same way it survives a middle-drag pan.
   */
  const touchesRef = useRef<Map<number, Point>>(new Map());
  /** Two clicks of the wheel fit everything, from any tool. */
  const wheelClicksRef = useRef(createWheelDoubleClick());
  /** Last single-finger tap, for double-tap detection (dblclick is unreliable with touch-action: none). */
  const lastTapRef = useRef<{ at: number; screen: Point } | null>(null);
  /**
   * A finger that has landed but whose tool action hasn't run yet. A
   * two-finger gesture necessarily starts with one finger down, and the
   * tools act on pointerdown — so a pinch would first place a line vertex
   * or select something. The action is held back until the finger either
   * moves (a drag), lifts (a tap), or is joined by a second one (a pinch,
   * and the action is dropped).
   */
  const pendingTouchRef = useRef<React.PointerEvent | null>(null);
  const snapRef = useRef<Snap | null>(null);
  /** The ortho/polar guide to draw, when the last pointer move was projected onto one. */
  const trackingRayRef = useRef<{ from: Point; to: Point; angleDeg: number } | null>(null);
  /** Object snap tracking (T-20): feature points the cursor has hovered, newest first, and the guides in play. */
  const acquiredRef = useRef<Point[]>([]);
  const acquiredLinesRef = useRef<TrackLine[]>([]);
  const trackRaysRef = useRef<{ from: Point; to: Point; angleDeg: number }[]>([]);
  /** Last pointer position on the canvas, where the typed-coordinate box opens. */
  const lastScreenRef = useRef<Point | null>(null);
  const hoverRef = useRef<EntityId | null>(null);
  /** The typed-coordinate box (T-08), open while a framework tool waits for a point and the user has started typing. */
  const [typed, setTyped] = useState<{ text: string; screen: Point } | null>(null);
  // T-27: the hover menu of a polyline vertex grip.
  const [gripMenu, setGripMenuState] = useState<GripMenuTarget | null>(null);
  const gripMenuRef = useRef<GripMenuTarget | null>(null);
  const setGripMenu = (m: GripMenuTarget | null) => {
    const prev = gripMenuRef.current;
    if (prev === m || (prev && m && prev.entityId === m.entityId && prev.index === m.index)) return;
    gripMenuRef.current = m;
    setGripMenuState(m);
  };
  const [gripEdit, setGripEdit] = useState<GripEditTarget | null>(null);
  // T-08: the box that retypes the length/radius of what a draw tool just committed.
  const [quickEdit, setQuickEditState] = useState<{ id: EntityId; screen: Point } | null>(null);
  const quickEditRef = useRef<{ id: EntityId; screen: Point } | null>(null);
  const setQuickEdit = (q: { id: EntityId; screen: Point } | null) => {
    quickEditRef.current = q;
    setQuickEditState(q);
  };
  // D-02b: the double-click value editor on a dimension; `over` holds a value that would over-define the sketch while the box asks what to do.
  type DimEditState = { id: EntityId; screen: Point; over?: { message: string; value: number; expression?: string } };
  const [dimEdit, setDimEditState] = useState<DimEditState | null>(null);
  const dimEditRef = useRef<DimEditState | null>(null);
  const setDimEdit = (d: DimEditState | null) => {
    dimEditRef.current = d;
    setDimEditState(d);
  };
  /**
   * The relative zero (T-08, LibreCAD's): the last point any tool placed.
   * `@dx,dy` measures from the tool's own anchor while it has one, and
   * from here when it doesn't — which is what makes "start 20 right of
   * that corner" typeable.
   */
  const relativeZeroRef = useRef<Point | null>(null);
  const [commandEcho, setCommandEcho] = useState<CommandEcho[]>([]);
  /** The selection-cycling list, open after a repeat click found more than one entity under the cursor. */
  const [cycle, setCycle] = useState<{ screen: Point; ids: EntityId[]; index: number } | null>(null);
  const [palletMenu, setPalletMenu] = useState<Point | null>(null);
  const rightPressRef = useRef<Point | null>(null);
  const cycleRef = useRef<{ screen: Point; at: number; index: number; ids: EntityId[] } | null>(null);
  const closedRegionsRef = useRef<ClosedRegion[]>([]);
  const tool = useApp((s) => s.tool);
  const commandLine = useApp((s) => s.commandLine);
  const promptText = useApp((s) => s.prompt);
  const selection = useApp((s) => s.selection);
  const revision = useApp((s) => s.revision);
  const themeResolved = useTheme((s) => s.tokens);
  const layers = useApp((s) => s.layers);

  // The floating text editor: open while placing or editing a text entity.
  const [textEdit, setTextEdit] = useState<{
    screen: Point;
    world: Point;
    value: string;
    id: EntityId | null;
    rotation: number;
    height: number;
  } | null>(null);

  /**
   * L-03 MSPACE: while a viewport is entered, `viewRef` is its model view and the sheet stays fixed at `paperViewRef`,
   * so zooming/panning means changing the viewport's own scale and view centre. Called at the top of every redraw
   * (every view change ends in one); the change is committed to the document, debounced, as one undoable update.
   */
  const viewCentre = (): Point => ({ x: (canvasRef.current?.clientWidth ?? 0) / 2, y: (canvasRef.current?.clientHeight ?? 0) / 2 });
  const syncMspace = () => {
    const vp = mspaceVpRef.current;
    const paper = paperViewRef.current;
    if (!vp || !paper) {
      // A view remembered inside a twisted window (zoom previous) must not turn the sheet.
      if (viewRef.current.rot) viewRef.current = viewTurnedTo(viewRef.current, 0, viewCentre());
      return;
    }
    if (vp.locked) {
      viewRef.current = viewportScreenView(paper, vp);
      return;
    }
    // Zoom extents and the like frame the model straight; the window's own turn goes back on about the middle (L-07).
    if ((viewRef.current.rot ?? 0) !== (vp.twist ?? 0)) viewRef.current = viewTurnedTo(viewRef.current, vp.twist ?? 0, viewCentre());
    const next = viewportFromModelView(paper, viewRef.current, vp);
    if (Math.abs(next.scale - vp.scale) < 1e-12 * vp.scale && Math.abs(next.viewCenter.x - vp.viewCenter.x) < 1e-9 && Math.abs(next.viewCenter.y - vp.viewCenter.y) < 1e-9) return;
    mspaceVpRef.current = next;
    activeMspaceVp = next;
    if (mspaceTimerRef.current) clearTimeout(mspaceTimerRef.current);
    mspaceTimerRef.current = setTimeout(flushMspace, 350);
  };
  const flushMspace = () => {
    if (mspaceTimerRef.current) clearTimeout(mspaceTimerRef.current);
    mspaceTimerRef.current = null;
    const live = mspaceVpRef.current;
    const stored = live ? doc.get(live.id) : null;
    if (live && stored && stored.type === "viewport" && (stored.scale !== live.scale || stored.viewCenter.x !== live.viewCenter.x || stored.viewCenter.y !== live.viewCenter.y)) {
      bus.execute({ type: "update-entity", entity: { ...stored, scale: live.scale, viewCenter: live.viewCenter } });
    }
  };

  /**
   * At most one redraw per display frame for continuous input (wheel, pan,
   * pinch, hover). A wheel or trackpad sends far more events than a big
   * drawing can redraw, and a synchronous redraw per event queued them up:
   * the app fell further behind the longer you scrolled, until it seemed to
   * do nothing at all. The view itself still changes on every event.
   */
  const frameQueuedRef = useRef(false);
  const requestRedraw = () => {
    if (frameQueuedRef.current) return;
    frameQueuedRef.current = true;
    requestAnimationFrame(() => {
      frameQueuedRef.current = false;
      useApp.getState().setZoom(viewRef.current.scale);
      redraw();
    });
  };

  const redraw = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    syncMspace();
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const state = useApp.getState();
    // During a pan, draw the interaction it suspended — otherwise the rubber
    // band vanishes the moment you scroll to see where the line is going.
    const held = interactionRef.current;
    const interaction: Interaction = held.kind === "pan" || held.kind === "pinch" ? { kind: "idle" } : held;
    const snap = snapRef.current;

    const activeTool = getTool(state.tool);
    const preview: Entity[] = activeTool ? activeTool.preview(toolCtx, snap?.point ?? null) : [];
    // In the block editor the attribute definitions have no entity of their own: show each tag as text.
    for (const a of activeBlockEdit()?.attributeDefs ?? []) {
      preview.push({ id: `attdef:${a.tag}`, type: "text", at: a.at, text: `<${a.tag}>`, height: a.height, rotation: a.rotation });
    }

    const straightenPlan = state.tool === "straighten" ? computeStraightenTransform() : null;

    // A whole-group selection gets a dashed bbox + rotate handle (select tool only).
    const groupId = state.tool === "select" ? wholeGroupSelected(doc, state.selection) : null;
    const groupBounds = groupId
      ? boundsOf(state.selection.map((id) => doc.get(id)).flatMap((e) => (e ? (shownEntity(e) ?? []) : [])))
      : null;
    const overlay = activeTool?.overlay?.();
    const rotating = overlay?.rotating ?? null;
    const groupPivot = rotating
      ? rotating.pivot
      : groupBounds
        ? { x: (groupBounds.minX + groupBounds.maxX) / 2, y: (groupBounds.minY + groupBounds.maxY) / 2 }
        : null;

    const overPart = stageShowsPart();
    if (overPart) publishCanvasView(viewRef.current, w, h);
    render(ctx, w, h, viewRef.current, doc, {
      sketch: sketchSurface(openSketchOf(doc)),
      overPart,
      layout: getActiveLayoutRecord(),
      paperView: mspaceVpRef.current ? paperViewRef.current : null,
      mspaceViewport: mspaceVpRef.current,
      selection: new Set(state.selection),
      backdrop: blockEditBackdrop(),
      preview,
      snap: state.tool === "select" || (isViewing() && state.tool !== "measure") ? null : snap,
      trackingRay: activeTool && !activeTool.plain ? trackingRayRef.current : null,
      trackRays: activeTool && !activeTool.plain ? trackRaysRef.current : [],
      relativeZero: activeTool && !activeTool.plain ? relativeZeroRef.current : null,
      constraintGlyphs: constraintGlyphs(),
      dofStates: state.showDofColours ? entityDofStates(doc.solverConstraints(), bus.lastSolve) : undefined,
      acquiredPoints: activeTool && !activeTool.plain ? acquiredRef.current : [],
      moveOffset:
        overlay?.moveOffset ?? null,
      measurement: state.measurement,
      pinnedMeasurements: state.pinnedMeasurements,
      hiddenLayers: hiddenLayerSet(),
      lockedLayers: lockedLayerSet(),
      referenceEdgeId: state.tool === "straighten" || state.tool === "measure" ? state.referenceEdgeId : null,
      hoverId: state.tool === "measure" ? hoverRef.current : null,
      transformPreview: rotating
        ? { ids: new Set(rotating.ids), pivot: rotating.pivot, rotation: rotating.rotation }
        : straightenPlan
          ? { ...straightenPlan, ids: new Set(straightenPlan.ids) }
          : null,
      healMarkers: state.healIssues.map((i) => i.location),
      duplicateMarkers: state.duplicateIssues.map((i) => i.location),
      crossingMarkers: state.crossingIssues.map((i) => i.location),
      pluginMarkers: Object.values(state.pluginHighlights)
        .filter((h) => h.sessionId === state.activeSessionId)
        .flatMap((h) => h.marks),
      groupHandle: groupBounds && groupPivot ? { bounds: groupBounds, pivot: groupPivot } : null,
      gripPreview: overlay?.gripPreview ?? [],
      proposal: useAssistantUi.getState().proposals[state.activeSessionId],
      profileEnds: state.showConnectivityHint ? profileEnds(doc.all().filter(inActiveSpace), doc.constraints()).filter((end) => end.status !== "tied") : null,
      closedRegions: state.showClosedRegions ? closedRegionsRef.current.map((r) => r.points) : [],
      fmtLength: (n: number) => formatLength(n, state.displayUnit),
      fmtArea: (n: number) => formatArea(n, state.displayUnit),
      freeSelect:
        overlay?.freeSelect ??
        (interaction.kind === "tool-fence" && interaction.points.length > 1
          ? { points: interaction.points, kind: "fence" as const, mode: "crossing" as BoxSelectMode }
          : null),
      boxSelect: overlay?.boxSelect ?? null,
    });
    const support = overlay?.palletSupportId ? doc.get(overlay.palletSupportId) : undefined;
    const supportBounds = support && boundsOf([support]);
    if (supportBounds) {
      const a = worldToScreen(viewRef.current, { x: supportBounds.minX, y: supportBounds.maxY });
      const b = worldToScreen(viewRef.current, { x: supportBounds.maxX, y: supportBounds.minY });
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.strokeStyle = "#19a989";
      ctx.lineWidth = 3;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(a.x - 3, a.y - 3, b.x - a.x + 6, b.y - a.y + 6);
      ctx.restore();
    }
    useApp.getState().setHatchTinted(hatchesTinted());
  };

  /** T-08: a line, circle, arc, rectangle or polyline just committed by its own draw tool gets the quick-edit box beside it. */
  const offerQuickEdit = (commands: Command[]) => {
    const tool = useApp.getState().tool;
    if (tool !== "line" && tool !== "circle" && tool !== "arc" && tool !== "rectangle" && tool !== "polyline") return;
    if (commands.length !== 1 || commands[0].type !== "add-entity") return;
    const entity = doc.get(commands[0].entity.id);
    if (!entity || !quickEditTarget(entity)) return;
    const at = quickEditPoint(entity);
    if (at) setQuickEdit({ id: entity.id, screen: worldToScreen(viewRef.current, at) });
  };

  /** Applies a typed quick-edit value: one undo step; in sketch mode it also leaves a driving dimension. */
  const applyQuickEditText = (text: string): boolean => {
    const q = quickEditRef.current;
    const entity = q ? doc.get(q.id) : undefined;
    const app = useApp.getState();
    if (!q || !entity) return false;
    const value = quickEditTarget(entity)?.kind === "size" ? parseSize(text, app.displayUnit) : parseLength(text, app.displayUnit);
    if (value === null) return false;
    const keep = app.tool === "rectangle" ? getTool("rectangle")?.quickEditKeep?.() : null;
    const commands = quickEditCommands(entity, value, { driving: app.drawingMode === "sketch", layer: app.activeLayer, ...(keep ? { keep } : {}) });
    if (commands.length === 0) return false;
    bus.execute(commands.length === 1 ? commands[0] : { type: "batch", commands });
    // The line tool chains from its last end, which just moved: end the chain rather than continue from a stale point.
    getTool(app.tool)?.cancel(toolCtx);
    setQuickEdit(null);
    syncPrompt();
    redraw();
    return true;
  };

  /** D-02b: opens the value editor on a dimension, beside its text. */
  const openDimEdit = (dim: DimensionEntity) => {
    const at = dimTextAt(layoutOf(dim)) ?? dim.defPoints[dim.defPoints.length - 1];
    if (at) setDimEdit({ id: dim.id, screen: worldToScreen(viewRef.current, at) });
  };

  /** Applies a typed dimension value: driving and moving the geometry, or — when it would over-define the sketch — asks first. Returns an error message, or null. */
  const applyDimEditText = (text: string): string | null => {
    const d = dimEditRef.current;
    const dim = d ? doc.get(d.id) : undefined;
    if (!d || !dim || dim.type !== "dimension") return t("dimvalue.gone");
    const lookup = (id: EntityId) => doc.get(id);
    const why = cannotDrive(dim, lookup);
    if (why) return coreText(why);
    const unit = useApp.getState().displayUnit;
    const parsed = parseDimValue(text, dimValueKind(dim), paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
    if (!parsed.ok) return coreText(parsed.error);
    const check = drivingCheck(dim, parsed.value, doc.all(), doc.solverConstraints());
    if (!check.ok) {
      if (check.reason === "cannot") return coreText(check.message);
      setDimEdit({ ...d, over: { message: check.message, value: parsed.value, expression: parsed.expression } });
      return null;
    }
    finishDimEdit(dim, parsed.value, parsed.expression, true);
    return null;
  };

  /** SK-01: whether the first size typed into this drawing scales all of it. */
  const scalesWholeSketch = (): boolean => useApp.getState().drawingMode === "sketch" && doc.settings.autoscale !== false;

  const finishDimEdit = (dim: DimensionEntity, value: number, expression: string | undefined, driving: boolean) => {
    // SK-01: in Sketch mode the first real size scales the whole sketch in proportion (`autoscale off` turns it off).
    const scaled = driving && scalesWholeSketch() ? autoscaleCommands(doc, dim.id, value, expression) : null;
    bus.execute(scaled ?? { type: "update-entity", entity: withDimValue(dim, value, expression, (id) => doc.get(id), driving) });
    setDimEdit(null);
    redraw();
  };

  /** What a framework tool may touch (see ../tools/tool.ts). Stable for the component's life. */
  const toolCtxRef = useRef<ToolContext | null>(null);
  if (!toolCtxRef.current) {
    toolCtxRef.current = {
      doc,
      execute: (command) => {
        bus.execute(withAutoConstraints(command, doc));
        offerQuickEdit([command]);
      },
      commit: (commands) => {
        if (commands.length === 1) bus.execute(withAutoConstraints(commands[0], doc));
        else if (commands.length > 1) bus.execute(withAutoConstraints({ type: "batch", commands }, doc));
        offerQuickEdit(commands);
      },
      activeLayer: () => useApp.getState().activeLayer,
      drawingMode: () => useApp.getState().drawingMode,
      redraw: () => redraw(),
      setTool: (id) => useApp.getState().setTool(id),
      selection: () => useApp.getState().selection,
      setSelection: (ids) => useApp.getState().setSelection(ids),
      hitTest: (world) => {
        const hit = hitTest(viewRef.current, world);
        return hit ? resolveSelection(doc, hit, useApp.getState().enteredGroupId) : [];
      },
      hitEntity: (world) => hitTest(viewRef.current, world),
      select: {
        view: () => viewRef.current,
        setGripMenu: (m) => setGripMenu(m),
        setGripEdit: (edit) => setGripEdit(edit),
        glyphAt: (screen) => glyphAt(screen),
        cyclingHit: (world, screen) => cyclingHit(viewRef.current, world, screen),
        gripPreview: (entity, grip, target) => gripPreviewFor(entity, grip, target),
        executeRaw: (command) => bus.execute(command),
      },
      closedRegionAt: (world) => regionContainingPoint(closedRegionsRef.current, world),
      setHoverEntity: (id) => {
        hoverRef.current = id;
      },
      editText: (existing, world) => {
        if (existing) openTextEditor(existing);
        else setTextEdit({ screen: worldToScreen(viewRef.current, world), world, value: "", id: null, rotation: 0, height: useApp.getState().textHeight });
      },
      displayUnit: () => useApp.getState().displayUnit,
      zoomTo: (minX, minY, maxX, maxY) => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        rememberView();
        viewRef.current = fitToBounds({ minX, minY, maxX, maxY }, canvas.clientWidth, canvas.clientHeight, 0.02);
        useApp.getState().setZoom(viewRef.current.scale);
        redraw();
      },
    };
  }
  const toolCtx = toolCtxRef.current;

  /** Pushes the active tool's prompt to the status bar. */
  const syncPrompt = () => {
    const app = useApp.getState();
    const t = getTool(app.tool);
    app.setPrompt(t ? t.prompt(toolCtx) : "");
  };

  /**
   * Resolves a cursor position into what a tool receives, in the order
   * AutoCAD uses: the object snap the cursor actually touched wins; else
   * ortho/polar from the tool's anchor; else an alignment with a feature
   * point the cursor hovered earlier (object snap tracking, T-20). Also
   * records the guides for the renderer, and acquires the hovered point.
   */
  const resolvePick = (world: Point, shiftKey: boolean): { snap: Snap; ray: typeof trackingRayRef.current } => {
    const view = viewRef.current;
    const app = useApp.getState();
    const t = getTool(app.tool);
    const raw = findSnap(doc, view, world, { anchor: t?.anchor() ?? null, settings: useSnapSettings.getState().settings, entityFilter: inActiveSpace, shapeOf: shownEntity, extra: partEdges() });
    const tracking = useTracking.getState();
    // Hovering a feature point makes it trackable, as in AutoCAD — no
    // separate gesture, and the acquired list is short enough to stay
    // predictable.
    if (tracking.otrack && FEATURE_SNAP_KINDS.has(raw.kind)) {
      acquiredRef.current = acquirePoint(acquiredRef.current, raw.point);
    }
    // T-21: hovering a straight piece acquires it for a parallel snap.
    if (tracking.otrack && raw.kind === "on-line" && raw.refLine) acquiredLinesRef.current = acquireLine(acquiredLinesRef.current, raw.refLine);
    trackRaysRef.current = [];
    if (!t || t.plain) return { snap: raw, ray: null };
    const increment = trackingIncrement(tracking, shiftKey);
    const tracked = applyTracking(t.anchor(), world, raw, increment);
    if (tracked.ray) {
      return {
        snap: { point: tracked.point, kind: "tracking" },
        ray: { from: tracked.ray.from, to: tracked.point, angleDeg: tracked.ray.angleDeg },
      };
    }
    if (tracking.otrack && !FEATURE_SNAP_KINDS.has(raw.kind) && useSnapSettings.getState().settings.parallel) {
      const par = parallelTrack(world, t.anchor(), acquiredLinesRef.current, SNAP_PX / view.scale);
      if (par) {
        trackRaysRef.current = [{ from: par.ray.from, to: par.point, angleDeg: par.ray.angleDeg }];
        return { snap: { point: par.point, kind: "parallel" }, ray: null };
      }
    }
    if (tracking.otrack && !FEATURE_SNAP_KINDS.has(raw.kind)) {
      const hit = trackAlignment(world, acquiredRef.current, trackingAngles(increment), SNAP_PX / view.scale);
      if (hit) {
        trackRaysRef.current = hit.rays.map((r) => ({ from: r.from, to: hit.point, angleDeg: r.angleDeg }));
        return { snap: { point: hit.point, kind: "tracking" }, ray: null };
      }
    }
    return { snap: raw, ray: null };
  };

  /**
   * Every constraint mark currently on screen, with the world point it
   * hangs off. Built once per render and reused by the hit test, so a
   * click and the picture can't disagree about where a glyph is.
   */
  const constraintGlyphs = (): { id: string; at: Point; glyph: string; state: "normal" | "conflict" | "highlight" }[] => {
    const app = useApp.getState();
    if (!app.showConstraintGlyphs) return [];
    const conflicts = new Set(bus.lastSolve?.conflicts ?? []);
    const lookup = (id: EntityId) => doc.get(id);
    const out: { id: string; at: Point; glyph: string; state: "normal" | "conflict" | "highlight" }[] = [];
    for (const c of doc.constraints()) {
      if (c.hidden) continue;
      const state = conflicts.has(c.id) ? "conflict" : app.highlightedConstraint === c.id ? "highlight" : "normal";
      for (const at of constraintAnchors(lookup, c)) out.push({ id: c.id, at, glyph: CONSTRAINT_GLYPHS[c.type], state });
    }
    return out;
  };

  /** The constraint whose glyph is under a screen point, if any. */
  const glyphAt = (screen: Point): string | null => {
    const view = viewRef.current;
    const reach = CONSTRAINT_GLYPH_SIZE / 2 + 2;
    for (const g of constraintGlyphs()) {
      const p = worldToScreen(view, g.at);
      const dx = screen.x - (p.x + CONSTRAINT_GLYPH_OFFSET.x);
      const dy = screen.y - (p.y + CONSTRAINT_GLYPH_OFFSET.y);
      if (Math.abs(dx) <= reach && Math.abs(dy) <= reach) return g.id;
    }
    return null;
  };

  /**
   * What a grip drag would commit. On an unconstrained drawing that is
   * simply the entity with its grip moved. Once the sketch has
   * constraints and the grip names a point the solver understands, the
   * cursor's pull goes through the solver instead, so everything tied to
   * that point comes along — the drag-solve that makes a constrained
   * sketch feel alive rather than stuck (roadmap T-40).
   */
  const dragSolverRef = useRef(new DragSolver());
  const gripPreviewFor = (entity: Entity, grip: Grip, target: Point): Entity[] => {
    // D-08: the grip was grabbed on the entity as drawn; the edit goes back to its stored paper size.
    const shown = shownEntity(entity) ?? entity;
    const plain = [fromAnnotated(applyGrip(shown, grip, target), entity, shown)];
    if (doc.constraints().length === 0) return plain;
    const ref = gripPointRef(entity, grip);
    if (!ref) return plain;
    const solved = dragSolverRef.current.solve(grip, { ref, to: target }, (options) => bus.solveSilently(options));
    if (dragSolverRef.current.isHeldBack(grip)) useApp.getState().setPrompt(dragHeldBack());
    return solved && solved.updates.length > 0 ? solved.updates : plain;
  };

  /**
   * Commits a typed string to the active tool: the tool's own reading of it
   * first (an angle for rotate, a factor for scale), else a coordinate
   * relative to its anchor — or to the relative zero when it has none.
   * Shared by the floating coordinate box and the command line.
   */
  const commitTypedText = (text: string): boolean => {
    const app = useApp.getState();
    const t = getTool(app.tool);
    if (!t) return false;
    if (t.typed?.(toolCtx, text)) {
      syncPrompt();
      redraw();
      return true;
    }
    const parsed = parseTypedInput(text, app.displayUnit);
    const cursor = lastScreenRef.current ? screenToWorld(viewRef.current, lastScreenRef.current) : null;
    const point = parsed ? resolveTypedInput(parsed, t.anchor() ?? relativeZeroRef.current, cursor) : null;
    if (!point) return false;
    t.pick(toolCtx, { point, world: point, snap: null, shiftKey: false, ctrlKey: false, altKey: false });
    relativeZeroRef.current = point;
    syncPrompt();
    redraw();
    return true;
  };

  const pickFrom = (e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }, world: Point, snap: Snap): Pick => {
    autoConstrainSuppressed.value = e.ctrlKey || e.metaKey; // T-43: Ctrl suppresses inference for this click
    return {
      point: snap.point,
      world,
      snap,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey || e.metaKey,
      altKey: e.altKey,
    };
  };

  // UX-01: the prompt is pushed text, so a language switch pushes it again.
  const locale = useLocale((s) => s.locale);
  useEffect(() => {
    syncPrompt();
    redraw(); // measurement labels are painted on the canvas
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  // Switching tools drops the previous tool's half-finished sequence and
  // shows the new one's prompt.
  const prevToolRef = useRef(tool);
  useEffect(() => {
    if (prevToolRef.current !== tool) {
      getTool(prevToolRef.current)?.cancel(toolCtx);
      prevToolRef.current = tool;
      setTyped(null);
      setQuickEdit(null);
      setDimEdit(null);
    }
    trackingRayRef.current = null;
    trackRaysRef.current = [];
    acquiredRef.current = [];
    acquiredLinesRef.current = [];
    syncPrompt();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  // Initial placement of the origin + resize handling
  useEffect(() => {
    const canvas = canvasRef.current!;
    viewRef.current.ox = canvas.clientWidth * 0.25;
    viewRef.current.oy = canvas.clientHeight * 0.75;
    useApp.getState().setZoom(viewRef.current.scale);
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    redraw();
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Image entities decode asynchronously (drawEntity can't await); redraw
  // once a decode finishes so the placeholder box is replaced by the picture.
  useEffect(() => {
    setImageDecodeCallback(redraw);
    // H-02: a hatch fill generated in the worker repaints when it lands.
    installHatchOffload();
    const offHatch = onHatchFillReady(requestRedraw);
    // The experimental GPU layer: repaint when it is ready, and again on the canvas if it is lost.
    startGpuDrawing();
    const offGpu = useGpuDrawing.subscribe((now, before) => {
      if (now.layer !== before.layer) requestRedraw();
    });
    return () => {
      offGpu();
      setImageDecodeCallback(null);
      offHatch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeSessionId = useApp((s) => s.activeSessionId);
  const prevSessionIdRef = useRef(activeSessionId);
  /** L-02: the space the canvas view currently belongs to, so a Model/Layout switch can save and restore pan/zoom per space. */
  const spaceViewRef = useRef<{ session: string; layout: string | null }>({ session: activeSessionId, layout: null });
  /** MSPACE (L-03): the sheet's fixed view and the live state of the entered viewport; see syncMspace. */
  const paperViewRef = useRef<View | null>(null);
  const mspaceVpRef = useRef<ViewportEntity | null>(null);
  const mspaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sheetView = (layout: string, canvas: HTMLCanvasElement): View => {
    const rec = getActiveLayoutRecord();
    return fitToBounds(rec && rec.name === layout ? sheetBounds(rec) : { minX: 0, minY: 0, maxX: 297, maxY: 210 }, canvas.clientWidth, canvas.clientHeight, 0.12);
  };

  // Switching tabs: save the outgoing tab's pan/zoom, restore (or default) the incoming one's.
  useEffect(() => {
    const prevId = prevSessionIdRef.current;
    if (prevId === activeSessionId) return;
    const outgoingView = paperViewRef.current ?? viewRef.current; // in MSPACE viewRef is the model view; the sheet's is what to keep
    if (spaceViewRef.current.layout) saveLayoutView(prevId, spaceViewRef.current.layout, outgoingView);
    else setSessionView(prevId, viewRef.current);
    prevSessionIdRef.current = activeSessionId;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const incomingLayout = getSpaceState().layout;
    spaceViewRef.current = { session: activeSessionId, layout: incomingLayout };
    const saved = incomingLayout ? (savedLayoutView(activeSessionId, incomingLayout) ?? sheetView(incomingLayout, canvas)) : getSessionView(activeSessionId);
    viewRef.current = saved ?? {
      scale: 2,
      ox: canvas.clientWidth * 0.25,
      oy: canvas.clientHeight * 0.75,
    };
    useApp.getState().setZoom(viewRef.current.scale);
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  // Entering / leaving a viewport's model space (declared before the layout switch below so a layout change restores the sheet view first).
  const mspaceId = useSpaceState().mspace;
  useEffect(() => {
    if (mspaceId) {
      const vp = doc.get(mspaceId);
      if (!vp || vp.type !== "viewport") {
        setMspace(null);
        return;
      }
      paperViewRef.current = { ...viewRef.current };
      mspaceVpRef.current = vp;
      activeMspaceVp = vp;
      viewRef.current = viewportScreenView(paperViewRef.current, vp);
      useApp.getState().setZoom(viewRef.current.scale);
      redraw();
    }
    return () => {
      if (!mspaceVpRef.current) return;
      flushMspace();
      if (paperViewRef.current) viewRef.current = paperViewRef.current;
      paperViewRef.current = null;
      mspaceVpRef.current = null;
      activeMspaceVp = null;
      useApp.getState().setZoom(viewRef.current.scale);
      redraw();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mspaceId]);

  // The entered viewport changed in the document by someone else (scale dropdown, undo, properties panel): follow it.
  useEffect(() => {
    const live = mspaceVpRef.current;
    const paper = paperViewRef.current;
    if (!live || !paper || mspaceTimerRef.current) return;
    const stored = doc.get(live.id);
    if (!stored || stored.type !== "viewport") return;
    if (stored.scale !== live.scale || stored.viewCenter.x !== live.viewCenter.x || stored.viewCenter.y !== live.viewCenter.y || stored.twist !== live.twist || stored.locked !== live.locked) {
      mspaceVpRef.current = stored;
      activeMspaceVp = stored;
      viewRef.current = viewportScreenView(paper, stored);
      useApp.getState().setZoom(viewRef.current.scale);
      redraw();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  // Model <-> layout switch inside one tab: park this space's pan/zoom, restore (or frame the sheet for) the other.
  const layoutNow = useSpaceState().layout;
  useEffect(() => {
    const last = spaceViewRef.current;
    if (last.session !== activeSessionId) return; // a tab switch, handled above
    if (last.layout === layoutNow) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (last.layout) saveLayoutView(activeSessionId, last.layout, viewRef.current);
    else setSessionView(activeSessionId, viewRef.current);
    spaceViewRef.current = { session: activeSessionId, layout: layoutNow };
    viewRef.current = layoutNow
      ? (savedLayoutView(activeSessionId, layoutNow) ?? sheetView(layoutNow, canvas))
      : (getSessionView(activeSessionId) ?? { scale: 2, ox: canvas.clientWidth * 0.25, oy: canvas.clientHeight * 0.75 });
    useApp.getState().setZoom(viewRef.current.scale);
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutNow, activeSessionId]);

  const viewing = useViewMode((s) => s.enabled);
  const measurement = useApp((s) => s.measurement);
  const pinnedMeasurements = useApp((s) => s.pinnedMeasurements);
  const referenceEdgeId = useApp((s) => s.referenceEdgeId);
  const straightenAxis = useApp((s) => s.straightenAxis);
  const straightenPivot = useApp((s) => s.straightenPivot);
  const healIssues = useApp((s) => s.healIssues);
  const duplicateIssues = useApp((s) => s.duplicateIssues);
  const crossingIssues = useApp((s) => s.crossingIssues);
  const pluginHighlights = useApp((s) => s.pluginHighlights);
  const healFocus = useApp((s) => s.healFocus);
  const showConnectivityHint = useApp((s) => s.showConnectivityHint);
  const showClosedRegions = useApp((s) => s.showClosedRegions);
  const showSplineCvs = useApp((s) => s.showSplineCvs);
  const spaceState = useSpaceState();
  const proposals = useAssistantUi((s) => s.proposals);
  const sketchVersion = useSketchUi((s) => s.version);
  const extruding = useExtrudeUi((s) => s.open);
  const sketchFrames = usePart((s) => s.parts[activeSessionId]?.frames);
  const hasPart = usePart((s) => !!s.parts[activeSessionId]?.model);
  // Another sketch lies elsewhere in space: show all of it.
  const shownSketch = useRef(openSketchOf(doc));
  useEffect(() => {
    const now = openSketchOf(doc);
    if (stageShowsPart() && shownSketch.current !== now) {
      // A new sketch on a face gets its place from the next rebuild.
      if (hasPart && !partEdges.box()) return;
      fitView();
    }
    shownSketch.current = now;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketchVersion, sketchFrames]);

  // Closed-loop detection only needs to rerun when the document changes, not
  // on every redraw (pan/zoom/selection) — cached here. Computed regardless
  // of the display toggle, since the measure tool's area-click also needs
  // it even when the highlight fill itself is turned off.
  useEffect(() => {
    closedRegionsRef.current = findClosedRegions(doc.all().filter(inActiveSpace));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, spaceState.layout, spaceState.mspace]);

  // Redraw when document, selection, tool, measurement, layers, the straighten pick, heal findings, or the theme change
  useEffect(redraw, [
    revision,
    selection,
    tool,
    measurement,
    pinnedMeasurements,
    layers,
    referenceEdgeId,
    straightenAxis,
    straightenPivot,
    healIssues,
    duplicateIssues,
    crossingIssues,
    pluginHighlights,
    showConnectivityHint,
    showClosedRegions,
    showSplineCvs,
    themeResolved,
    spaceState,
    proposals,
    sketchVersion,
    extruding,
  ]);

  // Diagnostics panel row click: frame that finding.
  useEffect(() => {
    if (!healFocus) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const margin = 15;
    viewRef.current = fitToBounds(
      {
        minX: healFocus.x - margin,
        minY: healFocus.y - margin,
        maxX: healFocus.x + margin,
        maxY: healFocus.y + margin,
      },
      canvas.clientWidth,
      canvas.clientHeight,
      0.3,
    );
    useApp.getState().setZoom(viewRef.current.scale);
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [healFocus]);

  const duplicateFocus = useApp((s) => s.duplicateFocus);
  // Duplicates panel row click: frame that finding.
  useEffect(() => {
    if (!duplicateFocus) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const margin = 15;
    viewRef.current = fitToBounds(
      {
        minX: duplicateFocus.x - margin,
        minY: duplicateFocus.y - margin,
        maxX: duplicateFocus.x + margin,
        maxY: duplicateFocus.y + margin,
      },
      canvas.clientWidth,
      canvas.clientHeight,
      0.3,
    );
    useApp.getState().setZoom(viewRef.current.scale);
    redraw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duplicateFocus]);

  /** Views before each zoom-extents / zoom-window, for "zoom previous" (T-29). */
  const viewHistoryRef = useRef<View[]>([]);
  const rememberView = () => {
    const h = viewHistoryRef.current;
    h.push({ ...viewRef.current });
    if (h.length > 20) h.shift();
  };
  const zoomPrevious = () => {
    const prev = viewHistoryRef.current.pop();
    if (!prev) return;
    viewRef.current = prev;
    useApp.getState().setZoom(prev.scale);
    redraw();
  };

  /** Zoom-extents: frames `ids` if given and non-empty, else every visible entity. */
  const fitView = (ids?: EntityId[]) => {
    const canvas = canvasRef.current;
    // A canvas with no size would "fit" at the smallest zoom and lose the drawing.
    if (!canvas || canvas.clientWidth < 1 || canvas.clientHeight < 1) return;
    const hidden = hiddenLayerSet();
    const visible = doc.all().filter((e) => !hidden.has(layerOf(e)) && inActiveSpace(e));
    const targets = ids && ids.length ? visible.filter((e) => ids.includes(e.id)) : visible;
    const window = mspaceVpRef.current;
    const paper = paperViewRef.current;
    const sheet = window ? null : getActiveLayoutRecord();
    // In a layout "zoom extents" frames the sheet, as in AutoCAD; inside an entered viewport, the model in its window.
    let bb = sheet && !(ids && ids.length) ? sheetBounds(sheet) : boundsOf(targets.flatMap((e) => shownEntity(e) ?? []));
    // MD-04d: all there is to see in a sketch includes the part behind it.
    const behind = !sheet && !window && !ids?.length ? partEdges.box() : null;
    if (behind) bb = bb ? { minX: Math.min(bb.minX, behind.minX), minY: Math.min(bb.minY, behind.minY), maxX: Math.max(bb.maxX, behind.maxX), maxY: Math.max(bb.maxY, behind.maxY) } : behind;
    if (!bb) return;
    rememberView();
    if (window && paper) {
      const w = window.width * paper.scale;
      const h = window.height * paper.scale;
      const c = worldToScreen(paper, window.center);
      const fit = fitToBounds(bb, w, h);
      viewRef.current = viewTurnedTo({ ...fit, ox: fit.ox + c.x - w / 2, oy: fit.oy + c.y - h / 2 }, window.twist ?? 0, c);
    } else viewRef.current = fitToBounds(bb, canvas.clientWidth, canvas.clientHeight);
    useApp.getState().setZoom(viewRef.current.scale);
    redraw();
  };

  const fitRequestId = useApp((s) => s.fitRequestId);
  const firstFitRequestRef = useRef(true);
  // Opening a file (importDxfText/importEntities) bumps fitRequestId so the
  // newly-loaded part fills the viewport instead of sitting at whatever pan/zoom was left over.
  useEffect(() => {
    if (firstFitRequestRef.current) {
      firstFitRequestRef.current = false;
      return;
    }
    fitView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequestId]);

  // Keyboard: tools, undo/redo, delete, escape. Most bindings are rebindable
  // (see keybindings.ts) via matchesBinding(); a few stay hard-coded because
  // they're mode-dependent rather than a single command — Escape, Delete/
  // Backspace-to-delete-selection, and the in-progress-polyline keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
      const app = useApp.getState();
      if (isViewing()) {
        // No editing key may reach the drawing from here (a tablet can have a keyboard).
        if (e.key === "Escape") app.setMeasurement(null);
        return;
      }
      // The 3D view beside the drawing was clicked last: plain keys are its own; undo, save and the like go on working.
      if (partHasKeys() && (!(e.ctrlKey || e.metaKey) || /^[axcvdg]$/i.test(e.key))) return;
      if (e.key === "F2" && quickEditRef.current) {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('[data-testid="quick-edit"] input')?.focus();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && app.tool === "measure" && app.measurement) {
        e.preventDefault();
        void navigator.clipboard.writeText(measurementText(app.measurement, app.displayUnit, referenceEdgeAngleDeg()));
      } else if (matchesBinding(e, "file.save")) {
        e.preventDefault();
        void saveCurrent();
      } else if (matchesBinding(e, "file.open")) {
        e.preventDefault();
        void openDrawing();
      } else if (matchesBinding(e, "file.print")) {
        e.preventDefault();
        printDrawing();
      } else if (matchesBinding(e, "file.closeTab")) {
        // Desktop only in practice: browsers reserve Ctrl+W to close their own
        // tab and won't let a page preventDefault it.
        e.preventDefault();
        closeTab(useApp.getState().activeSessionId);
      } else if (matchesBinding(e, "edit.undo")) {
        bus.undo();
        e.preventDefault();
      } else if (matchesBinding(e, "edit.redo")) {
        bus.redo();
        e.preventDefault();
      } else if (matchesBinding(e, "edit.copy") || matchesBinding(e, "edit.cut")) {
        if (app.selection.length > 0) {
          e.preventDefault();
          void copySelectionToClipboard(app.selection, matchesBinding(e, "edit.cut"));
        }
      } else if (matchesBinding(e, "edit.paste") || matchesBinding(e, "edit.pasteInPlace")) {
        e.preventDefault();
        const inPlace = matchesBinding(e, "edit.pasteInPlace");
        const at = !inPlace && lastScreenRef.current ? (snapRef.current?.point ?? screenToWorld(viewRef.current, lastScreenRef.current)) : null;
        void pasteFromClipboard(at).then((ids) => {
          if (ids.length > 0) {
            app.setSelection(ids);
            app.setTool("select");
          }
        });
      } else if (matchesBinding(e, "edit.extrude")) {
        e.preventDefault();
        startExtrude();
      } else if (matchesBinding(e, "edit.duplicate")) {
        if (app.selection.length > 0) {
          e.preventDefault();
          const step = gridStep(viewRef.current.scale);
          void copySelectionToClipboard(app.selection, false, { internalOnly: true }).then(() =>
            pasteFromClipboard(null, { x: step, y: step }).then((ids) => {
              if (ids.length > 0) app.setSelection(ids);
            }),
          );
        }
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") && app.selection.length > 0 && !getTool(app.tool)?.busy()) {
        e.preventDefault();
        const step = gridStep(viewRef.current.scale) * (e.shiftKey ? 10 : 1);
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowDown" ? -step : e.key === "ArrowUp" ? step : 0;
        bus.execute({ type: "move-entities", ids: app.selection, dx, dy });
      } else if (matchesBinding(e, "view.ortho")) {
        e.preventDefault();
        useTracking.getState().toggleOrtho();
      } else if (matchesBinding(e, "view.polar")) {
        e.preventDefault();
        useTracking.getState().togglePolar();
      } else if (matchesBinding(e, "view.commandLine")) {
        e.preventDefault();
        app.toggleCommandLine();
      } else if (matchesBinding(e, "edit.relativeZero")) {
        e.preventDefault();
        runAppCommand("relativeZero");
      } else if (matchesBinding(e, "view.otrack")) {
        e.preventDefault();
        useTracking.getState().toggleOtrack();
        acquiredRef.current = [];
    acquiredLinesRef.current = [];
      } else if (getTool(app.tool)?.key?.(toolCtx, e)) {
        // The active tool's own keys (finish/close a polyline, arc modes, ...) come before the global ones.
        e.preventDefault();
        syncPrompt();
        redraw();
      } else if (getTool(app.tool) && !getTool(app.tool)?.plain && startsTypedInput(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Start of a typed coordinate: open the box with this character in it.
        e.preventDefault();
        const screen = lastScreenRef.current ?? { x: 40, y: 40 };
        setTyped({ text: e.key, screen });
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (app.selection.length > 0) {
          bus.execute({ type: "delete-entities", ids: app.selection });
        }
      } else if (e.key === "Escape") {
        // One key that always gets you back to a known-safe state: abandon
        // whatever is half-drawn, drop the selection, and fall back to the
        // select tool so the next stray click can't add geometry.
        getTool(app.tool)?.cancel(toolCtx);
        setTyped(null);
        setQuickEdit(null);
        setCycle(null);
        setPalletMenu(null);
        acquiredRef.current = [];
    acquiredLinesRef.current = [];
        interactionRef.current = { kind: "idle" };
        app.setSelection([]);
        app.setMeasurement(null);
        app.setEnteredGroup(null);
        app.setTool("select");
        redraw();
      } else if (matchesBinding(e, "edit.toggleConstruction") && interactionRef.current.kind === "idle" && !getTool(app.tool)?.gestureActive?.()) {
        e.preventDefault();
        toggleConstruction();
      } else if (matchesBinding(e, "tool.select")) {
        app.setTool("select");
      } else if (matchesBinding(e, "tool.line")) {
        app.setTool("line");
      } else if (matchesBinding(e, "tool.polyline")) {
        app.setTool("polyline");
      } else if (matchesBinding(e, "tool.rectangle")) {
        app.setTool("rectangle");
      } else if (matchesBinding(e, "tool.circle")) {
        app.setTool("circle");
      } else if (matchesBinding(e, "tool.arc")) {
        app.setTool("arc");
      } else if (matchesBinding(e, "tool.ellipse")) {
        app.setTool("ellipse");
      } else if (matchesBinding(e, "tool.spline")) {
        app.setTool("spline");
      } else if (matchesBinding(e, "tool.polygon")) {
        app.setTool("polygon");
      } else if (matchesBinding(e, "tool.slot")) {
        app.setTool("slot");
      } else if (matchesBinding(e, "tool.move")) {
        app.setTool("move");
      } else if (matchesBinding(e, "tool.copy")) {
        app.setTool("copy");
      } else if (matchesBinding(e, "tool.rotate")) {
        app.setTool("rotate");
      } else if (matchesBinding(e, "tool.scale")) {
        app.setTool("scale");
      } else if (matchesBinding(e, "tool.mirror")) {
        app.setTool("mirror");
      } else if (matchesBinding(e, "tool.trim")) {
        app.setTool("trim");
      } else if (matchesBinding(e, "tool.split")) {
        app.setTool("split");
      } else if (matchesBinding(e, "tool.fillet")) {
        app.setTool("fillet");
      } else if (matchesBinding(e, "tool.chamfer")) {
        app.setTool("chamfer");
      } else if (matchesBinding(e, "tool.offset")) {
        app.setTool("offset");
      } else if (matchesBinding(e, "tool.block")) {
        app.setTool("block");
      } else if (matchesBinding(e, "tool.divide")) {
        app.setTool("divide");
      } else if (matchesBinding(e, "tool.align")) {
        app.setTool("align");
      } else if (matchesBinding(e, "tool.lengthen")) {
        app.setTool("lengthen");
      } else if (matchesBinding(e, "tool.match")) {
        app.setTool("match");
      } else if (matchesBinding(e, "tool.stretch")) {
        app.setTool("stretch");
      } else if (matchesBinding(e, "tool.point")) {
        app.setTool("point");
      } else if (matchesBinding(e, "tool.image")) {
        app.setTool("image");
      } else if (matchesBinding(e, "tool.measure")) {
        app.setTool("measure");
      } else if (matchesBinding(e, "view.fit")) {
        fitView(app.selection.length ? app.selection : undefined);
      } else if (matchesBinding(e, "view.zoomPrevious")) {
        e.preventDefault();
        zoomPrevious();
      } else if (matchesBinding(e, "view.zoomWindow")) {
        app.setTool("zoom");
      } else if (matchesBinding(e, "edit.selectAll")) {
        e.preventDefault();
        app.setSelection(selectableEntities().map((en) => en.id));
      } else if (matchesBinding(e, "edit.invertSelection")) {
        e.preventDefault();
        const cur = new Set(app.selection);
        app.setSelection(selectableEntities().filter((en) => !cur.has(en.id)).map((en) => en.id));
      } else if (matchesBinding(e, "edit.selectSimilar")) {
        e.preventDefault();
        // Same type, same layer, same colour as whatever is selected now —
        // the one-gesture way to grab all 400 of something in an import.
        const samples = app.selection.map((id) => doc.get(id)).filter((en): en is Entity => !!en);
        if (samples.length > 0) app.setSelection(selectSimilar(selectableEntities(), samples));
      } else if (matchesBinding(e, "edit.join")) {
        e.preventDefault();
        const commands = joinCommands(app.selection.map((id) => doc.get(id)).filter((en): en is Entity => !!en));
        if (commands.length > 0) {
          bus.execute({ type: "batch", commands: withRepointedDimensions(doc, commands) });
          app.setSelection(commands.filter((c) => c.type === "add-entity").map((c) => (c as { entity: Entity }).entity.id));
        }
      } else if (matchesBinding(e, "edit.explode")) {
        e.preventDefault();
        const commands = explodeCommands(app.selection.map((id) => doc.get(id)).filter((en): en is Entity => !!en));
        if (commands.length > 0) {
          bus.execute({ type: "batch", commands: withRepointedDimensions(doc, commands) });
          app.setSelection(commands.filter((c) => c.type === "add-entity").map((c) => (c as { entity: Entity }).entity.id));
        }
      } else if (matchesBinding(e, "edit.simplify")) {
        e.preventDefault();
        const commands = simplifyPolylineCommands(
          app.selection.map((id) => doc.get(id)).filter((en): en is Entity => !!en),
          getSimplifyTolerance(),
        );
        if (commands.length > 0) {
          bus.execute({ type: "batch", commands });
          app.setSelection(commands.filter((c) => c.type === "add-entity").map((c) => (c as { entity: Entity }).entity.id));
        }
      } else if (matchesBinding(e, "tool.straighten")) {
        app.setTool("straighten");
      } else if (matchesBinding(e, "tool.fill")) {
        app.setTool("fill");
      } else if (matchesBinding(e, "tool.text")) {
        app.setTool("text");
      } else if (matchesBinding(e, "tool.dim")) {
        app.setTool("dim");
      } else if (e.key === "Enter" && app.tool === "straighten") {
        applyStraighten();
      } else if (e.key === "Enter" && app.tool === "measure" && app.measurement) {
        app.pinMeasurement();
      } else if (matchesBinding(e, "edit.group") && app.tool === "select") {
        groupSelection();
      } else if (matchesBinding(e, "edit.ungroup") && app.tool === "select") {
        ungroupSelection();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setCycle(null);
    setPalletMenu(null);
  }, [tool]);

  const screenPos = (e: { clientX: number; clientY: number }): Point => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /**
   * Clicking the same spot again takes the *next* entity under the cursor
   * rather than the same one (AutoCAD's SELECTIONCYCLING), and puts up a
   * list so you can jump straight to the one you wanted. Repeat clicks
   * inside the double-click window are left alone — that gesture already
   * means "enter this group" / "zoom to fit".
   */
  const cyclingHit = (view: View, world: Point, screen: Point): EntityId | null => {
    const ids = hitCandidates(view, world);
    const prev = cycleRef.current;
    const now = performance.now();
    const sameSpot =
      !!prev &&
      dist(prev.screen, screen) < 6 &&
      prev.ids.length === ids.length &&
      prev.ids.every((id, i) => id === ids[i]);
    const index = sameSpot && now - prev.at > 300 ? (prev.index + 1) % ids.length : 0;
    cycleRef.current = ids.length > 0 ? { screen, at: now, index, ids } : null;
    setCycle(index > 0 ? { screen, ids, index } : null);
    return ids[index] ?? null;
  };

  const gestureFrom = (e: React.PointerEvent, screen: Point, world: Point): PointerGesture => ({
    screen,
    world,
    pointerType: e.pointerType,
    shiftKey: e.shiftKey,
    ctrlKey: e.ctrlKey,
    metaKey: e.metaKey,
    altKey: e.altKey,
  });

  const onPointerDown = (e: React.PointerEvent) => {
    setPalletMenu(null);
    rightPressRef.current = e.button === 2 ? screenPos(e) : null;
    if (e.button === 1) wheelClicksRef.current.down(e.clientX, e.clientY, e.timeStamp);
    try {
      canvasRef.current!.setPointerCapture(e.pointerId);
    } catch {
      // synthetic events (tests, automation) have no active pointer
    }
    if (e.pointerType !== "touch") {
      toolPointerDown(e);
      return;
    }
    const screen = screenPos(e);
    touchesRef.current.set(e.pointerId, screen);
    if (touchesRef.current.size >= 2) {
      // Second finger: the first finger's pending action is dropped and the
      // gesture becomes a pinch. A drag-move or box-select already in
      // progress is simply abandoned (nothing was committed yet); a
      // half-drawn entity is kept, as for a pan.
      pendingTouchRef.current = null;
      if (interactionRef.current.kind !== "pinch") {
        getTool(useApp.getState().tool)?.abortGesture?.();
        syncPrompt();
        interactionRef.current = { kind: "pinch" };
        redraw();
      }
      return;
    }
    // Double-tap: fit the tapped entity, or the whole drawing.
    const prev = lastTapRef.current;
    const now = performance.now();
    if (prev && now - prev.at < 350 && dist(prev.screen, screen) < 30) {
      lastTapRef.current = null;
      const world = screenToWorld(viewRef.current, screen);
      const t = getTool(useApp.getState().tool);
      if (t?.doubleClick?.(toolCtx, pickFrom(e, world, resolvePick(world, e.shiftKey).snap))) {
        syncPrompt();
        redraw();
      } else {
        const hit = hitTest(viewRef.current, world);
        fitView(hit ? [hit] : undefined);
      }
      return;
    }
    lastTapRef.current = { at: now, screen };
    pendingTouchRef.current = e;
    // Long-press: a finger resting on a grip stands in for a mouse hovering over it.
    window.setTimeout(() => {
      if (pendingTouchRef.current !== e) return;
      const world = screenToWorld(viewRef.current, screen);
      getTool(useApp.getState().tool)?.hover?.(toolCtx, { ...pickFrom(e, world, resolvePick(world, false).snap), touch: true });
      if (!gripMenuRef.current) return;
      pendingTouchRef.current = null;
      lastTapRef.current = null;
    }, LONG_PRESS_MS);
  };

  /** Runs the held-back tool action of a single finger (see pendingTouchRef), if any. */
  const flushPendingTouch = () => {
    const pending = pendingTouchRef.current;
    if (!pending) return;
    pendingTouchRef.current = null;
    toolPointerDown(pending);
  };

  /** The tool's response to a primary-button press (or a single finger): what pointerdown does once it's known not to be a gesture. */
  const toolPointerDown = (e: React.PointerEvent) => {
    const screen = screenPos(e);
    const view = viewRef.current;
    const world = screenToWorld(view, screen);
    const app = useApp.getState();
    if (quickEditRef.current) setQuickEdit(null);
    if (dimEditRef.current) setDimEdit(null);
    setGripMenu(null);

    // Middle/right-drag pans from any tool, and explicitly preserves a
    // half-drawn line/polyline/circle/measurement rather than replacing it.
    // The pan tool does the same with the primary button (one finger).
    if (e.button === 1 || e.button === 2 || (e.button === 0 && (isViewing() || getTool(app.tool)?.panDrag))) {
      getTool(app.tool)?.abortGesture?.();
      syncPrompt();
      interactionRef.current = {
        kind: "pan",
        lastX: screen.x,
        lastY: screen.y,
        ...(isViewing() && e.button === 0 ? { tapAt: screen } : {}),
      };
      return;
    }
    if (e.button !== 0) return;

    const fwTool = getTool(app.tool);
    if (fwTool?.press) {
      fwTool.press(toolCtx, gestureFrom(e, screen, world));
      redraw();
      return;
    }
    if (fwTool) {
      const { snap } = resolvePick(world, e.shiftKey);
      if (fwTool.fence && !e.shiftKey) {
        interactionRef.current = { kind: "tool-fence", startScreen: screen, points: [world], click: pickFrom(e, world, snap), snapPoint: snap.point };
        return;
      }
      fwTool.pick(toolCtx, pickFrom(e, world, snap));
      if (!fwTool.plain) relativeZeroRef.current = snap.point;
      setTyped(null);
      syncPrompt();
      redraw();
      return;
    }

    redraw();
  };

  /** View mode: a drag always pans, so a tap is the only pick. It places a measuring point, or shows the size of what it hit. */
  const viewTap = (screen: Point, touch: boolean) => {
    const view = viewRef.current;
    const world = screenToWorld(view, screen);
    const app = useApp.getState();
    const hidden = hiddenLayerSet();
    // Unlike a selection, this may read a locked layer; it must not snap to or measure a hidden one.
    const visible = (e: Entity) => inActiveSpace(e) && !hidden.has(layerOf(e));
    if (app.tool === "measure") {
      const settings = { ...useSnapSettings.getState().settings, grid: false };
      const snap = findSnap(doc, view, world, { settings, entityFilter: visible, shapeOf: shownEntity, extra: partEdges(), aperturePx: touch ? TOUCH_SNAP_PX : SNAP_PX });
      snapRef.current = snap;
      app.setMeasurement(nextDistance(app.measurement, snap.point));
      return;
    }
    const shapes = doc.all().filter(visible).flatMap((e) => shownEntity(e) ?? []);
    const size = measureAt(shapes, world, (touch ? TOUCH_HIT_PX : 6) / view.scale, hidden);
    const region = size ? null : regionContainingPoint(closedRegionsRef.current, world);
    app.setMeasurement(size ?? (region && { kind: "area", region }));
  };

  /** Opens the floating editor for an existing text entity. */
  const openTextEditor = (t: TextEntity) => {
    const screen = worldToScreen(viewRef.current, t.at);
    setTextEdit({ screen, world: t.at, value: t.text, id: t.id, rotation: t.rotation, height: t.height });
  };

  /** Commits the floating text editor (add or update) and closes it. */
  const commitText = () => {
    const edit = textEdit;
    setTextEdit(null);
    if (!edit) return;
    const value = edit.value.trim();
    if (!value) {
      if (edit.id) bus.execute({ type: "delete-entities", ids: [edit.id] });
      return;
    }
    const app = useApp.getState();
    if (edit.id) {
      const cur = doc.get(edit.id);
      if (cur && cur.type === "text") {
        bus.execute({ type: "update-entity", entity: { ...cur, text: value, height: edit.height } });
      }
    } else {
      bus.execute({
        type: "add-entity",
        entity: {
          id: newEntityId(),
          type: "text",
          name: nextEntityName(doc, "text"),
          layer: app.activeLayer,
          at: edit.world,
          text: value,
          rotation: edit.rotation,
          // D-01: the current text style, and its height when it fixes one.
          ...currentTextStyleFields(doc, edit.height),
        },
      });
    }
    redraw();
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const screen = screenPos(e);
    const view = viewRef.current;
    const world = screenToWorld(view, screen);
    const app = useApp.getState();
    const interaction = interactionRef.current;

    if (e.pointerType === "touch" && touchesRef.current.has(e.pointerId)) {
      if (interaction.kind === "pinch") {
        pinchMove(e.pointerId, screen);
        return;
      }
      touchesRef.current.set(e.pointerId, screen);
      const pending = pendingTouchRef.current;
      if (pending) {
        // Still within the wobble budget: keep waiting for a tap or a second finger.
        if (dist(screenPos(pending), screen) < 10) return;
        flushPendingTouch();
        onPointerMove(e);
        return;
      }
    }

    if (interaction.kind === "pan") {
      wheelClicksRef.current.move(e.clientX, e.clientY);
      view.ox += screen.x - interaction.lastX;
      view.oy += screen.y - interaction.lastY;
      const tapAt = interaction.tapAt && dist(interaction.tapAt, screen) < 5 ? interaction.tapAt : undefined;
      interactionRef.current = { ...interaction, lastX: screen.x, lastY: screen.y, tapAt };
      // Mid-pan there is nothing to snap to or hover: skip the snap search and just move the picture.
      lastScreenRef.current = screen;
      requestRedraw();
      return;
    } else if (interaction.kind === "tool-fence") {
      const last = interaction.points[interaction.points.length - 1];
      if (dist(last, world) > 2 / view.scale) interaction.points.push(world);
      interactionRef.current = { ...interaction };
    } else {
      const gt = getTool(app.tool);
      if (gt?.gestureActive?.()) gt.dragMove?.(toolCtx, gestureFrom(e, screen, world));
    }

    lastScreenRef.current = screen;
    const resolved = resolvePick(world, e.shiftKey);
    const snap = resolved.snap;
    snapRef.current = snap;
    trackingRayRef.current = resolved.ray;
    hoverRef.current = null;
    getTool(app.tool)?.hover?.(toolCtx, { point: snap.point, world, snap, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey || e.metaKey, altKey: e.altKey });
    const shown = app.tool === "select" ? world : snap.point;
    app.setCursor({ x: shown.x, y: shown.y });
    requestRedraw();
  };

  /** Two-finger move: pan by the midpoint's travel, zoom by the change in finger spread, about the midpoint. */
  const pinchMove = (pointerId: number, screen: Point) => {
    const touches = touchesRef.current;
    const before = [...touches.values()];
    touches.set(pointerId, screen);
    const after = [...touches.values()];
    if (before.length < 2 || after.length < 2) return;
    const mid = (pts: Point[]) => ({ x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 });
    const m0 = mid(before);
    const m1 = mid(after);
    const d0 = dist(before[0], before[1]);
    const d1 = dist(after[0], after[1]);
    let view = viewRef.current;
    if (d0 > 0 && d1 > 0) view = zoomAt(view, m0, d1 / d0);
    view = { ...view, ox: view.ox + (m1.x - m0.x), oy: view.oy + (m1.y - m0.y) };
    viewRef.current = view;
    requestRedraw();
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (e.pointerType === "touch") {
      touchesRef.current.delete(e.pointerId);
      // A tap: the finger's action runs now, then its release is handled as usual.
      if (e.type !== "pointercancel") flushPendingTouch();
      else pendingTouchRef.current = null;
      // A finger lifting out of a pinch ends the gesture; the remaining
      // finger is not promoted to a tool action, it just has to lift too.
      if (interactionRef.current.kind === "pinch") {
        if (touchesRef.current.size === 0) {
          interactionRef.current = { kind: "idle" };
          redraw();
        }
        try {
          canvasRef.current!.releasePointerCapture(e.pointerId);
        } catch {
          // see setPointerCapture note
        }
        return;
      }
    }
    const interaction = interactionRef.current;
    if (interaction.kind === "tool-fence") {
      const tool = getTool(useApp.getState().tool);
      const screen = screenPos(e);
      interactionRef.current = { kind: "idle" };
      if (tool) {
        if (dist(screen, interaction.startScreen) < 5) {
          tool.pick(toolCtx, interaction.click);
          relativeZeroRef.current = interaction.snapPoint;
          setTyped(null);
        } else {
          tool.fence?.(toolCtx, simplifyPath(interaction.points, 2 / viewRef.current.scale));
        }
        syncPrompt();
      }
      redraw();
      try {
        canvasRef.current!.releasePointerCapture(e.pointerId);
      } catch {
        // see setPointerCapture note
      }
      return;
    }
    const upTool = getTool(useApp.getState().tool);
    if (upTool?.gestureActive?.()) {
      const upScreen = screenPos(e);
      upTool.release?.(toolCtx, gestureFrom(e, upScreen, screenToWorld(viewRef.current, upScreen)));
      syncPrompt();
      redraw();
      try {
        canvasRef.current!.releasePointerCapture(e.pointerId);
      } catch {
        // see setPointerCapture note
      }
      return;
    }
    if (interaction.kind === "pan") {
      interactionRef.current = { kind: "idle" };
      if (interaction.tapAt && e.type !== "pointercancel") viewTap(interaction.tapAt, e.pointerType === "touch");
      if (e.type === "pointercancel") wheelClicksRef.current.cancel();
      else if (e.button === 1 && wheelClicksRef.current.up(e.clientX, e.clientY)) fitView();
      redraw();
    }
    try {
      canvasRef.current!.releasePointerCapture(e.pointerId);
    } catch {
      // see setPointerCapture note
    }
  };

  /** Runs one command-line entry and returns what to echo back. */
  const runCommand = (line: string): void => {
    const active = getTool(useApp.getState().tool);
    if (active?.claims?.(toolCtx, line) && active.typed?.(toolCtx, line.trim())) {
      setCommandEcho((prev) => [...prev, { text: line, kind: "in" as const }].slice(-8));
      syncPrompt();
      redraw();
      return;
    }
    const parsed = parseCommand(line);
    // Counted like a button or a shortcut would be: the action it resolved
    // to, never the line — that can hold coordinates the user typed.
    if (parsed.kind === "tool") track("action", { id: `tool.${parsed.tool}`, source: "command-line" });
    else if (parsed.kind === "app") track("action", { id: COMMAND_LINE_ACTIONS[parsed.id], source: "command-line" });
    const app = useApp.getState();
    const say = (text: string, kind: CommandEcho["kind"] = "out") =>
      setCommandEcho((prev) => [...prev, { text: line, kind: "in" as const }, { text, kind }].slice(-8));
    switch (parsed.kind) {
      case "tool": {
        app.setTool(parsed.tool);
        if (parsed.argument) {
          // The rest of the line is the tool's first typed input: `o 5`,
          // `f 2.5`. The tool has just been activated, so this reaches it.
          const consumed = getTool(parsed.tool)?.typed?.(toolCtx, parsed.argument) ?? false;
          say(consumed ? `${parsed.tool} ${parsed.argument}` : t("cmd.ignoredArgument", { tool: parsed.tool, argument: parsed.argument }));
        } else {
          say(parsed.tool);
        }
        syncPrompt();
        redraw();
        return;
      }
      case "point": {
        if (commitTypedText(parsed.text)) say(parsed.text);
        else say(t("cmd.noToolWaiting", { point: parsed.text }), "error");
        return;
      }
      case "app": {
        const done = runAppCommand(parsed.id, parsed.argument);
        say(done ?? parsed.id, done ? "out" : "out");
        return;
      }
      case "unknown":
        say(t("cmd.unknown", { command: parsed.text }), "error");
        return;
      case "empty":
        return;
    }
  };

  /** The non-tool commands; returns a line to echo. */
  const runAppCommand = (id: AppCommandId, argument?: string): string => {
    const app = useApp.getState();
    const entitiesOf = (ids: EntityId[]) => ids.map((i) => doc.get(i)).filter((en): en is Entity => !!en);
    switch (id) {
      case "undo":
        bus.undo();
        return "undo";
      case "redo":
        bus.redo();
        return "redo";
      case "delete": {
        if (app.selection.length === 0) return t("cmd.nothingSelected");
        const ids = app.selection;
        bus.execute({ type: "delete-entities", ids });
        app.setSelection([]);
        return t("cmd.deleted", { count: ids.length });
      }
      case "selectAll": {
        const ids = selectableEntities().map((en) => en.id);
        app.setSelection(ids);
        return t("cmd.selected", { count: ids.length });
      }
      case "invertSelection": {
        const cur = new Set(app.selection);
        const ids = selectableEntities().filter((en) => !cur.has(en.id)).map((en) => en.id);
        app.setSelection(ids);
        return t("cmd.selected", { count: ids.length });
      }
      case "selectSimilar": {
        const samples = entitiesOf(app.selection);
        if (samples.length === 0) return t("cmd.selectOneFirst");
        const ids = selectSimilar(selectableEntities(), samples);
        app.setSelection(ids);
        return t("cmd.selected", { count: ids.length });
      }
      case "autoConstrain": {
        const added = applyFindings(scanSketch());
        return added === 0 ? t("cmd.nothingMissing") : t("cmd.fixed", { count: added });
      }
      case "areaLabel": {
        const labels = measureLabels(entitiesOf(app.selection), app.activeLayer, fieldUnitFor(doc.settings.insUnits));
        if (labels.length === 0) return t("cmd.labelSelectFirst");
        bus.execute({ type: "batch", commands: labels.map((entity) => ({ type: "add-entity" as const, entity })) });
        return t("cmd.labelsAdded", { count: labels.length });
      }
      case "join": {
        const commands = joinCommands(entitiesOf(app.selection));
        if (commands.length === 0) return t("cmd.nothingToJoin");
        bus.execute({ type: "batch", commands: withRepointedDimensions(doc, commands) });
        app.setSelection(commands.filter((c) => c.type === "add-entity").map((c) => (c as { entity: Entity }).entity.id));
        return t("cmd.joined");
      }
      case "explode": {
        const commands = explodeCommands(entitiesOf(app.selection));
        if (commands.length === 0) return t("cmd.nothingToExplode");
        bus.execute({ type: "batch", commands: withRepointedDimensions(doc, commands) });
        return t("cmd.exploded");
      }
      case "simplify": {
        // P-03b: `simplify 0.5` sets the tolerance (mm, remembered) and runs.
        if (argument) {
          const tol = parseSimplifyTolerance(argument);
          if (tol === null) return t("cmd.simplifyTolerance");
          setSimplifyTolerance(tol);
        }
        const tolerance = getSimplifyTolerance();
        const commands = simplifyPolylineCommands(entitiesOf(app.selection), tolerance);
        if (commands.length === 0) return t("cmd.simplifyNothing", { tolerance });
        bus.execute({ type: "batch", commands });
        app.setSelection(commands.filter((c) => c.type === "add-entity").map((c) => (c as { entity: Entity }).entity.id));
        return t("cmd.simplified", { tolerance });
      }
      case "dogbone":
      case "tbone":
        return relieveSelection(id === "tbone" ? "t-bone" : "dogbone", argument);
      case "group":
        groupSelection();
        return t("cmd.grouped");
      case "ungroup":
        ungroupSelection();
        return t("cmd.ungrouped");
      case "fit":
        fitView(app.selection.length ? app.selection : undefined);
        return "fit";
      case "zoomPrevious":
        zoomPrevious();
        return t("cmd.zoomPrevious");
      case "zoomSelected":
        if (app.selection.length === 0) return t("cmd.zoomSelectedNone");
        fitView(app.selection);
        return t("cmd.zoomSelected");
      case "relativeZero": {
        const cursor = lastScreenRef.current ? screenToWorld(viewRef.current, lastScreenRef.current) : null;
        relativeZeroRef.current = cursor ? findSnap(doc, viewRef.current, cursor, { settings: useSnapSettings.getState().settings, shapeOf: shownEntity }).point : null;
        redraw();
        return relativeZeroRef.current ? t("cmd.relativeZeroSet") : t("cmd.relativeZeroMove");
      }
      case "blockEdit": {
        const sel = app.selection.map((i) => doc.get(i)).find((en) => en?.type === "insert");
        const name = argument ?? (sel && sel.type === "insert" ? sel.block : "");
        if (!name) return t("cmd.beditName");
        const err = beginBlockEdit(name);
        return err ?? t("cmd.beditEditing", { name });
      }
      case "attEdit": {
        const sel = app.selection.map((i) => doc.get(i)).find((en) => en?.type === "insert");
        if (!sel) return t("cmd.atteditSelect");
        app.setAttedit(sel.id);
        return t("cmd.atteditEditing");
      }
      case "dimTextReset":
      case "dimTextLeader":
      case "dimFlip":
      case "dimSpace":
      case "dimOblique":
      case "dimRestyle":
      case "leaderRemove":
      case "leaderAlign":
      case "leaderCollect":
      case "leaderWrap":
      case "balloonLink":
      case "dimReassoc": {
        const r = runDimEdit(doc, app.selection, id, argument);
        if (r.command) bus.execute(r.command);
        return r.message;
      }
      case "dimConvert": {
        // D-02c: hand-made dimensions (line + text) in the selection become real ones.
        if (app.selection.length === 0) return t("cmd.dimconvertSelect");
        const r = convertHandMadeDimensions(doc, app.selection);
        const left = r.skipped ? t("cmd.dimconvertLeft", { count: r.skipped }) : "";
        if (!r.command) return t("cmd.dimconvertNone", { left });
        bus.execute(r.command);
        app.setSelection(r.created);
        return t("cmd.dimconvertDone", { count: r.created.length, left });
      }
      case "drawOrder":
      case "textToFront":
      case "hatchToBack": {
        const r = id === "drawOrder" ? runDrawOrder(doc, app.selection, argument) : runAnnotationOrder(doc, id, activeSurface());
        if (r.command) bus.execute(r.command);
        return r.message;
      }
      case "partsTable": {
        // D-12: a parts list of the selected block instances (else all of them), placed where the user clicks.
        const picked = app.selection.map((i) => doc.get(i)).filter((e): e is InsertEntity => e?.type === "insert");
        const spec = partsListSpec(doc, picked.length ? { inserts: picked } : {});
        if (!spec) return t("cmd.partsNone");
        setPendingTable(spec);
        app.setTool("table");
        return t("cmd.partsPlace", { count: spec.rows.length });
      }
      case "textExplode": {
        const r = explodeTextCommands(doc, app.selection);
        if (r.command) bus.execute(r.command);
        if (r.exploded === 0) return r.skipped ? t("cmd.textExplodeNoFont") : t("cmd.textExplodeSelect");
        return t("cmd.textExploded", { count: r.exploded, left: r.skipped ? t("cmd.textExplodeLeft", { count: r.skipped }) : "" });
      }
      case "autoscale": {
        const on = argument?.trim().toLowerCase() !== "off";
        bus.execute({ type: "set-settings", patch: { autoscale: on } });
        return on ? t("cmd.autoscaleOn") : t("cmd.autoscaleOff");
      }
      case "textStyles":
        useTextStyleUi.getState().setOpen(true);
        return t("cmd.textStyles");
      case "assistant":
        useAssistantUi.getState().toggle();
        return t("cmd.assistant");
      case "extrude":
        startExtrude();
        return t("extrude.title");
      case "dimStyles":
        useDimStyleUi.getState().setOpen(true);
        return t("cmd.dimStyles");
      case "attExport": {
        const table = attributeTable(doc, argument ? { blocks: [argument] } : {});
        if (table.rows.length === 0) return t("cmd.attExportNone");
        downloadText("attributes.csv", attributeCsv(table), "text/csv");
        return t("cmd.attExported", { count: table.rows.length });
      }
      case "blockSave":
        return saveBlockEdit() ?? t("cmd.blockSaved");
      case "blockClose":
        discardBlockEdit();
        return t("cmd.blockClosed");
      case "save":
        void saveCurrent();
        return "save";
      case "open":
        void openDrawing();
        return "open";
      case "cancel":
        getTool(app.tool)?.cancel(toolCtx);
        app.setSelection([]);
        syncPrompt();
        redraw();
        return "cancelled";
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const mode = e.deltaMode;
    const factor = wheelZoomFactor(e.deltaY, mode, e.currentTarget.clientHeight);
    if (factor === 1) return;
    const screen = { x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY };
    viewRef.current = zoomAt(viewRef.current, screen, factor);
    requestRedraw();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    // Touch double-taps are detected in onPointerDown.
    if ((e.nativeEvent as PointerEvent).pointerType === "touch") return;
    const screen = { x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY };
    const world = screenToWorld(viewRef.current, screen);
    const hit = hitTest(viewRef.current, world);
    const app = useApp.getState();

    // Double-clicking a constraint mark removes that constraint — the
    // gesture is unambiguous (a mark is not geometry), and it undoes.
    const glyph = app.tool === "select" ? glyphAt(screen) : null;
    if (glyph) {
      bus.execute({ type: "remove-constraint", id: glyph });
      app.setHighlightedConstraint(null);
      redraw();
      return;
    }

    // L-03: double-click inside a viewport window enters its model space (MSPACE); outside the entered window returns to the sheet.
    if (app.tool === "select" && getSpaceState().layout) {
      const st = getSpaceState();
      if (st.mspace) {
        const paper = paperViewRef.current;
        const vp = mspaceVpRef.current;
        if (paper && vp && !pointInViewport(vp, screenToWorld(paper, screen))) {
          setMspace(null);
          return;
        }
      } else {
        const here = [...doc.all()].reverse().find((v): v is ViewportEntity => v.type === "viewport" && v.space === st.layout && pointInViewport(v, world));
        if (here) {
          setMspace(here.id);
          return;
        }
      }
    }

    // A tool's own double-click (finishing a polyline) takes priority over the zoom-to-fit / enter-group behavior below.
    const t = getTool(app.tool);
    if (t?.doubleClick?.(toolCtx, pickFrom(e, world, resolvePick(world, e.shiftKey).snap))) {
      syncPrompt();
      redraw();
      return;
    }

    // Double-click an insert: its attribute values (ATTEDIT) when the click lands on an attribute text, else its block definition (B-04).
    const dblInsert = hit ? doc.get(hit) : null;
    if (dblInsert && dblInsert.type === "insert" && app.tool === "select" && doc.hasRecord("blocks", dblInsert.block)) {
      if (editableAttributes(doc, dblInsert).length > 0 && insertContents(dblInsert).some((c) => c.type === "text" && c.id.includes(":attr:") && kindHitDistance(c, world) <= 8 / viewRef.current.scale)) {
        app.setAttedit(dblInsert.id);
      } else {
        beginBlockEdit(dblInsert.block, dblInsert.id);
      }
      return;
    }

    // Double-click a hatch to edit it in the Hatch panel (H-08).
    const dblHatch = hit ? doc.get(hit) : null;
    if (dblHatch && dblHatch.type === "hatch" && app.tool === "select") {
      app.setHatchSettings(settingsFromHatch(dblHatch));
      app.setTool("fill");
      app.setHatchEdit({ id: dblHatch.id, pickOrigin: false });
      syncPrompt();
      redraw();
      return;
    }

    // D-02b: double-click a dimension to edit its value (a reference one becomes driving).
    const dblDim = hit ? doc.get(hit) : null;
    if (dblDim && dblDim.type === "dimension" && app.tool === "select" && !["leader", "tolerance", "weld", "centermark", "centerline"].includes(dblDim.kind)) {
      openDimEdit(dblDim);
      return;
    }

    // Double-click any text to edit it (from select or the text tool).
    const dblEntity = hit ? doc.get(hit) : null;
    if (dblEntity && dblEntity.type === "text" && (app.tool === "select" || app.tool === "text")) {
      openTextEditor(dblEntity);
      return;
    }
    if (dblEntity && dblEntity.type === "mtext" && (app.tool === "select" || app.tool === "mtext")) {
      useMTextUi.getState().openEdit(dblEntity);
      return;
    }

    if (hit && app.tool === "select") {
      const top = doc.topLevelGroupOf(hit);
      if (top && top.id !== app.enteredGroupId) {
        // Enter the group to edit its members individually (Esc exits).
        app.setEnteredGroup(top.id);
        app.setSelection([hit]);
        redraw();
        return;
      }
    }
    // Zoom to fit. Double-clicking *geometry* frames that entity; double-clicking
    // empty space always frames the whole drawing — deliberately ignoring the
    // selection, since the first click of the double-click may have just changed
    // it, which otherwise makes the gesture unpredictable.
    fitView(hit ? [hit] : undefined);
  };

  const selectedPalletProducts = selection.filter(id => isPalletProduct(doc.get(id)));
  const selectedPalletDeck = selection.some(id => isPalletDeck(doc.get(id)));

  const onPalletContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const app = useApp.getState();
    const screen = screenPos(e);
    if (app.tool !== "select" || app.editLocked || (rightPressRef.current && dist(rightPressRef.current, screen) > 5)) return;
    const world = screenToWorld(viewRef.current, screen);
    const hit = hitCandidates(viewRef.current, world).find(id => {
      const entity = doc.get(id);
      return isPalletProduct(entity) || isPalletDeck(entity);
    });
    let ids = app.selection;
    if (hit && !ids.includes(hit)) {
      const productSelection = ids.some(id => isPalletProduct(doc.get(id)));
      if (!productSelection || isPalletDeck(doc.get(hit))) {
        ids = resolveSelection(doc, hit, app.enteredGroupId);
        app.setSelection(ids);
      }
    }
    if (!ids.some(id => isPalletProduct(doc.get(id)) || isPalletDeck(doc.get(id)))) return;
    setPalletMenu({
      x: Math.max(4, Math.min(screen.x, e.currentTarget.clientWidth - 210)),
      y: Math.max(4, Math.min(screen.y, e.currentTarget.clientHeight - 145)),
    });
  };

  const palletAction = (command: string, input?: unknown) => {
    setPalletMenu(null);
    void runPluginCommand(command, input).catch(error => console.warn(error));
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        className="viewport"
        data-testid="viewport"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onContextMenu={onPalletContextMenu}
        onDragOver={(e) => {
          if (!isBlockDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          if (!isBlockDrag(e.dataTransfer)) return;
          e.preventDefault();
          // B-06: placed where it was let go, object snaps included.
          const world = screenToWorld(viewRef.current, { x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
          const drop = dropBlockCommand(doc, resolvePick(world, e.shiftKey).snap.point, layerProp(useApp.getState().activeLayer));
          endBlockDrag();
          if (!drop) return;
          bus.execute(drop.command);
          useApp.getState().setTool("select");
          useApp.getState().setSelection([drop.insertId]);
          redraw();
        }}
      />
      {selectedPalletProducts.length > 0 && !palletMenu && (
        <div className="pallet-scene-tools" aria-label={t("pallet.selectionTools")} data-testid="pallet-scene-tools">
          <button className="btn" onClick={() => palletAction("pallet-planning.group-selection")}>
            {t("pallet.form")}
          </button>
        </div>
      )}
      {palletMenu && (
        <div className="select-cycle pallet-context-menu" role="group" aria-label={t("pallet.actions")}
          style={{ left: palletMenu.x, top: palletMenu.y }} data-testid="pallet-context-menu">
          {selectedPalletProducts.length > 0 && (
            <button className="select-cycle-row" autoFocus onClick={() => palletAction("pallet-planning.group-selection")}>
              {t("pallet.form")}
            </button>
          )}
          {selectedPalletProducts.length === 2 && (
            <button className="select-cycle-row" onClick={() => palletAction("pallet-planning.drop-product")}>
              {t("pallet.stack")}
            </button>
          )}
          {selectedPalletProducts.length === 1 && (
            <button className="select-cycle-row" onClick={() => palletAction("pallet-planning.layer-1")}>
              {t("pallet.separate")}
            </button>
          )}
          {selectedPalletDeck && (
            <button className="select-cycle-row" onClick={() => palletAction("pallet-planning.release")}>
              {t("pallet.release")}
            </button>
          )}
        </div>
      )}
      {commandLine && !viewing && (
        <CommandBar
          echo={commandEcho}
          prompt={promptText}
          onSubmit={runCommand}
          onClose={() => useApp.getState().toggleCommandLine()}
        />
      )}
      {cycle && (
        <div className="select-cycle" style={{ left: cycle.screen.x + 14, top: cycle.screen.y + 14 }} data-testid="select-cycle">
          <div className="select-cycle-head">{t("viewport.cycleHere", { count: cycle.ids.length })}</div>
          {cycle.ids.map((id, i) => {
            const entity = doc.get(id);
            if (!entity) return null;
            return (
              <button
                key={id}
                className={`select-cycle-row ${i === cycle.index ? "current" : ""}`}
                onClick={() => {
                  useApp.getState().setSelection(resolveSelection(doc, id, useApp.getState().enteredGroupId));
                  if (cycleRef.current) cycleRef.current = { ...cycleRef.current, index: i, at: performance.now() };
                  setCycle({ ...cycle, index: i });
                }}
                onPointerEnter={() => {
                  hoverRef.current = id;
                  redraw();
                }}
                onPointerLeave={() => {
                  hoverRef.current = null;
                  redraw();
                }}
              >
                {entityLabel(entity)}
              </button>
            );
          })}
        </div>
      )}
      {gripMenu && (() => {
        const insert = doc.get(gripMenu.entityId);
        if (insert?.type !== "insert") return null;
        const def = getBlock(doc, insert.block);
        const field = def && paramChoices(def, insert, gripMenu.index);
        if (!def || !field) return null;
        // The handle is where the entity is drawn, which for an annotative insert is not where it is stored.
        const at = worldToScreen(viewRef.current, gripMenu.point);
        return (
          <div className="grip-menu" style={{ left: at.x - 4, top: at.y - 4 }} data-testid="grip-choices" onPointerLeave={(ev) => ev.pointerType !== "touch" && setGripMenu(null)} onPointerDown={(ev) => ev.stopPropagation()}>
            <div className="grip-menu-head">{field.label}</div>
            {field.options!.map((option) => (
              <button
                key={String(option)}
                data-testid={`grip-choice-${option}`}
                style={option === field.value ? { fontWeight: 600 } : undefined}
                onClick={() => {
                  setGripMenu(null);
                  if (option !== field.value) bus.execute({ type: "update-entity", entity: withParamValue(def, insert, field.key, option) });
                  redraw();
                }}
              >
                {option === field.value ? "\u2713 " : ""}{option}
              </button>
            ))}
          </div>
        );
      })()}
      {gripMenu && (() => {
        const pl = doc.get(gripMenu.entityId);
        if (!pl || pl.type !== "polyline") return null;
        const at = worldToScreen(viewRef.current, gripMenu.point);
        return (
          <div
            className="grip-menu"
            style={{ left: at.x + 6, top: at.y + 6 }}
            data-testid="grip-menu"
            onPointerLeave={(ev) => ev.pointerType !== "touch" && setGripMenu(null)}
            onPointerDown={(ev) => ev.stopPropagation()}
          >
            <div className="grip-menu-head">{t("viewport.stretchGrip")}</div>
            {gripMenuActions(pl, gripMenu.index).map((action) => (
              <button
                key={action}
                onClick={() => {
                  const next = applyGripMenuAction(pl, gripMenu.index, action);
                  setGripMenu(null);
                  if (next) bus.execute({ type: "update-entity", entity: next });
                  redraw();
                }}
              >
                {coreText(gripMenuLabel(action))}
              </button>
            ))}
          </div>
        );
      })()}
      {gripMenu && (
        <EndGripMenu
          target={gripMenu}
          at={worldToScreen(viewRef.current, gripMenu.point)}
          ctx={toolCtx}
          onClose={() => {
            setGripMenu(null);
            redraw();
          }}
        />
      )}
      {gripEdit && <GripEditBox key={`${gripEdit.entityId}:${gripEdit.index}:${gripEdit.action}`} edit={gripEdit} at={worldToScreen(viewRef.current, gripEdit.point)} ctx={toolCtx} />}
      {quickEdit && (() => {
        const ent = doc.get(quickEdit.id);
        const target = ent ? quickEditTarget(ent) : null;
        if (!target) return null;
        return (
          <QuickEditBox
            key={`${quickEdit.id}:${target.value}:${target.height ?? ""}`}
            label={target.kind === "length" ? t("quickedit.length") : target.kind === "size" ? t("quickedit.size") : t("quickedit.radius")}
            initial={[target.value, ...(target.height !== undefined ? [target.height] : [])].map((v) => formatLength(v, useApp.getState().displayUnit)).join(" x ")}
            screen={quickEdit.screen}
            onCommit={applyQuickEditText}
            onCancel={() => setQuickEdit(null)}
          />
        );
      })()}
      {dimEdit && (() => {
        const dim = doc.get(dimEdit.id);
        if (!dim || dim.type !== "dimension") return null;
        const lookup = (id: EntityId) => doc.get(id);
        const angle = dimValueKind(dim) === "angle";
        const v = dimEditValue(dim, lookup);
        const initial = dim.expression ?? (angle ? String(Math.round(((v * 180) / Math.PI) * 1e6) / 1e6) : formatLength(v, useApp.getState().displayUnit));
        const why = cannotDrive(dim, lookup);
        const unit = useApp.getState().displayUnit;
        const hint = (text: string) => {
          if (why) return coreText(why);
          const typedValue = text !== initial && scalesWholeSketch() && parseDimValue(text, dimValueKind(dim), paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
          const factor = typedValue && typedValue.ok ? autoscaleFactor(doc, dim.id, typedValue.value) : null;
          if (factor !== null) return t("dimvalue.scalesAll", { factor: Number(factor.toPrecision(4)) });
          return dim.driving ? t("dimvalue.driving") : t("dimvalue.reference");
        };
        return (
          <DimValueBox
            key={dimEdit.id}
            label={angle ? t("dimvalue.angle") : t("dimvalue.label")}
            hint={hint}
            initial={initial}
            screen={dimEdit.screen}
            over={dimEdit.over ? coreText(dimEdit.over.message) : null}
            onCommit={applyDimEditText}
            onMakeReference={() => dimEdit.over && finishDimEdit(dim, dimEdit.over.value, dimEdit.over.expression, false)}
            onDriveAnyway={() => dimEdit.over && finishDimEdit(dim, dimEdit.over.value, dimEdit.over.expression, true)}
            onCancel={() => setDimEdit(null)}
          />
        );
      })()}
      {typed && (
        <TypedInputBox
          value={typed.text}
          screen={typed.screen}
          onChange={(text) => {
            setTyped({ text, screen: typed.screen });
            // Live preview of where the typed point would land.
            const t = getTool(useApp.getState().tool);
            const parsed = parseTypedInput(text, useApp.getState().displayUnit);
            const cursor = lastScreenRef.current ? screenToWorld(viewRef.current, lastScreenRef.current) : null;
            const point = t && parsed ? resolveTypedInput(parsed, t.anchor(), cursor) : null;
            if (point) snapRef.current = { point, kind: "tracking" };
            redraw();
          }}
          onCommit={(text) => {
            if (!commitTypedText(text)) return false;
            setTyped(null);
            return true;
          }}
          onCancel={() => {
            setTyped(null);
            redraw();
          }}
        />
      )}
      {textEdit && (
        <input
          className="text-editor"
          data-testid="text-editor"
          autoFocus
          value={textEdit.value}
          style={{
            position: "absolute",
            left: textEdit.screen.x,
            top: textEdit.screen.y - textEdit.height * viewRef.current.scale,
            fontSize: Math.max(9, textEdit.height * viewRef.current.scale),
          }}
          onChange={(ev) => setTextEdit((s) => (s ? { ...s, value: ev.target.value } : s))}
          onKeyDown={(ev) => {
            if (ev.key === "Enter") commitText();
            else if (ev.key === "Escape") setTextEdit(null);
            ev.stopPropagation();
          }}
          onBlur={commitText}
        />
      )}
    </>
  );
}

/**
 * The floating coordinate box (T-08). Opens at the cursor with the first
 * typed character already in it; Enter commits when the text parses,
 * Escape closes. Kept minimal on purpose — the grammar is the UI.
 */
function TypedInputBox({
  value,
  screen,
  onChange,
  onCommit,
  onCancel,
}: {
  value: string;
  screen: Point;
  onChange: (text: string) => void;
  onCommit: (text: string) => boolean;
  onCancel: () => void;
}) {
  const [bad, setBad] = useState(false);
  return (
    <div className="typed-input" style={{ left: screen.x + 16, top: screen.y + 16 }} data-testid="typed-input">
      <input
        className={bad ? "invalid" : ""}
        autoFocus
        value={value}
        spellCheck={false}
        onChange={(ev) => {
          setBad(false);
          onChange(ev.target.value);
        }}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            if (!onCommit(value)) setBad(true);
          } else if (ev.key === "Escape") {
            onCancel();
          }
          ev.stopPropagation();
        }}
        onBlur={onCancel}
      />
      <div className="typed-input-hint">{t("viewport.typedHint")}</div>
    </div>
  );
}
