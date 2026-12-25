import type { Entity, Point, SplineEntity } from "@sketchor/core";
import {
  arcFrom3Points,
  arcFromCenterStartEnd,
  arcPointAt,
  arcSlot,
  bulgeFrom3Points,
  bulgeToArc,
  circleFrom2Points,
  circleFrom3Points,
  circleTangentToTwo,
  dist,
  ellipseFromAxes,
  ellipseParamOfPoint,
  isoCircle,
  isoRadiusThrough,
  type IsoPlane,
  clampedUniformKnots,
  fitSpline,
  type SplineFitOptions,
  newEntityId,
  nextEntityName,
  rectFrom3Points,
  rectFromCenter,
  roundedRect,
  roundedRectConstraints,
  insetRect,
  regularPolygon,
  regularPolygonByEdge,
  straightSlot,
  tangentArc,
} from "@sketchor/core";
import { parseLength } from "./typedInput";
import { layerProp, type Pick, type Tool, type ToolContext } from "./tool";
import { t } from "../i18n";

/**
 * The drawing tools, one state machine each. Behaviour is unchanged from
 * the pre-framework Viewport switch for line/polyline/rectangle/circle/
 * point (that's the regression test); arc is new (roadmap T-01) and the
 * polyline gained arc legs (T-03).
 */

const PREVIEW = "preview";

/* --------------------------------- line ---------------------------------- */

/**
 * Chained lines: each click ends one segment and starts the next. Tab
 * switches to construction-line mode (T-07): two points fix an infinite
 * dashed line that snaps like geometry but never exports.
 */
export class LineTool implements Tool {
  readonly id = "line" as const;
  infinite = false;
  private start: Point | null = null;

  prompt(): string {
    if (this.infinite) return this.start ? t("line.xlineSecond") : t("line.xlineFirst");
    return this.start ? t("line.next") : t("line.first");
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    this.infinite = !this.infinite;
    this.start = null;
    ctx.redraw();
    return true;
  }
  busy(): boolean {
    return this.start !== null;
  }
  anchor(): Point | null {
    return this.start;
  }
  cancel(): void {
    this.start = null;
  }
  pick(ctx: ToolContext, p: Pick): void {
    if (this.start && dist(this.start, p.point) > 0) {
      ctx.execute({
        type: "add-entity",
        entity: {
          id: newEntityId(),
          type: "line",
          name: nextEntityName(ctx.doc, "line"),
          ...layerProp(ctx.activeLayer()),
          a: this.start,
          b: p.point,
          ...(this.infinite ? { infinite: true } : {}),
        },
      });
      // A construction line is one shot; ordinary lines chain.
      this.start = this.infinite ? null : p.point;
      return;
    }
    this.start = p.point;
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!this.start || !cursor) return [];
    return [{ id: PREVIEW, type: "line", a: this.start, b: cursor, ...(this.infinite ? { infinite: true } : {}) }];
  }
}

/* -------------------------------- polyline -------------------------------- */

/**
 * Polyline: click each vertex; Enter or double-click finishes, C closes,
 * Backspace drops the last vertex. `A` switches the next leg to an arc
 * (AutoCAD PLINE's Arc option): the leg is then placed with two clicks —
 * a point the arc passes through, then its end — and stored as a bulge;
 * `L` goes back to straight legs. A tangent arc (`T`) continues smoothly
 * from the previous leg with one click.
 */
export class PolylineTool implements Tool {
  readonly id = "polyline" as const;
  private points: Point[] = [];
  private bulges: number[] = [];
  private mode: "line" | "arc" | "tangent" = "line";
  /** In 3-point arc mode, the "through" point once picked. */
  private via: Point | null = null;

  prompt(): string {
    if (this.points.length === 0) return t("polyline.first");
    const finish = t("polyline.finish");
    if (this.mode === "arc") return this.via ? t("polyline.arcEnd", { finish }) : t("polyline.arcVia", { finish });
    if (this.mode === "tangent") return t("polyline.tangentEnd", { finish });
    return t("polyline.next", { finish });
  }
  busy(): boolean {
    return this.points.length > 0;
  }
  anchor(): Point | null {
    return this.points[this.points.length - 1] ?? null;
  }
  cancel(): void {
    this.points = [];
    this.bulges = [];
    this.via = null;
    this.mode = "line";
  }

  pick(ctx: ToolContext, p: Pick): void {
    const last = this.anchor();
    if (!last) {
      this.points = [p.point];
      this.bulges = [];
      return;
    }
    if (dist(last, p.point) === 0 && this.mode !== "arc") return; // repeat click on the vertex just placed (double-click finishes)
    if (this.mode === "arc") {
      if (!this.via) {
        if (dist(last, p.point) > 0) this.via = p.point;
        return;
      }
      this.points.push(p.point);
      this.bulges.push(bulgeFrom3Points(last, this.via, p.point));
      this.via = null;
      return;
    }
    if (this.mode === "tangent") {
      const t = this.outgoingTangent();
      const arc = t ? tangentArc(last, t, p.point) : null;
      this.points.push(p.point);
      this.bulges.push(arc ? this.bulgeOf(last, p.point, arc) : 0);
      return;
    }
    this.points.push(p.point);
    this.bulges.push(0);
  }

