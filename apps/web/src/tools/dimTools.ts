import type { DimensionEntity, Entity, LineEntity, Point, PointRef } from "@sketchor/core";
import {
  asNewDrivingAll,
  chainDimension,
  dimAngle3,
  dimBetweenPoints,
  dimCenterLine,
  dimCenterMark,
  dimOfArcLength,
  dimOfCircle,
  dimOfLine,
  dimOfTwoLines,
  dimOrdinate,
  dimStyleOf,
  nextEntityName,
  quickDimension,
  refAtPoint,
  type DimBuildOptions,
  type QDimDatum,
  type QDimMode,
} from "@sketchor/core";
import type { ToolId } from "../state/store";
import { type Pick, type Tool, type ToolContext } from "./tool";
import { t } from "../i18n";

/**
 * Dimension tools (D-02c). One state machine, parameterised by mode:
 *
 *  - `dim`      smart DIM: a line gives its length, a circle its diameter, an
 *               arc its radius, two lines the angle (or, parallel, the
 *               distance), two points a linear dimension. Every click after the
 *               object(s) places the dimension line.
 *  - explicit   DLI linear, DAL aligned, DAN angular, DRA radial, DDI diametric,
 *               DAR arc length, DOR ordinate, DJO jogged.
 *  - DCE / DCL  centre mark on a circle or arc (Alt-click: extended, CENTER linetype)
 *               and the centreline midway between two lines (D-07).
 *  - DBA / DCO  baseline / continue from an existing linear or aligned dimension.
 *  - QDIM       select geometry, Enter (or a click when something is already
 *               selected), then place the chain; B / C / O / S switch baseline,
 *               continued, ordinate and staggered while it is waiting for the
 *               placement, D picks the datum point baseline and ordinate use.
 *
 * Which dimension a set of picks becomes is decided in core
 * (`dimensions/build.ts`, tested); this file only collects picks.
 */

export type DimMode = "smart" | "linear" | "aligned" | "angular" | "radial" | "diametric" | "arclength" | "ordinate" | "jogged" | "baseline" | "continue" | "centermark" | "centerline" | "qdim";

const ORIGIN: Point = { x: 0, y: 0 };
const PREVIEW_ID = "__dim_preview__";
/** Snap kinds that mean "this exact point", not "this entity". */
const POINT_SNAPS = new Set(["endpoint", "midpoint", "center", "quadrant", "intersection", "node", "origin"]);

type Stage =
  | { s: "first" }
  | { s: "line"; line: LineEntity }
  | { s: "cl2"; line: LineEntity }
  | { s: "lines"; a: LineEntity; b: LineEntity }
  | { s: "round"; entity: Entity }
  | { s: "pt2"; p1: Point; r1: PointRef | null }
  | { s: "pt3"; p1: Point; p2: Point; r1: PointRef | null; r2: PointRef | null }
  | { s: "ang3"; pts: Point[]; refs: (PointRef | null)[] }
  | { s: "ordinate"; feature: Point; ref: PointRef | null }
  | { s: "chain"; prev: DimensionEntity }
  | { s: "qsel"; ents: Entity[] }
  | { s: "qplace"; ents: Entity[]; mode: QDimMode; datum?: QDimDatum }
  /** Waiting for the point baseline and ordinate chains measure from. */
  | { s: "qdatum"; ents: Entity[]; mode: QDimMode };

export class DimTool implements Tool {
  private st: Stage = { s: "first" };
  private qmode: QDimMode = "continued";

  constructor(readonly id: ToolId, private readonly mode: DimMode) {}

  /* ---- helpers ---- */

  private opts(ctx: ToolContext): DimBuildOptions {
    const style = ctx.doc.settings.currentDimStyle;
    return { layer: ctx.activeLayer(), ...(style ? { style } : {}) };
  }

  private spacing(ctx: ToolContext): number {
    const name = ctx.doc.settings.currentDimStyle;
    return dimStyleOf(name ? ctx.doc.getRecord("dimStyles", name) : undefined).baselineSpacing;
  }

  private refAt(ctx: ToolContext, p: Point): PointRef | null {
    return refAtPoint(ctx.doc.all(), p);
  }

