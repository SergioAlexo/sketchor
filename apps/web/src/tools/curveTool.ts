import type { Entity, Point, SplineEntity } from "@sketchor/core";
import { CURVE_SAMPLES, equationCurve, newEntityId, nextEntityName, paramEnv, parseCurveText, PARAMS_TABLE, type CurveSpec } from "@sketchor/core";
import type { ToolId } from "../state/store";
import { layerProp, type Pick, type Tool, type ToolContext } from "./tool";

/**
 * Curve from formulas (SK-14). The formulas are typed on the command line -
 * `eqcurve 20*cos(t) ; 10*sin(t) ; 0 ; 2*pi` - and one click places the
 * formula's origin. The result is an ordinary fit spline; the formula itself
 * is not kept on it.
 */

export class CurveTool implements Tool {
  readonly id: ToolId = "eqcurve";
  private spec: CurveSpec = { x: "10*t", y: "10*sin(t)", from: "0", to: "2*pi", samples: 64 };
  private message: string | null = null;

  prompt(): string {
    if (this.message) return this.message;
    const { x, y, from, to } = this.spec;
    return `Curve x = ${x}, y = ${y}, t from ${from} to ${to}: click its origin (type "x(t) ; y(t) ; from ; to" to change it)`;
  }

  busy(): boolean {
    return false;
  }

  anchor(): Point | null {
    return null;
  }

  cancel(): void {
    this.message = null;
  }

  typed(ctx: ToolContext, text: string): boolean {
    if (!text.includes(";")) return false;
    const spec = parseCurveText(text);
    const check = "error" in spec ? spec : equationCurve(spec, paramEnv(ctx.doc.records(PARAMS_TABLE)));
    if ("error" in check) this.message = `Curve: ${check.error}`;
    else {
      this.spec = spec as CurveSpec;
      this.message = null;
    }
    ctx.redraw();
    return true;
  }

  private make(ctx: ToolContext, at: Point): Omit<SplineEntity, "id"> | null {
    const r = equationCurve(this.spec, paramEnv(ctx.doc.records(PARAMS_TABLE)), at);
    const { x, y, from, to, samples = CURVE_SAMPLES } = this.spec;
    return "spline" in r ? { type: "spline", ...layerProp(ctx.activeLayer()), ...r.spline, equation: { x, y, from, to, samples }, closed: false } : null;
  }

  pick(ctx: ToolContext, p: Pick): void {
    const spline = this.make(ctx, p.point);
    if (spline) ctx.execute({ type: "add-entity", entity: { ...spline, id: newEntityId(), name: nextEntityName(ctx.doc, "spline") } });
    ctx.redraw();
  }

  preview(ctx: ToolContext, cursor: Point | null): Entity[] {
    const spline = cursor && this.make(ctx, cursor);
    return spline ? [{ ...spline, id: "__eqcurve_preview__" }] : [];
  }
}