  doubleClick(ctx: ToolContext): boolean {
    this.finish(ctx, false);
    return true;
  }

  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (this.points.length === 0) return false;
    const k = e.key.toLowerCase();
    if (e.key === "Enter") {
      this.finish(ctx, false);
      return true;
    }
    if (k === "c" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      this.finish(ctx, true);
      return true;
    }
    if (e.key === "Backspace") {
      if (this.via) this.via = null;
      else {
        this.points.pop();
        this.bulges.pop();
      }
      if (this.points.length === 0) this.cancel();
      ctx.redraw();
      return true;
    }
    if (k === "a" && !e.ctrlKey && !e.metaKey) {
      this.mode = "arc";
      this.via = null;
      ctx.redraw();
      return true;
    }
    if (k === "t" && !e.ctrlKey && !e.metaKey) {
      this.mode = "tangent";
      this.via = null;
      ctx.redraw();
      return true;
    }
    if (k === "l" && !e.ctrlKey && !e.metaKey) {
      this.mode = "line";
      this.via = null;
      ctx.redraw();
      return true;
    }
    return false;
  }

  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (this.points.length === 0) return [];
    const points = [...this.points];
    const bulges = [...this.bulges];
    const last = points[points.length - 1];
    if (cursor && dist(last, cursor) > 0) {
      if (this.mode === "arc" && this.via) {
        points.push(cursor);
        bulges.push(bulgeFrom3Points(last, this.via, cursor));
      } else if (this.mode === "tangent") {
        const t = this.outgoingTangent();
        const arc = t ? tangentArc(last, t, cursor) : null;
        points.push(cursor);
        bulges.push(arc ? this.bulgeOf(last, cursor, arc) : 0);
      } else {
        points.push(cursor);
        bulges.push(0);
      }
    }
    if (points.length < 2) return [];
    const hasArc = bulges.some((b) => b !== 0);
    return [{ id: PREVIEW, type: "polyline", points, closed: false, ...(hasArc ? { bulges } : {}) }];
  }

  /** Commits the polyline (needs 2+ vertices) and resets. */
  private finish(ctx: ToolContext, closed: boolean): void {
    if (this.points.length >= 2) {
      const hasArc = this.bulges.some((b) => b !== 0);
      const bulges = closed ? [...this.bulges, 0] : this.bulges;
      ctx.execute({
        type: "add-entity",
        entity: {
          id: newEntityId(),
          type: "polyline",
          name: nextEntityName(ctx.doc, "polyline"),
          ...layerProp(ctx.activeLayer()),
          points: this.points,
          closed: closed && this.points.length >= 3,
          ...(hasArc ? { bulges } : {}),
        },
      });
    }
    this.cancel();
    ctx.redraw();
  }

  /** Direction the previous leg arrives at the last vertex with (unit), for a tangent continuation. */
  private outgoingTangent(): Point | null {
    const n = this.points.length;
    if (n < 2) return null;
    const a = this.points[n - 2];
    const b = this.points[n - 1];
    const bulge = this.bulges[n - 2] ?? 0;
    const arc = bulgeToArc(a, b, bulge);
    if (arc) {
      // Tangent at the arc's end: perpendicular to the radius, in the sweep direction.
      const end = arcPointAt(arc.center, arc.radius, arc.endAngle);
      const rx = end.x - arc.center.x;
      const ry = end.y - arc.center.y;
      return arc.ccw ? { x: -ry, y: rx } : { x: ry, y: -rx };
    }
    return { x: b.x - a.x, y: b.y - a.y };
  }

  private bulgeOf(a: Point, b: Point, arc: { center: Point; radius: number; ccw: boolean }): number {
    // Via = the arc's midpoint, which bulgeFrom3Points turns back into the same arc.
    const sa = Math.atan2(a.y - arc.center.y, a.x - arc.center.x);
    const ea = Math.atan2(b.y - arc.center.y, b.x - arc.center.x);
    let sweep = arc.ccw ? ea - sa : sa - ea;
    sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const midAngle = arc.ccw ? sa + sweep / 2 : sa - sweep / 2;
    return bulgeFrom3Points(a, arcPointAt(arc.center, arc.radius, midAngle), b);
  }
}

/* -------------------------------- rectangle ------------------------------- */

