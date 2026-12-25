import type { DimensionEntity, Entity, Point } from "@sketchor/core";
import { buildDatumFeature, nextDatumLetter, nextEntityName, refAtPoint } from "@sketchor/core";
import type { ToolId } from "../state/store";
import { type Pick, type Tool, type ToolContext } from "./tool";
import { t } from "../i18n";

/**
 * Datum feature symbol tool (D-06): click the surface, then which side and how far out the box goes. The line stands
 * square to the surface; Alt-click lets it lean. Letters count up by themselves, skipping I, O and Q; `datum C` picks one.
 */

const PREVIEW_ID = "__datum_preview__";
const NOT_SURFACES = new Set<Entity["type"]>(["dimension", "text", "mtext", "hatch", "image"]);

export class DatumTool implements Tool {
  readonly id: ToolId = "datum";
  private letter: string | null = null;
  private tip: { at: Point; surface: Entity | null } | null = null;

  /** The letter is worked out from the drawing, which the prompt cannot see. */
  private next = "A";

  prompt(): string {
    return this.tip ? t("tolerance.datumBox", { letter: this.letter ?? this.next }) : t("tolerance.datumSurface");
  }

  busy(): boolean {
    return this.tip !== null;
  }

  anchor(): Point | null {
    return this.tip?.at ?? null;
  }

  cancel(): void {
    this.tip = null;
    this.letter = null;
  }

  typed(ctx: ToolContext, text: string): boolean {
    const typed = text.trim().toUpperCase();
    if (!/^[A-Z]{1,2}$/.test(typed)) return false;
    this.letter = typed;
    ctx.redraw();
    return true;
  }

  private make(ctx: ToolContext, to: Point, free: boolean, id?: string): DimensionEntity | null {
    if (!this.tip) return null;
    const style = ctx.doc.settings.currentDimStyle;
    return buildDatumFeature(this.letter ?? this.next, this.tip.at, to, free ? null : this.tip.surface, { layer: ctx.activeLayer(), ...(style ? { style } : {}), ...(id ? { id } : {}) });
  }

  pick(ctx: ToolContext, p: Pick): void {
    if (!this.tip) {
      const surface = ctx.hitTest(p.world).map((id) => ctx.doc.get(id)).find((e): e is Entity => !!e && !NOT_SURFACES.has(e.type));
      this.next = nextDatumLetter(ctx.doc.all());
      this.tip = { at: p.point, surface: surface ?? null };
    } else {
      const d = this.make(ctx, p.point, p.altKey);
      if (!d) return; // the box would sit on the surface: wait for a point off it
      const ref = refAtPoint(ctx.doc.all(), this.tip.at);
      ctx.execute({ type: "add-entity", entity: { ...d, name: nextEntityName(ctx.doc, "dimension"), ...(ref ? { refs: [ref, null] } : {}) } });
      this.cancel();
    }
    ctx.redraw();
  }

  preview(ctx: ToolContext, cursor: Point | null): Entity[] {
    const d = cursor && this.make(ctx, cursor, false, PREVIEW_ID);
    return d ? [d] : [];
  }
}