  private hit(ctx: ToolContext, world: Point): Entity | undefined {
    for (const id of ctx.hitTest(world)) {
      const e = ctx.doc.get(id);
      if (e && e.type !== "hatch") return e;
    }
    return undefined;
  }

  /** Why the last dimension placed in Sketch mode stayed a reference; shown in the prompt until the next one. */
  private note: string | null = null;

  private commit(ctx: ToolContext, dims: DimensionEntity[]): void {
    if (!dims.length) return;
    // K-03 / D-02b: in Sketch mode a new dimension drives at what it measures, unless that would over-define the sketch.
    this.note = null;
    if (ctx.drawingMode?.() === "sketch") {
      const r = asNewDrivingAll(dims, ctx.doc.all(), ctx.doc.solverConstraints());
      dims = r.dims;
      this.note = r.note ?? null;
    }
    // Names count what is already in the drawing, so number the batch ourselves.
    const cmds = dims.map((d, i) => ({ type: "add-entity" as const, entity: { ...d, name: d.name ?? (i === 0 ? nextEntityName(ctx.doc, "dimension") : undefined) } }));
    if (cmds.length === 1) ctx.execute(cmds[0]);
    else ctx.commit(cmds);
  }

  private done(ctx: ToolContext): void {
    this.st = { s: "first" };
    ctx.redraw();
  }

  /* ---- Tool ---- */

  prompt(): string {
    const s = this.st;
    switch (s.s) {
      case "first":
        if (this.note) return t("dim.withNote", { note: this.note });
        switch (this.mode) {
          case "smart": return t("dim.smart");
          case "linear": case "aligned": return t("dim.linear");
          case "angular": return t("dim.angular");
          case "radial": case "diametric": case "jogged": case "arclength": return t("dim.round");
          case "ordinate": return t("dim.ordinate");
          case "centermark": return t("dim.centermark");
          case "centerline": return t("dim.centerline");
          case "baseline": case "continue": return t("dim.chainFirst");
          case "qdim": return t("dim.quick");
        }
        break;
      case "cl2": return t("dim.secondLine");
      case "line": return t("dim.placeLine");
      case "lines": case "round": case "pt3": return t("dim.place");
      case "pt2": return t("dim.secondPoint");
      case "ang3": return s.pts.length === 1 ? t("dim.angleFirst") : s.pts.length === 2 ? t("dim.angleSecond") : t("dim.anglePlace");
      case "ordinate": return t("dim.leaderEnd");
      case "chain": return this.mode === "baseline" ? t("dim.baselineNext") : t("dim.continueNext");
      case "qsel": return t("dim.quickMore", { count: s.ents.length });
      case "qdatum": return t("dim.quickDatum");
      case "qplace": return t("dim.quickPlace", { mode: t(`dim.quickMode.${s.mode}`) });
    }
    return "";
  }

  busy(): boolean {
    return this.st.s !== "first";
  }

  anchor(): Point | null {
    const s = this.st;
    switch (s.s) {
      case "pt2": case "pt3": return s.p1;
      case "ang3": return s.pts[0];
      case "ordinate": return s.feature;
      default: return null;
    }
  }

  cancel(): void {
    this.st = { s: "first" };
    this.note = null;
  }