/** The four corners of the axis-aligned rectangle between two opposite corners, clockwise from the min corner. */
export function rectFromCorners(a: Point, b: Point): Point[] {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

export type RectMode = "corners" | "center" | "3-point" | "rounded" | "frame";
const RECT_MODES: RectMode[] = ["corners", "center", "3-point", "rounded", "frame"];

/**
 * Rectangle (T-05): two opposite corners (default), center + corner, or
 * three points for a rotated one (edge start, edge end, width side). Tab
 * cycles the mode.
 */
export class RectangleTool implements Tool {
  readonly id = "rectangle" as const;
  mode: RectMode = "corners";
  private picks: Point[] = [];
  /** Remembered corner radius (rounded) and wall thickness (frame), mm. */
  radius = 5;
  thickness = 5;
  private kept: Point | null = null;

  /** The first pick: the corner, the centre or the first edge's start. */
  quickEditKeep(): Point | null {
    return this.kept;
  }

  prompt(): string {
    const modes = t("rect.modes");
    const n = this.picks.length;
    if (this.mode === "rounded") return n === 0 ? t("rect.rounded", { radius: this.radius, modes }) : t("common.oppositeCorner");
    if (this.mode === "frame") return n === 0 ? t("rect.frame", { thickness: this.thickness, modes }) : t("common.oppositeCorner");
    if (this.mode === "center") return n === 0 ? t("rect.center", { modes }) : t("rect.centerCorner");
    if (this.mode === "3-point") {
      return n === 0 ? t("rect.rotated", { modes }) : n === 1 ? t("rect.rotatedEdge") : t("rect.rotatedWidth");
    }
    return n === 0 ? t("rect.first", { modes }) : t("common.oppositeCorner");
  }
  busy(): boolean {
    return this.picks.length > 0;
  }
  anchor(): Point | null {
    return this.picks[this.picks.length - 1] ?? null;
  }
  cancel(): void {
    this.picks = [];
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    this.mode = RECT_MODES[(RECT_MODES.indexOf(this.mode) + (e.shiftKey ? RECT_MODES.length - 1 : 1)) % RECT_MODES.length];
    this.cancel();
    ctx.redraw();
    return true;
  }
  typed(ctx: ToolContext, text: string): boolean {
    if (this.picks.length > 0 || (this.mode !== "rounded" && this.mode !== "frame")) return false;
    const v = parseLength(text, ctx.displayUnit());
    if (v === null || v <= 0) return false;
    if (this.mode === "rounded") this.radius = v;
    else this.thickness = v;
    ctx.redraw();
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    const last = this.anchor();
    if (last && dist(last, p.point) === 0) return;
    this.picks.push(p.point);
    const needed = this.mode === "3-point" ? 3 : 2;
    if (this.picks.length < needed) return;
    const shapes = this.outlines(this.picks);
    if (shapes.length === 0) {
      this.picks.pop();
      return;
    }
    const name = nextEntityName(ctx.doc, "polyline");
    // A frame's second outline takes the next number; neither is in the document yet.
    const [, stem, n] = /^(.*?)(\d+)$/.exec(name) ?? [name, name, "0"];
    const commands = shapes.map((shape, i) => ({
      type: "add-entity" as const,
      entity: { id: newEntityId(), type: "polyline" as const, name: i ? `${stem}${Number(n) + i}` : name, ...layerProp(ctx.activeLayer()), ...shape, closed: true },
    }));
    this.kept = this.picks[0];
    // SK-15: in Sketch mode it stays a rounded rectangle when its sides are moved or sized.
    const constraints = this.mode === "rounded" && ctx.drawingMode?.() === "sketch" ? commands.flatMap((c) => roundedRectConstraints(c.entity)) : [];
    if (constraints.length) ctx.commit([...commands, ...constraints.map((constraint) => ({ type: "add-constraint" as const, constraint }))]);
    else ctx.execute(commands.length === 1 ? commands[0] : { type: "batch", commands });
    this.picks = [];
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (this.picks.length === 0 || !cursor) return [];
    const shapes = this.outlines([...this.picks, cursor]);
    if (shapes.length) return shapes.map((shape, i) => ({ id: i ? `${PREVIEW}-${i}` : PREVIEW, type: "polyline", ...shape, closed: true }));
    if (this.mode === "3-point" && this.picks.length === 1) return [{ id: PREVIEW, type: "line", a: this.picks[0], b: cursor }];
    return [];
  }
  /** The closed outlines the picks make: one, or two for a frame. */
  private outlines(picks: Point[]): { points: Point[]; bulges?: number[] }[] {
    const corners = this.resolve(picks);
    if (!corners) return [];
    if (this.mode === "rounded") {
      const rounded = roundedRect(corners, this.radius);
      return rounded ? [rounded] : [];
    }
    if (this.mode === "frame") {
      const inner = insetRect(corners, this.thickness);
      return inner ? [{ points: corners }, { points: inner }] : [];
    }
    return [{ points: corners }];
  }
  private resolve(picks: Point[]): Point[] | null {
    if (this.mode === "center") return picks.length >= 2 ? rectFromCenter(picks[0], picks[1]) : null;
    if (this.mode === "3-point") return picks.length >= 3 ? rectFrom3Points(picks[0], picks[1], picks[2]) : null;
    if (picks.length < 2 || dist(picks[0], picks[1]) === 0) return null;
    return rectFromCorners(picks[0], picks[1]);
  }
}

/* --------------------------------- circle --------------------------------- */

export type CircleMode = "center-radius" | "center-diameter" | "2-point" | "3-point" | "tan-tan-radius";

/**
 * Circle (T-02): center + radius (default; type the radius), center +
 * diameter, two diameter ends, three points, or tangent to two entities
 * with a typed radius (AutoCAD TTR — the picks say which side). Tab cycles.
 */
export class CircleTool implements Tool {
  readonly id = "circle" as const;
  mode: CircleMode = "center-radius";
  /** Remembered TTR radius. */
  ttrRadius = 0;
  private picks: Point[] = [];
  private tangents: Entity[] = [];
  private message: string | null = null;

  prompt(ctx: ToolContext): string {
    if (this.message) return this.message;
    const modes = t("circle.modes");
    const n = this.picks.length;
    switch (this.mode) {
      case "center-diameter":
        return n === 0 ? t("circle.diameterCenter", { modes }) : t("circle.diameterValue");
      case "2-point":
        return n === 0 ? t("circle.twoFirst", { modes }) : t("circle.twoSecond");
      case "3-point":
        return n === 0 ? t("circle.threeFirst", { modes }) : n === 1 ? t("circle.threeSecond") : t("circle.threeThird");
      case "tan-tan-radius": {
        const radius = this.ttrRadius > 0 ? t("common.radius", { value: this.ttrRadius }) : t("circle.typeRadius");
        return this.tangents.length === 0 ? t("circle.tangentFirst", { radius, modes }) : t("circle.tangentSecond");
      }
      default:
        return n === 0 ? t("circle.center", { modes }) : t("circle.radius");
    }
  }
  busy(): boolean {
    return this.picks.length > 0 || this.tangents.length > 0;
  }
  anchor(): Point | null {
    return this.picks[0] ?? null;
  }
  cancel(): void {
    this.picks = [];
    this.tangents = [];
    this.message = null;
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    const order: CircleMode[] = ["center-radius", "center-diameter", "2-point", "3-point", "tan-tan-radius"];
    this.mode = order[(order.indexOf(this.mode) + (e.shiftKey ? order.length - 1 : 1)) % order.length];
    this.cancel();
    ctx.redraw();
    return true;
  }
  typed(ctx: ToolContext, text: string): boolean {
    // A bare number is the radius / diameter for the modes where that's what's being asked.
    const v = parseLength(text, ctx.displayUnit());
    if (v === null || v <= 0) return false;
    if (this.mode === "tan-tan-radius") {
      this.ttrRadius = v;
      this.message = null;
      return true;
    }
    if (this.picks.length !== 1 || (this.mode !== "center-radius" && this.mode !== "center-diameter")) return false;
    this.commit(ctx, this.picks[0], this.mode === "center-diameter" ? v / 2 : v);
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    this.message = null;
    if (this.mode === "tan-tan-radius") {
      if (this.ttrRadius <= 0) {
        this.message = t("circle.radiusFirst");
        return;
      }
      const ids = ctx.hitTest(p.world);
      const e = ids.map((id) => ctx.doc.get(id)).find((en): en is Entity => !!en && (en.type === "line" || en.type === "circle" || en.type === "arc"));
      if (!e) return;
      this.tangents.push(e);
      this.picks.push(p.world);
      if (this.tangents.length < 2) return;
      const c = circleTangentToTwo(this.tangents[0], this.tangents[1], this.ttrRadius, this.picks[0], this.picks[1]);
      if (c) this.commit(ctx, c.center, c.radius);
      else this.message = t("circle.noTangent");
      this.picks = [];
      this.tangents = [];
      return;
    }
    const last = this.picks[this.picks.length - 1];
    if (last && dist(last, p.point) === 0) return;
    this.picks.push(p.point);
    const c = this.resolve(this.picks);
    const needed = this.mode === "3-point" ? 3 : 2;
    if (this.picks.length < needed) return;
    if (c) this.commit(ctx, c.center, c.radius);
    else this.picks.pop();
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!cursor || this.picks.length === 0 || this.mode === "tan-tan-radius") return [];
    const c = this.resolve([...this.picks, cursor]);
    if (c) return [{ id: PREVIEW, type: "circle", center: c.center, radius: c.radius }];
    if (this.mode === "3-point" && this.picks.length === 1) return [{ id: PREVIEW, type: "line", a: this.picks[0], b: cursor }];
    return [];
  }
  private resolve(picks: Point[]): { center: Point; radius: number } | null {
    switch (this.mode) {
      case "center-radius": {
        const r = picks.length >= 2 ? dist(picks[0], picks[1]) : 0;
        return r > 0 ? { center: picks[0], radius: r } : null;
      }
      case "center-diameter": {
        const d = picks.length >= 2 ? dist(picks[0], picks[1]) : 0;
        return d > 0 ? { center: picks[0], radius: d / 2 } : null;
      }
      case "2-point":
        return picks.length >= 2 ? circleFrom2Points(picks[0], picks[1]) : null;
      case "3-point":
        return picks.length >= 3 ? circleFrom3Points(picks[0], picks[1], picks[2]) : null;
      default:
        return null;
    }
  }
  private commit(ctx: ToolContext, center: Point, radius: number): void {
    ctx.execute({
      type: "add-entity",
      entity: { id: newEntityId(), type: "circle", name: nextEntityName(ctx.doc, "circle"), ...layerProp(ctx.activeLayer()), center, radius },
    });
    this.picks = [];
    this.tangents = [];
  }
}

