import type { BoxSelectMode, Entity, EntityId, Grip, Point } from "@sketchor/core";
import {
  boundsOf,
  constraintEntityIds,
  dist,
  entitiesCrossedByFence,
  entitiesInBox,
  entitiesInPolygon,
  entityPoints,
  endGripActions,
  endGripTo,
  endGripValue,
  endGripWithValue,
  type EndGripAction,
  gripMenuActions,
  gripsOf,
  gripPointRef,
  dragConstraints,
  type Command,
  resolveSelection,
  simplifyPath,
  wholeGroupSelected,
} from "@sketchor/core";
import { matchesModifier } from "../keybindings";
import { isPalletProduct, palletProductGap, palletSupportAt, snapPalletGap } from "../plugins/builtins/palletSceneInteraction";
import { runCommand as runPluginCommand } from "../plugins/host/registries";
import { selectableEntities, selectableShapes, shownEntity, useApp } from "../state/store";
import { findSnap, snapMovingSelection, snapRotation, SNAP_PX } from "../viewport/snapping";
import { screenToWorld, worldToScreen, type View } from "../viewport/view";
import { useSnapSettings } from "./snapSettings";
import type { GripMenuTarget, Pick, PointerGesture, Tool, ToolContext, ToolOverlay } from "./tool";
import { parseLengthChange, parseTypedInput, resolveTypedInput } from "./typedInput";

/**
 * The select tool (roadmap T-00: the last legacy tool, moved out of
 * Viewport.tsx's switch). It is the one tool whose press starts a *drag
 * gesture*, so it uses the framework's `press/dragMove/release` hooks
 * rather than `pick`, and reports what to draw through `overlay()`.
 *
 * Gestures, decided on press:
 *  - a constraint mark: select what it holds (no drag);
 *  - a grip of a selected entity (T-27): drag it, one `update-entity`;
 *  - the rotate handle of a whole-group selection: turn it;
 *  - Alt: lasso (or fence with the free-move modifier) selection;
 *  - an entity (cycling through stacked ones on a repeat click): select it
 *    and drag-move the selection. Pressing one member of a bigger
 *    multi-selection KEEPS the selection so a drag moves them all, and only
 *    collapses to that item on a release that did not move;
 *  - empty space: window/crossing box, or a plain click that clears.
 */

/** Fixed pixel offset above a selected group's bounding box where its rotate handle is hit-tested (renderer.ts draws it; keep in step). */
const GROUP_HANDLE_OFFSET_PX = 26;
const GROUP_HANDLE_HIT_PX = 8;
/** How close (screen px) a press must be to a grip to grab it. */
const GRIP_HIT_PX = 7;

function groupHandleScreenPos(view: View, bb: { minX: number; maxX: number; maxY: number }): Point {
  const s = worldToScreen(view, { x: (bb.minX + bb.maxX) / 2, y: bb.maxY });
  return { x: s.x, y: s.y - GROUP_HANDLE_OFFSET_PX };
}

/** The "mouse.freeMove" modifier (Ctrl/⌘ by default, rebindable) held during a drag turns off position and angle snapping. */
function noSnap(g: PointerGesture): boolean {
  return matchesModifier(g, "mouse.freeMove");
}

/** Lasso direction: ending to the right of where it began means "only what I enclosed"; ending left means "anything I touched". */
export function freeSelectMode(points: readonly Point[]): BoxSelectMode {
  if (points.length < 2) return "window";
  return points[points.length - 1].x >= points[0].x ? "window" : "crossing";
}

/** The grip of a selected entity within reach of a screen point, nearest first. */
function findGrip(ctx: ToolContext, selection: EntityId[], screen: Point, view: View, touch: boolean): { entityId: EntityId; grip: Grip } | null {
  // Grips only show for small selections; a hundred selected entities would be a field of squares.
  if (selection.length === 0 || selection.length > 8) return null;
  const reach = touch ? GRIP_HIT_PX * 2 : GRIP_HIT_PX;
  let best: { entityId: EntityId; grip: Grip; d: number } | null = null;
  for (const id of selection) {
    const stored = ctx.doc.get(id);
    const entity = stored && shownEntity(stored);
    if (!entity) continue;
    for (const grip of gripsOf(entity)) {
      const d = dist(worldToScreen(view, grip.point), screen);
      if (d <= reach && (!best || d < best.d)) best = { entityId: id, grip, d };
    }
  }
  return best;
}