  pick(ctx: ToolContext, p: Pick): void {
    const o = this.opts(ctx);
    const s = this.st;
    const pointSnap = !!p.snap && POINT_SNAPS.has(p.snap.kind);
    switch (s.s) {
      case "first": return this.first(ctx, p, pointSnap);
      case "cl2": {
        const other = this.hit(ctx, p.world);
        if (!other || other.type !== "line" || other.id === s.line.id) return;
        const d = dimCenterLine(s.line, other, o);
        if (d) this.commit(ctx, [d]);
        return this.done(ctx);
      }
      case "line": {
        const other = !p.shiftKey && !pointSnap ? this.hit(ctx, p.world) : undefined;
        const second = other && other.type === "line" && other.id !== s.line.id && this.mode !== "linear" && this.mode !== "aligned";
        if (second) {
          this.st = { s: "lines", a: s.line, b: other as LineEntity };
          return;
        }
        if (this.mode === "angular") return; // an angle needs a second line
        const l = s.line;
        const d =
          this.mode === "linear" || this.mode === "aligned"
            ? dimBetweenPoints(l.a, l.b, p.point, this.mode, o, [{ entityId: l.id, point: "a" }, { entityId: l.id, point: "b" }])
            : dimOfLine(l, p.point, o);
        this.commit(ctx, [d]);
        return this.done(ctx);
      }
      case "lines": {
        const d = dimOfTwoLines(s.a, s.b, p.point, o);
        if (d) this.commit(ctx, [d]);
        return this.done(ctx);
      }
      case "round": {
        const kind = this.mode === "radial" || this.mode === "diametric" || this.mode === "jogged" ? this.mode : undefined;
        const d = this.mode === "arclength" ? dimOfArcLength(s.entity, p.point, o) : dimOfCircle(s.entity, p.point, kind, o);
        if (d) this.commit(ctx, [d]);
        return this.done(ctx);
      }
      case "pt2": {
        this.st = { s: "pt3", p1: s.p1, p2: p.point, r1: s.r1, r2: this.refAt(ctx, p.point) };
        return;
      }
      case "pt3": {
        const mode = this.mode === "aligned" || p.altKey ? "aligned" : "linear";
        this.commit(ctx, [dimBetweenPoints(s.p1, s.p2, p.point, mode, o, [s.r1, s.r2])]);
        return this.done(ctx);
      }
      case "ang3": {
        if (s.pts.length < 3) {
          this.st = { s: "ang3", pts: [...s.pts, p.point], refs: [...s.refs, this.refAt(ctx, p.point)] };
          return;
        }
        this.commit(ctx, [dimAngle3(s.pts[0], s.pts[1], s.pts[2], p.point, o, s.refs)]);
        return this.done(ctx);
      }
      case "ordinate":
        this.commit(ctx, [dimOrdinate(ORIGIN, s.feature, p.point, undefined, o, [this.refAt(ctx, ORIGIN), s.ref])]);
        return this.done(ctx);
      case "chain": {
        const next = chainDimension(s.prev, p.point, this.mode === "baseline" ? "baseline" : "continue", this.spacing(ctx), o, this.refAt(ctx, p.point));
        if (!next) return;
        this.commit(ctx, [next]);
        this.st = { s: "chain", prev: next };
        return;
      }
      case "qsel": {
        const e = this.hit(ctx, p.world);
        if (e && e.type !== "dimension" && !s.ents.some((x) => x.id === e.id)) this.st = { s: "qsel", ents: [...s.ents, e] };
        return;
      }
      case "qdatum":
        this.st = { s: "qplace", ents: s.ents, mode: s.mode, datum: { p: p.point, ref: this.refAt(ctx, p.point) } };
        return;
      case "qplace": {
        this.commit(ctx, quickDimension(s.ents, p.point, s.mode, this.spacing(ctx), "auto", o, s.datum));
        return this.done(ctx);
      }
    }
  }