/* ---------------------------------- point --------------------------------- */

export class PointTool implements Tool {
  readonly id = "point" as const;
  prompt(): string {
    return t("point.click");
  }
  busy(): boolean {
    return false;
  }
  anchor(): Point | null {
    return null;
  }
  cancel(): void {}
  pick(ctx: ToolContext, p: Pick): void {
    ctx.execute({
      type: "add-entity",
      entity: {
        id: newEntityId(),
        type: "point",
        name: nextEntityName(ctx.doc, "point"),
        ...layerProp(ctx.activeLayer()),
        p: p.point,
      },
    });
  }
  preview(): Entity[] {
    return [];
  }
}

/* --------------------------------- polygon -------------------------------- */

/* --------------------------------- ellipse -------------------------------- */

export type EllipseMode = "axis-end" | "center" | "arc" | "iso-top" | "iso-left" | "iso-right";

const isoPlaneOf = (m: EllipseMode): IsoPlane | null => (m === "iso-top" ? "top" : m === "iso-left" ? "left" : m === "iso-right" ? "right" : null);

/**
 * Ellipse (C-05), AutoCAD's ELLIPSE: axis-end — the two ends of one axis,
 * then a point at the other half-axis's distance from the centre; center —
 * the centre, one axis end, then that other distance; arc — the centre
 * version, then the start and end of an elliptical arc. A bare number at the
 * last distance step is that half-axis. Whichever axis is longer becomes the
 * major, so pulling the third pick past the first turns the ellipse over.
 * Tab cycles.
 */
export class EllipseTool implements Tool {
  readonly id = "ellipse" as const;
  mode: EllipseMode = "axis-end";
  private picks: Point[] = [];