/** Every vertex of the selection — the anchors a snapped move can align. */
function selectionVertices(ctx: ToolContext, ids: EntityId[]): Point[] {
  const out: Point[] = [];
  for (const id of ids) {
    const stored = ctx.doc.get(id);
    const entity = stored && shownEntity(stored);
    if (!entity) continue;
    for (const p of entityPoints(entity)) out.push(p);
  }
  return out;
}

type Gesture =
  | { kind: "idle" }
  | {
      kind: "move";
      ids: EntityId[];
      startWorld: Point;
      startScreen: Point;
      dx: number;
      dy: number;
      /** Every vertex of the selection at grab time; a snapped move aligns whichever one lands closest to a target. */
      baseVertices: Point[];
      /** Ids to collapse the selection to if this turns out to be a click with no drag (see class doc), else null. */
      collapseTo: EntityId[] | null;
      palletSource?: EntityId;
      palletGap?: number;
      palletSupport?: EntityId;
    }
  | { kind: "rotate-group"; ids: EntityId[]; pivot: Point; startAngle: number; rotation: number }
  /** `preview` is what the drag would commit: the dragged entity, or every entity the solver moved on a constrained sketch (T-40). */
  | { kind: "grip"; entityId: EntityId; grip: Grip; startScreen: Point; preview: Entity[] }
  | { kind: "box-select"; startScreen: Point; startWorld: Point; currentWorld: Point; mode: BoxSelectMode; additive: boolean }
  | { kind: "free-select"; startScreen: Point; points: Point[]; additive: boolean; fence: boolean };