  private first(ctx: ToolContext, p: Pick, pointSnap: boolean): void {
    const e = pointSnap ? undefined : this.hit(ctx, p.world);
    const point = (): void => {
      this.st = { s: "pt2", p1: p.point, r1: this.refAt(ctx, p.point) };
    };
    switch (this.mode) {
      case "smart":
      case "linear":
      case "aligned":
        if (e?.type === "line") this.st = { s: "line", line: e };
        else if (e && (e.type === "circle" || e.type === "arc") && this.mode === "smart") this.st = { s: "round", entity: e };
        else point();
        return;
      case "angular":
        if (e?.type === "line") this.st = { s: "line", line: e };
        else this.st = { s: "ang3", pts: [p.point], refs: [this.refAt(ctx, p.point)] };
        return;
      case "radial": case "diametric": case "jogged":
        if (e && (e.type === "circle" || e.type === "arc")) this.st = { s: "round", entity: e };
        return;
      case "arclength":
        if (e?.type === "arc") this.st = { s: "round", entity: e };
        return;
      case "ordinate":
        this.st = { s: "ordinate", feature: p.point, ref: this.refAt(ctx, p.point) };
        return;
      case "centermark":
        if (e && (e.type === "circle" || e.type === "arc")) {
          const d = dimCenterMark(e, this.opts(ctx), { extended: p.altKey });
          if (d) this.commit(ctx, [d]);
        }
        return;
      case "centerline":
        if (e?.type === "line") this.st = { s: "cl2", line: e };
        return;
      case "baseline": case "continue": {
        const d = ctx.hitTest(p.world).map((id) => ctx.doc.get(id)).find((x): x is DimensionEntity => x?.type === "dimension" && (x.kind === "linear" || x.kind === "aligned"));
        if (d) this.st = { s: "chain", prev: d };
        return;
      }
      case "qdim": {
        const sel = ctx.selection().map((id) => ctx.doc.get(id)).filter((x): x is Entity => !!x && x.type !== "dimension");
        if (sel.length) this.st = { s: "qplace", ents: sel, mode: this.qmode };
        else if (e && e.type !== "dimension") this.st = { s: "qsel", ents: [e] };
        return;
      }
    }
  }

  doubleClick(): boolean {
    return false;
  }

  key(ctx: ToolContext, e: KeyboardEvent): boolean {
    const s = this.st;
    if (e.key === "Enter") {
      if (s.s === "qsel" && s.ents.length) {
        this.st = { s: "qplace", ents: s.ents, mode: this.qmode };
        return true;
      }
      if (s.s === "chain") {
        this.done(ctx);
        return true;
      }
    }
    if (s.s === "qplace" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      const m: QDimMode | null = k === "b" ? "baseline" : k === "c" ? "continued" : k === "o" ? "ordinate" : k === "s" ? "staggered" : null;
      if (m) {
        this.qmode = m;
        this.st = { ...s, mode: m };
        return true;
      }
      if (k === "d") {
        // Only baseline and ordinate measure from one point: asking for a datum in another mode means a baseline set.
        const mode = s.mode === "ordinate" ? s.mode : "baseline";
        this.qmode = mode;
        this.st = { s: "qdatum", ents: s.ents, mode };
        return true;
      }
    }
    return false;
  }

  preview(ctx: ToolContext, cursor: Point | null): Entity[] {
    const s = this.st;
    // What has been picked so far, drawn dashed over the drawing.
    if (s.s === "qsel" || s.s === "qdatum") return s.ents.map((e, i) => ({ ...e, id: `${PREVIEW_ID}${i}` }));
    if (!cursor) return [];
    const o = { ...this.opts(ctx), id: PREVIEW_ID };
    let d: DimensionEntity | null = null;
    switch (s.s) {
      case "line": {
        const l = s.line;
        d = this.mode === "linear" || this.mode === "aligned" ? dimBetweenPoints(l.a, l.b, cursor, this.mode, o) : dimOfLine(l, cursor, o);
        break;
      }
      case "lines": d = dimOfTwoLines(s.a, s.b, cursor, o); break;
      case "round": d = this.mode === "arclength" ? dimOfArcLength(s.entity, cursor, o) : dimOfCircle(s.entity, cursor, this.mode === "radial" || this.mode === "diametric" || this.mode === "jogged" ? this.mode : undefined, o); break;
      case "pt3": d = dimBetweenPoints(s.p1, s.p2, cursor, this.mode === "aligned" ? "aligned" : "linear", o); break;
      case "ang3": d = s.pts.length === 3 ? dimAngle3(s.pts[0], s.pts[1], s.pts[2], cursor, o) : null; break;
      case "ordinate": d = dimOrdinate(ORIGIN, s.feature, cursor, undefined, o); break;
      case "chain": d = chainDimension(s.prev, cursor, this.mode === "baseline" ? "baseline" : "continue", this.spacing(ctx), o); break;
      case "qplace": return quickDimension(s.ents, cursor, s.mode, this.spacing(ctx), "auto", o, s.datum).map((x, i) => ({ ...x, id: `${PREVIEW_ID}${i}` }));
      default: break;
    }
    return d ? [d] : [];
  }
}