  prompt(): string {
    const modes = t("ellipse.modes");
    const n = this.picks.length;
    const plane = isoPlaneOf(this.mode);
    if (plane) return n === 0 ? t(plane === "top" ? "ellipse.isoTop" : plane === "left" ? "ellipse.isoLeft" : "ellipse.isoRight", { modes }) : t("ellipse.isoRadius");
    if (n === 0) return this.mode === "axis-end" ? t("ellipse.axisEnd", { modes }) : t(this.mode === "arc" ? "ellipse.arcCenter" : "ellipse.center", { modes });
    if (n === 1) return this.mode === "axis-end" ? t("ellipse.axisOther") : t("ellipse.axisOne");
    if (n === 2) return t("ellipse.minor");
    return n === 3 ? t("ellipse.arcStart") : t("ellipse.arcEnd");
  }
  busy(): boolean {
    return this.picks.length > 0;
  }
  anchor(): Point | null {
    return this.picks.length >= 2 ? this.centre() : (this.picks[0] ?? null);
  }
  cancel(): void {
    this.picks = [];
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    const order: EllipseMode[] = ["axis-end", "center", "arc", "iso-top", "iso-left", "iso-right"];
    this.mode = order[(order.indexOf(this.mode) + (e.shiftKey ? order.length - 1 : 1)) % order.length];
    this.cancel();
    ctx.redraw();
    return true;
  }
  typed(ctx: ToolContext, text: string): boolean {
    const plane = isoPlaneOf(this.mode);
    if (plane) {
      // C-05: a typed number after the centre is the isometric radius.
      if (this.picks.length !== 1) return false;
      const r = parseLength(text, ctx.displayUnit());
      const g = r !== null ? isoCircle(this.picks[0], r, plane) : null;
      if (!g) return false;
      this.add(ctx, g);
      this.picks = [];
      return true;
    }
    if (this.picks.length !== 2) return false;
    const v = parseLength(text, ctx.displayUnit());
    if (v === null || v <= 0) return false;
    const base = this.base();
    if (!base) return false;
    // A typed distance is the other half-axis, along the axis' perpendicular — same as picking there.
    const dx = base.axisEnd.x - base.center.x;
    const dy = base.axisEnd.y - base.center.y;
    const l = Math.hypot(dx, dy) || 1;
    this.pick(ctx, { point: { x: base.center.x - (dy / l) * v, y: base.center.y + (dx / l) * v }, world: base.center, snap: null, shiftKey: false, ctrlKey: false, altKey: false });
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    const last = this.picks[this.picks.length - 1];
    if (last && dist(last, p.point) === 0) return;
    this.picks.push(p.point);
    const n = this.picks.length;
    const plane = isoPlaneOf(this.mode);
    if (plane) {
      if (n === 2) {
        const g = isoCircle(this.picks[0], isoRadiusThrough(this.picks[0], this.picks[1], plane), plane);
        if (g) this.add(ctx, g);
        this.picks = [];
      }
      return;
    }
    if (n === 3 && this.mode !== "arc") this.commit(ctx);
    else if (n === 5) this.commit(ctx);
  }
  private base(): { center: Point; axisEnd: Point } | null {
    if (this.picks.length < 2) return null;
    const [a, b] = this.picks;
    return this.mode === "axis-end" ? { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, axisEnd: b } : { center: a, axisEnd: b };
  }
  private centre(): Point {
    return this.base()?.center ?? this.picks[0];
  }
  private geometry(third: Point) {
    const base = this.base();
    return base ? ellipseFromAxes(base.center, base.axisEnd, dist(base.center, third)) : null;
  }
  private commit(ctx: ToolContext): void {
    const g = this.geometry(this.picks[2]);
    if (g && this.mode === "arc" && this.picks.length === 5) {
      const start = ellipseParamOfPoint(g, this.picks[3]);
      let end = ellipseParamOfPoint(g, this.picks[4]);
      if (end <= start + 1e-9) end += Math.PI * 2;
      this.add(ctx, { ...g, start, end });
    } else if (g && this.mode !== "arc") {
      this.add(ctx, g);
    }
    this.picks = [];
  }
  private add(ctx: ToolContext, g: { center: Point; majorAxis: Point; ratio: number; start: number; end: number }): void {
    ctx.execute({
      type: "add-entity",
      entity: { id: newEntityId(), type: "ellipse", name: nextEntityName(ctx.doc, "ellipse"), ...layerProp(ctx.activeLayer()), ...g },
    });
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!cursor || this.picks.length === 0) return [];
    const n = this.picks.length;
    const plane = isoPlaneOf(this.mode);
    if (plane) {
      const g = isoCircle(this.picks[0], isoRadiusThrough(this.picks[0], cursor, plane), plane);
      return g ? [{ id: PREVIEW, type: "ellipse", ...g }, { id: PREVIEW + "-r", type: "line", a: this.picks[0], b: cursor }] : [];
    }
    if (n === 1) return [{ id: PREVIEW, type: "line", a: this.picks[0], b: cursor }];
    if (n === 2) {
      const g = this.geometry(cursor);
      const base = this.base()!;
      const axis: Entity = { id: PREVIEW + "-axis", type: "line", a: { x: 2 * base.center.x - base.axisEnd.x, y: 2 * base.center.y - base.axisEnd.y }, b: base.axisEnd };
      return g ? [{ id: PREVIEW, type: "ellipse", ...g }, axis] : [axis];
    }
    const g = this.geometry(this.picks[2]);
    if (!g) return [];
    const full: Entity = { id: PREVIEW + "-full", type: "ellipse", ...g };
    if (n === 3) return [full, { id: PREVIEW, type: "line", a: g.center, b: cursor }];
    const start = ellipseParamOfPoint(g, this.picks[3]);
    let end = ellipseParamOfPoint(g, cursor);
    if (end <= start + 1e-9) end += Math.PI * 2;
    return [full, { id: PREVIEW, type: "ellipse", ...g, start, end }];
  }
}

export type PolygonMode = "inscribed" | "circumscribed" | "edge";

/**
 * Regular polygon (T-04). Type the number of sides first (remembered),
 * then center + vertex (inscribed, default), center + edge midpoint
 * (circumscribed — across-flats), or two ends of one edge. Tab cycles.
 */
export class PolygonTool implements Tool {
  readonly id = "polygon" as const;
  sides = 6;
  mode: PolygonMode = "inscribed";
  private picks: Point[] = [];

  prompt(): string {
    const modes = t("polygon.modes");
    if (this.picks.length === 0) return t(this.mode === "edge" ? "polygon.firstEdge" : "polygon.firstCenter", { count: this.sides, modes });
    if (this.mode === "edge") return t("polygon.edgeEnd");
    return this.mode === "inscribed" ? t("polygon.vertex") : t("polygon.edgeMiddle");
  }
  busy(): boolean {
    return this.picks.length > 0;
  }
  anchor(): Point | null {
    return this.picks[0] ?? null;
  }
  cancel(): void {
    this.picks = [];
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    const order: PolygonMode[] = ["inscribed", "circumscribed", "edge"];
    this.mode = order[(order.indexOf(this.mode) + (e.shiftKey ? 2 : 1)) % 3];
    this.cancel();
    ctx.redraw();
    return true;
  }
  typed(_ctx: ToolContext, text: string): boolean {
    if (this.picks.length > 0) return false; // a length now → handled as a point along the cursor
    const n = Number(text.trim());
    if (!Number.isInteger(n) || n < 3 || n > 1024) return false;
    this.sides = n;
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    const last = this.picks[this.picks.length - 1];
    if (last && dist(last, p.point) === 0) return;
    this.picks.push(p.point);
    if (this.picks.length < 2) return;
    const points = this.resolve(this.picks);
    if (points) {
      ctx.execute({
        type: "add-entity",
        entity: { id: newEntityId(), type: "polyline", name: nextEntityName(ctx.doc, "polyline"), ...layerProp(ctx.activeLayer()), points, closed: true },
      });
      this.picks = [];
    } else {
      this.picks.pop();
    }
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!cursor || this.picks.length === 0) return [];
    const points = this.resolve([this.picks[0], cursor]);
    return points ? [{ id: PREVIEW, type: "polyline", points, closed: true }] : [];
  }
  private resolve(picks: Point[]): Point[] | null {
    if (this.mode === "edge") return regularPolygonByEdge(picks[0], picks[1], this.sides);
    return regularPolygon(picks[0], picks[1], this.sides, this.mode === "inscribed");
  }
}

