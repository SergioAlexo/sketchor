import type { DimensionEntity, Entity, Point } from "@sketchor/core";
import { buildWeld, isWeldContent, nextEntityName } from "@sketchor/core";
import type { ToolId } from "../state/store";
import { type Pick, type Tool, type ToolContext } from "./tool";

/**
 * Weld symbol tool (DR-03). The content is typed on the command line -
 * `weld fillet 5 50-100 | v 3 | around field | MAG` (arrow side | other side |
 * marks | tail) - then one click for the arrow tip and one for the reference
 * line. With nothing typed the last content is reused.
 */

const PREVIEW_ID = "__weld_preview__";

export class WeldTool implements Tool {
  readonly id: ToolId = "weld";
  private content = "fillet 5";
  private tip: Point | null = null;

  prompt(): string {
    const what = `Weld "${this.content}"`;
    return this.tip ? `${what}: click where the reference line starts` : `${what}: click the joint (type e.g. "fillet 5 | v | around | MAG" to change it)`;
  }

  busy(): boolean {
    return this.tip !== null;
  }

  anchor(): Point | null {
    return this.tip;
  }

  cancel(): void {
    this.tip = null;
  }

  typed(ctx: ToolContext, text: string): boolean {
    const t = text.trim();
    if (!isWeldContent(t)) return false;
    this.content = t;
    ctx.redraw();
    return true;
  }

  private make(ctx: ToolContext, tip: Point, start: Point, id?: string): DimensionEntity {
    const style = ctx.doc.settings.currentDimStyle;
    return buildWeld(this.content, tip, start, { layer: ctx.activeLayer(), ...(style ? { style } : {}), ...(id ? { id } : {}) });
  }

  pick(ctx: ToolContext, p: Pick): void {
    if (!this.tip) {
      this.tip = p.point;
    } else {
      const d = this.make(ctx, this.tip, p.point);
      ctx.execute({ type: "add-entity", entity: { ...d, name: nextEntityName(ctx.doc, "dimension") } });
      this.tip = null;
    }
    ctx.redraw();
  }

  preview(ctx: ToolContext, cursor: Point | null): Entity[] {
    return this.tip && cursor ? [this.make(ctx, this.tip, cursor, PREVIEW_ID)] : [];
  }
}