/** The model-space corners of the rectangle dragged between two screen points. */
const screenBox = (view: View, a: Point, b: Point): Point[] => [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map((p) => screenToWorld(view, p));

export class SelectTool implements Tool {
  id = "select" as const;
  plain = true;
  private g: Gesture = { kind: "idle" };
  /** T-27: an action picked from an end grip's menu, waiting for a point or a typed value. */
  private edit: (GripMenuTarget & { action: EndGripAction; preview: Entity[] }) | null = null;

  prompt() {
    return "";
  }
  busy() {
    return this.edit !== null;
  }
  anchor() {
    return null;
  }
  cancel(ctx: ToolContext) {
    this.g = { kind: "idle" };
    this.endGripEdit(ctx);
  }

  /** Starts an end grip's menu action: the end (or the radius) follows the pointer until a click or a typed value. */
  startGripEdit(ctx: ToolContext, target: GripMenuTarget, action: EndGripAction) {
    this.g = { kind: "idle" };
    this.edit = { ...target, action, preview: [] };
    ctx.select.setGripEdit({ ...target, action });
  }
  /** The value the action would give right now (length or radius, mm); null for a stretch. */
  gripEditValue(ctx: ToolContext): number | null {
    const edit = this.edit;
    const entity = edit && (edit.preview.find((p) => p.id === edit.entityId) ?? ctx.doc.get(edit.entityId));
    return entity && edit.action !== "stretch" ? endGripValue(entity, edit.action) : null;
  }
  private endGripEdit(ctx: ToolContext) {
    if (!this.edit) return;
    this.edit = null;
    ctx.select.setGripEdit(null);
  }
  /** What taking the edited grip to `to` would commit; [] when it can't go there. */
  private gripEditPreview(ctx: ToolContext, to: Point): Entity[] {
    const edit = this.edit;
    const entity = edit && ctx.doc.get(edit.entityId);
    if (!entity) return [];
    // A line's stretch is the plain grip drag, so on a constrained sketch the solver takes it.
    if (edit.action === "stretch" && entity.type === "line") return ctx.select.gripPreview(entity, { point: edit.point, kind: "end", index: edit.index }, to);
    const next = endGripTo(entity, edit.index, edit.action, to);
    return next ? [next] : [];
  }
  private gripEditTarget(ctx: ToolContext, world: Point, free: boolean): Point {
    return free ? world : findSnap(ctx.doc, ctx.select.view(), world, { exclude: [this.edit!.entityId], settings: useSnapSettings.getState().settings, shapeOf: shownEntity }).point;
  }
  private commitGripEdit(ctx: ToolContext, previews: Entity[], free: boolean): boolean {
    const edit = this.edit;
    if (!edit || previews.length === 0) return false;
    const { entityId, point, index } = edit;
    this.endGripEdit(ctx);
    this.commitGrip(ctx, previews, entityId, edit.action === "stretch" ? { point, kind: "end", index } : null, free);
    return true;
  }
  /** Runs a grip edit as one undo step; `grip` names the point to tie to what it was dropped on, null for none. */
  private commitGrip(ctx: ToolContext, previews: Entity[], entityId: EntityId, grip: Grip | null, free: boolean) {
    const app = useApp.getState();
    // A drag-solve may move several entities: one batch, one undo step.
    const commands: Command[] = previews.map((entity) => ({ type: "update-entity" as const, entity }));
    // SK-06: a point dropped onto something in a sketch is tied to it (Ctrl drops it free).
    const edited = previews.find((p) => p.id === entityId);
    const ref = edited && grip && gripPointRef(edited, grip);
    if (edited && ref && app.autoConstrain && app.drawingMode === "sketch" && !free) {
      const moving = new Map(previews.map((p) => [p.id, p]));
      const others = ctx.doc.all().map((o) => moving.get(o.id) ?? o);
      for (const constraint of dragConstraints(edited, ref, others, ctx.doc.constraints())) commands.push({ type: "add-constraint", constraint });
    }
    ctx.select.executeRaw(commands.length === 1 ? commands[0] : { type: "batch", commands });
  }
  /** A typed value for the end grip action: a length (`40`, `+5`, `150%`), a radius, or a point for a stretch. */
  typed(ctx: ToolContext, text: string): boolean {
    const edit = this.edit;
    const entity = edit && ctx.doc.get(edit.entityId);
    if (!entity) return false;
    if (edit.action === "stretch") {
      const input = parseTypedInput(text, ctx.displayUnit());
      const now = edit.preview.find((p) => p.id === edit.entityId);
      const cursor = now ? gripsOf(now).find((g) => g.kind === "end" && g.index === edit.index)?.point : undefined;
      const to = input && resolveTypedInput(input, edit.point, cursor ?? null);
      return !!to && this.commitGripEdit(ctx, this.gripEditPreview(ctx, to), true);
    }
    const change = parseLengthChange(text, ctx.displayUnit());
    const next = change && endGripWithValue(entity, edit.index, edit.action, change);
    return !!next && this.commitGripEdit(ctx, [next], true);
  }
  pick() {}
  preview() {
    return [];
  }

  /**
   * T-27: hovering a polyline vertex grip, or a line / arc end grip, of the
   * selection opens its multifunction menu; dragging the grip still works.
   */
  hover(ctx: ToolContext, pick: Pick) {
    const host = ctx.select;
    if (this.edit) {
      if (!ctx.doc.get(this.edit.entityId)) return this.endGripEdit(ctx);
      const free = matchesModifier({ ...pick, metaKey: false }, "mouse.freeMove");
      this.edit = { ...this.edit, preview: this.gripEditPreview(ctx, this.gripEditTarget(ctx, pick.world, free)) };
      return;
    }
    if (this.g.kind !== "idle") {
      host.setGripMenu(null);
      return;
    }
    const view = host.view();
    const hit = findGrip(ctx, useApp.getState().selection, worldToScreen(view, pick.world), view, !!pick.touch);
    const entity = hit ? ctx.doc.get(hit.entityId) : undefined;
    const offers =
      !!entity &&
      (hit!.grip.kind === "choice" ||
        (entity.type === "polyline" && hit!.grip.kind === "vertex" && gripMenuActions(entity, hit!.grip.index).length > 0) ||
        (hit!.grip.kind === "end" && endGripActions(entity).length > 0));
    if (hit && offers) {
      host.setGripMenu({ entityId: hit.entityId, index: hit.grip.index, point: hit.grip.point });
    } else {
      host.setGripMenu(null);
    }
  }

  gestureActive() {
    return this.g.kind !== "idle";
  }
  abortGesture() {
    this.g = { kind: "idle" };
  }

  overlay(): ToolOverlay {
    const g = this.g;
    return {
      moveOffset: g.kind === "move" ? { dx: g.dx, dy: g.dy } : null,
      palletSupportId: g.kind === "move" ? g.palletSupport : undefined,
      rotating: g.kind === "rotate-group" ? { ids: g.ids, pivot: g.pivot, rotation: g.rotation } : null,
      gripPreview: g.kind === "grip" ? g.preview : (this.edit?.preview ?? []),
      freeSelect: g.kind === "free-select" ? { points: g.points, kind: g.fence ? "fence" : "lasso", mode: freeSelectMode(g.points) } : null,
      boxSelect:
        g.kind === "box-select"
          ? { start: g.startWorld, end: g.currentWorld, mode: g.mode }
          : null,
    };
  }

  press(ctx: ToolContext, e: PointerGesture) {
    const app = useApp.getState();
    const host = ctx.select;
    const view = host.view();
    const { screen, world } = e;
    const doc = ctx.doc;
    const touch = e.pointerType === "touch";

    if (this.edit) {
      const free = noSnap(e);
      const previews = this.gripEditPreview(ctx, this.gripEditTarget(ctx, world, free));
      if (!this.commitGripEdit(ctx, previews, free) && !doc.get(this.edit.entityId)) this.endGripEdit(ctx);
      return;
    }

    // A constraint mark is on top of everything: it is small, and the
    // geometry under it is reachable a pixel away.
    const glyph = host.glyphAt(screen);
    if (glyph) {
      const constraint = doc.constraints().find((c) => c.id === glyph);
      app.setHighlightedConstraint(glyph);
      if (constraint) app.setSelection(constraintEntityIds(constraint).filter((id) => !!doc.get(id)));
      this.g = { kind: "idle" };
      return;
    }
    app.setHighlightedConstraint(null);

    // A grip of a selected entity under the cursor beats everything else.
    const gripHit = findGrip(ctx, app.selection, screen, view, touch);
    if (gripHit) {
      // B-22: a visibility / lookup handle opens its list; there is nothing to drag.
      if (gripHit.grip.kind === "choice") {
        host.setGripMenu({ entityId: gripHit.entityId, index: gripHit.grip.index, point: gripHit.grip.point });
        this.g = { kind: "idle" };
        return;
      }
      this.g = { kind: "grip", entityId: gripHit.entityId, grip: gripHit.grip, startScreen: screen, preview: [] };
      return;
    }
    const groupId = wholeGroupSelected(doc, app.selection);
    const bb = groupId ? boundsOf(app.selection.map((id) => doc.get(id)).flatMap((ent) => (ent ? (shownEntity(ent) ?? []) : []))) : null;
    if (bb && dist(screen, groupHandleScreenPos(view, bb)) <= GROUP_HANDLE_HIT_PX) {
      const pivot = { x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2 };
      const startAngle = Math.atan2(world.y - pivot.y, world.x - pivot.x);
      this.g = { kind: "rotate-group", ids: app.selection, pivot, startAngle, rotation: 0 };
      return;
    }

    // Alt turns the drag into a freehand selection: a lasso, or a fence
    // while the no-snap modifier is also held. Checked before the hit
    // test, so a lasso can start over geometry in a crowded drawing.
    if (e.altKey) {
      this.g = {
        kind: "free-select",
        startScreen: screen,
        points: [world],
        additive: matchesModifier(e, "mouse.addToSelection"),
        fence: matchesModifier(e, "mouse.freeMove"),
      };
      return;
    }
    const hit = host.cyclingHit(world, screen);
    if (hit) {
      // Clicking any member of a group selects the whole group, unless it's currently "entered".
      const resolved = resolveSelection(doc, hit, app.enteredGroupId);
      let ids: EntityId[];
      let collapseTo: EntityId[] | null = null;
      if (matchesModifier(e, "mouse.addToSelection")) {
        const allSelected = resolved.every((id) => app.selection.includes(id));
        ids = allSelected ? app.selection.filter((id) => !resolved.includes(id)) : [...new Set([...app.selection, ...resolved])];
      } else {
        const alreadyExact = app.selection.length === resolved.length && resolved.every((id) => app.selection.includes(id));
        const isSubsetOfBigger = app.selection.length > resolved.length && resolved.every((id) => app.selection.includes(id));
        if (isSubsetOfBigger) {
          // Grabbed one member of a bigger multi-selection: keep the whole
          // selection so a drag moves everything together; only collapse
          // to just this item on release if it turns out to be a plain
          // click with no drag.
          ids = app.selection;
          collapseTo = resolved;
        } else {
          ids = alreadyExact ? app.selection : resolved;
        }
      }
      app.setSelection(ids);
      if (resolved.every((id) => ids.includes(id))) {
        const palletSource = ids.length === resolved.length && resolved.length > 1
          ? ids.map(id => doc.get(id)).find(isPalletProduct) : undefined;
        this.g = {
          kind: "move",
          ids,
          startWorld: world,
          startScreen: screen,
          collapseTo,
          dx: 0,
          dy: 0,
          baseVertices: selectionVertices(ctx, ids),
          palletSource: palletSource?.id,
          palletGap: palletSource && palletProductGap(palletSource, doc.all()),
        };
      }
    } else {
      // Nothing under the cursor: could be a plain click (clears the
      // selection on release) or the start of a window/crossing
      // drag-select — release decides based on how far it moved.
      this.g = {
        kind: "box-select",
        startScreen: screen,
        startWorld: world,
        currentWorld: world,
        mode: "window",
        additive: matchesModifier(e, "mouse.addToSelection"),
      };
    }
  }

  dragMove(ctx: ToolContext, e: PointerGesture) {
    const g = this.g;
    const view = ctx.select.view();
    const { world } = e;
    if (g.kind === "move") {
      const rawDx = world.x - g.startWorld.x;
      const rawDy = world.y - g.startWorld.y;
      const outline = g.palletSource ? ctx.doc.get(g.palletSource) : undefined;
      const source = isPalletProduct(outline) ? outline : undefined;
      const freeMove = noSnap(e);
      const palletProducts = source && !freeMove && dist(e.screen, g.startScreen) >= 4
        ? selectableEntities() : undefined;
      const palletSupport = source && palletProducts
        ? palletSupportAt(source, palletProducts, rawDx, rawDy) : undefined;
      // Snap the moved geometry itself, not the cursor: each axis is nudged so
      // some dragged vertex lands on some anchor's x / y. Hold Ctrl (or Alt) to
      // move completely free.
      const raw = { dx: rawDx, dy: rawDy };
      const snapped = freeMove || palletSupport ? raw
        : snapMovingSelection(ctx.doc, view, g.baseVertices, rawDx, rawDy, g.ids, shownEntity);
      const offset = source && palletProducts && !palletSupport && g.palletGap
        ? snapPalletGap(source, palletProducts, raw, snapped, g.palletGap, SNAP_PX / view.scale) : snapped;
      this.g = { ...g, ...offset, palletSupport };
    } else if (g.kind === "rotate-group") {
      const angle = Math.atan2(world.y - g.pivot.y, world.x - g.pivot.x);
      // Snap to 45° steps so a turned pallet still lines up; Ctrl frees it.
      const rotation = snapRotation(angle - g.startAngle, noSnap(e));
      this.g = { ...g, rotation };
    } else if (g.kind === "grip") {
      const entity = ctx.doc.get(g.entityId);
      if (entity) {
        // Snap to everything but the entity being edited; ortho/polar from the grip's other end for a line.
        const target = noSnap(e) ? world : findSnap(ctx.doc, view, world, { exclude: [entity.id], settings: useSnapSettings.getState().settings, shapeOf: shownEntity }).point;
        this.g = { ...g, preview: ctx.select.gripPreview(entity, g.grip, target) };
      }
    } else if (g.kind === "free-select") {
      // One point per move event is more than the shape needs; thin as we go
      // so a long lasso stays a few dozen edges rather than a few hundred.
      const last = g.points[g.points.length - 1];
      if (dist(last, world) > 2 / view.scale) g.points.push(world);
      this.g = { ...g };
    } else if (g.kind === "box-select") {
      this.g = { ...g, currentWorld: world, mode: e.screen.x >= g.startScreen.x ? "window" : "crossing" };
    }
  }

  release(ctx: ToolContext, e: PointerGesture) {
    const g = this.g;
    const app = useApp.getState();
    const touch = e.pointerType === "touch";
    this.g = { kind: "idle" };
    if (g.kind === "free-select") {
      const path = simplifyPath(g.points, 2 / ctx.select.view().scale);
      const fence = g.fence || matchesModifier(e, "mouse.freeMove");
      const picked = fence ? entitiesCrossedByFence(selectableShapes(), path) : entitiesInPolygon(selectableShapes(), path, freeSelectMode(path));
      app.setSelection(g.additive ? [...new Set([...app.selection, ...picked])] : picked);
    } else if (g.kind === "box-select") {
      if (dist(e.screen, g.startScreen) < (touch ? 10 : 4)) {
        // Barely moved: treat as a plain click on empty canvas.
        if (!g.additive) app.setSelection([]);
      } else {
        const { startWorld: s, currentWorld: c } = g;
        const box = { minX: Math.min(s.x, c.x), maxX: Math.max(s.x, c.x), minY: Math.min(s.y, c.y), maxY: Math.max(s.y, c.y) };
        const mode: BoxSelectMode = e.screen.x >= g.startScreen.x ? "window" : "crossing";
        const view = ctx.select.view();
        // In a twisted window (L-07) the rectangle on screen is a turned one in the model.
        const picked = view.rot ? entitiesInPolygon(selectableShapes(), screenBox(view, g.startScreen, e.screen), mode) : entitiesInBox(selectableShapes(), box, mode);
        app.setSelection(g.additive ? [...new Set([...app.selection, ...picked])] : picked);
      }
    } else if (g.kind === "move") {
      const moved = dist(e.screen, g.startScreen) >= (touch ? 10 : 4);
      if (moved && g.palletSource && g.palletSupport && !noSnap(e)) {
        void runPluginCommand("pallet-planning.drop-product", [g.palletSource, g.palletSupport]).catch(error => console.warn(error));
      } else if (moved && (g.dx !== 0 || g.dy !== 0)) {
        ctx.select.executeRaw({ type: "move-entities", ids: g.ids, dx: g.dx, dy: g.dy });
      } else if (!moved && g.collapseTo) {
        // A plain click (no drag) on one member of a bigger selection: now
        // collapse down to just that item, as a click normally would.
        app.setSelection(g.collapseTo);
      }
    } else if (g.kind === "rotate-group") {
      if (Math.abs(g.rotation) > 1e-9) {
        ctx.select.executeRaw({ type: "transform-entities", ids: g.ids, pivot: g.pivot, rotation: g.rotation, dx: 0, dy: 0, scale: 1 });
      }
    } else if (g.kind === "grip") {
      const moved = dist(e.screen, g.startScreen) >= (touch ? 10 : 3);
      const previews = g.preview;
      if (moved && previews.length) {
        this.commitGrip(ctx, previews, g.entityId, g.grip, noSnap(e));
      }
    }
  }
}