/* ---------------------------------- slot ---------------------------------- */

export type SlotMode = "straight" | "arc";

/**
 * Slot (T-06): straight — the two centres, then the width (typed, or a
 * point at half the width from the centreline); arc — center, a point on
 * the centreline arc, its end, then the width. One closed polyline with
 * bulged caps. Tab cycles.
 */
export class SlotTool implements Tool {
  readonly id = "slot" as const;
  mode: SlotMode = "straight";
  /** Remembered width; 0 = ask. */
  width = 0;
  private picks: Point[] = [];

  prompt(): string {
    const modes = t("slot.modes");
    const n = this.picks.length;
    if (this.mode === "arc") {
      if (n === 0) return t("slot.arcCenter", { modes });
      if (n === 1) return t("slot.arcStart");
      if (n === 2) return t("slot.arcEnd");
      return t("slot.width");
    }
    if (n === 0) return t("slot.first", { modes });
    if (n === 1) return t("slot.second");
    return t("slot.width");
  }
  busy(): boolean {
    return this.picks.length > 0;
  }
  anchor(): Point | null {
    return this.picks[this.picks.length - 1] ?? null;
  }
  cancel(): void {
    this.picks = [];
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    this.mode = this.mode === "straight" ? "arc" : "straight";
    this.cancel();
    ctx.redraw();
    return true;
  }
  typed(ctx: ToolContext, text: string): boolean {
    const centres = this.mode === "arc" ? 3 : 2;
    if (this.picks.length !== centres) return false;
    const w = parseLength(text, ctx.displayUnit());
    if (w === null || w <= 0) return false;
    this.width = w;
    this.commit(ctx, w);
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    const centres = this.mode === "arc" ? 3 : 2;
    if (this.picks.length < centres) {
      const last = this.picks[this.picks.length - 1];
      if (last && dist(last, p.point) === 0) return;
      this.picks.push(p.point);
      return;
    }
    const w = this.widthFrom(p.point);
    if (w > 0) {
      this.width = w;
      this.commit(ctx, w);
    }
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (!cursor || this.picks.length === 0) return [];
    const centres = this.mode === "arc" ? 3 : 2;
    if (this.picks.length < centres) {
      // Centreline so far.
      if (this.mode === "arc" && this.picks.length === 2) {
        const a = this.centreArc([this.picks[0], this.picks[1], cursor]);
        return a ? [{ id: PREVIEW, type: "arc", ...a }] : [];
      }
      return [{ id: PREVIEW, type: "line", a: this.picks[this.picks.length - 1], b: cursor }];
    }
    const w = this.width > 0 && dist(cursor, this.picks[this.picks.length - 1]) === 0 ? this.width : this.widthFrom(cursor);
    const shape = this.build(w > 0 ? w : this.width);
    return shape ? [{ id: PREVIEW, type: "polyline", points: shape.points, bulges: shape.bulges, closed: true }] : [];
  }
  /** Twice the cursor's distance from the centreline. */
  private widthFrom(p: Point): number {
    if (this.mode === "arc") {
      const a = this.centreArc(this.picks);
      return a ? 2 * Math.abs(dist(p, a.center) - a.radius) : 0;
    }
    const [a, b] = this.picks;
    const l = dist(a, b);
    if (l < 1e-9) return 0;
    return 2 * Math.abs((-(b.y - a.y) * (p.x - a.x) + (b.x - a.x) * (p.y - a.y)) / l);
  }
  private centreArc(picks: Point[]): { center: Point; radius: number; startAngle: number; endAngle: number; ccw: boolean } | null {
    if (picks.length < 3) return null;
    const [c, s, e] = picks;
    const radius = dist(c, s);
    if (radius < 1e-9 || dist(c, e) < 1e-9) return null;
    return { center: c, radius, startAngle: Math.atan2(s.y - c.y, s.x - c.x), endAngle: Math.atan2(e.y - c.y, e.x - c.x), ccw: true };
  }
  private build(width: number): { points: Point[]; bulges: number[] } | null {
    if (width <= 0) return null;
    if (this.mode === "arc") {
      const a = this.centreArc(this.picks);
      return a ? arcSlot(a.center, a.radius, a.startAngle, a.endAngle, width) : null;
    }
    return straightSlot(this.picks[0], this.picks[1], width);
  }
  private commit(ctx: ToolContext, width: number): void {
    const shape = this.build(width);
    if (!shape) return;
    ctx.execute({
      type: "add-entity",
      entity: {
        id: newEntityId(),
        type: "polyline",
        name: nextEntityName(ctx.doc, "polyline"),
        ...layerProp(ctx.activeLayer()),
        points: shape.points,
        closed: true,
        bulges: shape.bulges,
      },
    });
    this.picks = [];
  }
}

/* ----------------------------------- arc ---------------------------------- */

export type ArcMode = "3-point" | "center" | "tangent";

/**
 * Arc tool (T-01). Modes, cycled with Tab while the tool is active (a
 * letter would collide with the tool shortcuts and a digit with typed
 * coordinates):
 *  - 3-point (default): start, end, then a point the arc passes through — Onshape's arc.
 *  - center: center, start, then the end direction; counterclockwise, Shift-click for clockwise.
 *  - tangent: continues from the end of the nearest line/arc to the click, then one click for the end point.
 */
export class ArcTool implements Tool {
  readonly id = "arc" as const;
  mode: ArcMode = "3-point";
  private picks: Point[] = [];
  /** Tangent mode: direction at the start. */
  private tangent: Point | null = null;

  prompt(): string {
    const n = this.picks.length;
    const modes = t("arc.modes");
    if (this.mode === "center") {
      return n === 0 ? t("arc.center", { modes }) : n === 1 ? t("arc.start") : t("arc.endClockwise");
    }
    if (this.mode === "tangent") {
      return n === 0 ? t("arc.tangent", { modes }) : t("arc.end");
    }
    return n === 0 ? t("arc.threeStart", { modes }) : n === 1 ? t("arc.end") : t("arc.threeOn");
  }
  busy(): boolean {
    return this.picks.length > 0;
  }
  anchor(): Point | null {
    // Tracking and relative input measure from the pick that makes sense
    // for the next one: the center for both picks of a center arc (a typed
    // length there is the radius); the start for a tangent arc's end. The
    // three-point arc's last pick is a point *on* the arc — constraining it
    // to rays from the end point would make it collinear with the chord —
    // so that pick tracks from nothing.
    if (this.mode === "3-point") return this.picks.length === 1 ? this.picks[0] : null;
    return this.picks[0] ?? null;
  }
  cancel(): void {
    this.picks = [];
    this.tangent = null;
  }

  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey) return false;
    const order: ArcMode[] = ["3-point", "center", "tangent"];
    const i = order.indexOf(this.mode);
    this.mode = order[(i + (e.shiftKey ? order.length - 1 : 1)) % order.length];
    this.cancel();
    ctx.redraw();
    return true;
  }

  pick(ctx: ToolContext, p: Pick): void {
    if (this.mode === "tangent" && this.picks.length === 0) {
      const t = nearestOpenEnd(ctx, p.world);
      if (!t) return; // nothing to continue from; keep waiting
      this.picks = [t.point];
      this.tangent = t.tangent;
      return;
    }
    const last = this.anchor();
    if (last && dist(last, p.point) === 0) return;
    this.picks.push(p.point);
    const arc = this.resolve(this.picks, p.shiftKey);
    const needed = this.mode === "tangent" ? 2 : 3;
    if (this.picks.length < needed) return;
    if (arc) {
      ctx.execute({
        type: "add-entity",
        entity: {
          id: newEntityId(),
          type: "arc",
          name: nextEntityName(ctx.doc, "arc"),
          ...layerProp(ctx.activeLayer()),
          ...arc,
        },
      });
      this.cancel();
    } else {
      // Degenerate (collinear / zero radius): drop the last pick and wait for a better one.
      this.picks.pop();
    }
  }

  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    if (this.picks.length === 0 || !cursor) return [];
    const picks = [...this.picks, cursor];
    const arc = this.resolve(picks, false);
    if (arc) return [{ id: PREVIEW, type: "arc", ...arc }];
    // Not enough picks for an arc yet: show the chord / radius as a line.
    if (this.mode === "center" && picks.length === 2) return [{ id: PREVIEW, type: "line", a: picks[0], b: cursor }];
    if (this.mode === "3-point" && picks.length === 2) return [{ id: PREVIEW, type: "line", a: picks[0], b: cursor }];
    return [];
  }

  private resolve(picks: Point[], clockwise: boolean) {
    if (this.mode === "tangent") {
      return picks.length >= 2 && this.tangent ? tangentArc(picks[0], this.tangent, picks[1]) : null;
    }
    if (picks.length < 3) return null;
    if (this.mode === "center") return arcFromCenterStartEnd(picks[0], picks[1], picks[2], !clockwise);
    // 3-point: start, end, via — the via pick is the third click.
    return arcFrom3Points(picks[0], picks[2], picks[1]);
  }
}

/**
 * The free end of a line or arc nearest to `at`, with the outgoing tangent
 * direction there — what a tangent arc continues from.
 */
function nearestOpenEnd(ctx: ToolContext, at: Point): { point: Point; tangent: Point } | null {
  let best: { point: Point; tangent: Point; d: number } | null = null;
  const consider = (point: Point, tangent: Point) => {
    const d = dist(point, at);
    if (!best || d < best.d) best = { point, tangent, d };
  };
  for (const e of ctx.doc.all()) {
    if (e.type === "line") {
      consider(e.b, { x: e.b.x - e.a.x, y: e.b.y - e.a.y });
      consider(e.a, { x: e.a.x - e.b.x, y: e.a.y - e.b.y });
    } else if (e.type === "arc") {
      for (const [angle, atEnd] of [
        [e.endAngle, true],
        [e.startAngle, false],
      ] as const) {
        const p = arcPointAt(e.center, e.radius, angle);
        const rx = p.x - e.center.x;
        const ry = p.y - e.center.y;
        // Leaving the arc at its end continues the sweep; leaving at its start reverses it.
        const forward = e.ccw === atEnd;
        consider(p, forward ? { x: -ry, y: rx } : { x: ry, y: -rx });
      }
    }
  }
  return best;
}

/* --------------------------------- spline --------------------------------- */

type SplineMode = "fit" | "cv";

/**
 * Builds the spline for a run of clicked points. Fit mode draws *through* the
 * points (the curve is solved from them, and they stay editable as fit
 * points); control-vertex mode uses them as the control polygon. Closing
 * repeats the first point at the end — `closed` is only a flag on the
 * entity, the geometry has to actually meet.
 */
export function splineFromPicks(
  points: Point[],
  mode: SplineMode,
  closed: boolean,
  fit: SplineFitOptions = {},
): Omit<SplineEntity, "id" | "type"> | null {
  const pts = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 0);
  const useClosed = closed && pts.length >= 3;
  const run = useClosed ? [...pts, pts[0]] : pts;
  if (run.length < 2) return null;
  if (mode === "fit") {
    // A closed curve has no ends to give a direction.
    const fitted = fitSpline(run, useClosed ? { tolerance: fit.tolerance } : fit);
    return fitted && { ...fitted, closed: useClosed };
  }
  const degree = Math.min(3, run.length - 1);
  return { degree, controlPoints: run, knots: clampedUniformKnots(run.length, degree), closed: useClosed };
}

/**
 * Spline tool (SPL). Click points; Enter or a double-click finishes, C closes,
 * Backspace drops the last point, Tab switches between fit points (the curve
 * passes through them) and control vertices (they pull the curve).
 *
 * C-06, fit points only: a number typed before the first point is the fit
 * tolerance (the curve may miss the points by that much, and is smoother for
 * it; 0 = exact). T sets the direction at an end with the next click: the
 * start's after one point; later the end's, which finishes the curve, or with
 * another T the start's.
 */
export class SplineTool implements Tool {
  readonly id = "spline" as const;
  private points: Point[] = [];
  private mode: SplineMode = "fit";
  /** Remembered fit tolerance, mm. */
  tolerance = 0;
  private start: Point | null = null;
  /** The end whose direction the next click gives. */
  private asking: "start" | "end" | null = null;

  prompt(): string {
    const modes = t("spline.modes");
    if (this.asking) return t(this.asking === "start" ? "spline.startTangent" : "spline.endTangent");
    if (this.points.length === 0) return this.mode === "fit" ? t("spline.firstFit", { modes, tolerance: this.tolerance }) : t("spline.firstCv", { modes });
    return t(this.mode === "fit" ? "spline.nextFit" : "spline.nextCv", { modes });
  }
  busy(): boolean {
    return this.points.length > 0;
  }
  anchor(): Point | null {
    return (this.asking === "start" ? this.points[0] : this.points[this.points.length - 1]) ?? null;
  }
  cancel(): void {
    this.points = [];
    this.start = null;
    this.asking = null;
  }
  typed(ctx: ToolContext, text: string): boolean {
    if (this.points.length > 0 || this.mode !== "fit") return false;
    const v = parseLength(text, ctx.displayUnit());
    if (v === null || v < 0) return false;
    this.tolerance = v;
    return true;
  }
  pick(ctx: ToolContext, p: Pick): void {
    const last = this.anchor();
    if (last && dist(last, p.point) === 0) return; // repeat click on the point just placed (double-click finishes)
    if (this.asking && last) {
      const direction = { x: p.point.x - last.x, y: p.point.y - last.y };
      if (this.asking === "end") return this.finish(ctx, false, direction);
      this.start = direction;
      this.asking = null;
      return;
    }
    this.points.push(p.point);
  }
  doubleClick(ctx: ToolContext): boolean {
    if (this.asking) return true; // the second click of a hurried direction pick
    this.finish(ctx, false);
    return true;
  }
  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === "Tab") {
      this.mode = this.mode === "fit" ? "cv" : "fit"; // the clicks stay: the same points read as the other kind
      this.asking = null;
      ctx.redraw();
      return true;
    }
    if (this.points.length === 0) return false;
    if (e.key === "Enter") {
      this.finish(ctx, false);
      return true;
    }
    if (e.key.toLowerCase() === "c" && !e.shiftKey) {
      this.finish(ctx, true);
      return true;
    }
    if (e.key.toLowerCase() === "t" && !e.shiftKey && this.mode === "fit") {
      const order = this.points.length > 1 ? ([null, "end", "start"] as const) : ([null, "start"] as const);
      this.asking = order[(order.findIndex((a) => a === this.asking) + 1) % order.length];
      ctx.redraw();
      return true;
    }
    if (e.key === "Backspace") {
      if (this.asking) this.asking = null;
      else this.points.pop();
      if (this.points.length === 0) this.start = null;
      ctx.redraw();
      return true;
    }
    return false;
  }
  preview(_ctx: ToolContext, cursor: Point | null): Entity[] {
    const pts = [...this.points];
    const from = this.anchor();
    if (this.asking && from && cursor && dist(from, cursor) > 0) {
      const direction = { x: cursor.x - from.x, y: cursor.y - from.y };
      const data = splineFromPicks(pts, this.mode, false, this.asking === "start" ? { tolerance: this.tolerance, start: direction } : { tolerance: this.tolerance, start: this.start, end: direction });
      const leg: Entity = { id: PREVIEW + "-tangent", type: "line", a: from, b: cursor, construction: true };
      return data ? [{ id: PREVIEW, type: "spline", ...data }, leg] : [leg];
    }
    if (cursor && (pts.length === 0 || dist(pts[pts.length - 1], cursor) > 0)) pts.push(cursor);
    const data = splineFromPicks(pts, this.mode, false, { tolerance: this.tolerance, start: this.start });
    if (!data) return [];
    const out: Entity[] = [{ id: PREVIEW, type: "spline", ...data }];
    if (this.mode === "cv" && pts.length >= 2) out.push({ id: PREVIEW + "-hull", type: "polyline", points: pts, closed: false, construction: true });
    return out;
  }

  private finish(ctx: ToolContext, closed: boolean, end: Point | null = null): void {
    const data = splineFromPicks(this.points, this.mode, closed, { tolerance: this.tolerance, start: this.start, end });
    if (data) {
      ctx.execute({
        type: "add-entity",
        entity: { id: newEntityId(), type: "spline", name: nextEntityName(ctx.doc, "spline"), ...layerProp(ctx.activeLayer()), ...data },
      });
    }
    this.cancel();
    ctx.redraw();
  }
}
