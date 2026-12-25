import { ownColor, packHexColor, type DisplayList, type EntityId, type StrokeBuffers } from "@sketchor/core";
import type { StrokeColors } from "./strokeLayer";

/**
 * What colours the GPU strokes have this frame, and which entities the canvas draws on top. The rules are the
 * canvas loop's own (`viewport/renderer.ts`): entity or layer colour, block parts in theirs, locked layers faded.
 */

export interface ColorInputs {
  ink: string;
  hidden: ReadonlySet<string>;
  locked: ReadonlySet<string>;
  /** Selected, hovered and reference entities: transparent here, drawn by the canvas. */
  special: readonly (EntityId | null)[];
  /** T-44 tint for an entity, over its own colour. */
  tint: (id: EntityId) => string | null;
  tinted?: ReadonlyMap<EntityId, string>;
}

const LOCKED_ALPHA = 0.45;

/** Any CSS colour as RGBA8: hex directly, anything else through the canvas, which knows them all. */
export function packColor(ctx: Pick<CanvasRenderingContext2D, "fillStyle">, css: string, alpha: number): number {
  const hex = packHexColor(css, alpha);
  if (hex !== null) return hex;
  const before = ctx.fillStyle;
  ctx.fillStyle = "#000000";
  ctx.fillStyle = css;
  const read = String(ctx.fillStyle);
  ctx.fillStyle = before;
  const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(read);
  if (!m) return packHexColor(read, alpha) ?? packHexColor("#000000", alpha)!;
  return packHexColor(`#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`, alpha * Number(m[4]))!;
}

export function strokeColors(ctx: Pick<CanvasRenderingContext2D, "fillStyle">, list: DisplayList, on: ColorInputs): StrokeColors {
  const tinted = on.tinted ? [...on.tinted].map(([id, s]) => `${id}:${s}`).join() : "";
  const key = [on.ink, [...on.hidden].join("\u0001"), [...on.locked].join("\u0001"), on.special.join(), tinted].join("\u0000");
  return {
    key,
    fill: (out, b) => {
      const special = new Set(on.special);
      const seen = new Map<string, number>();
      const pack = (css: string, alpha: number): number => {
        const k = `${css}|${alpha}`;
        let v = seen.get(k);
        if (v === undefined) seen.set(k, (v = packColor(ctx, css, alpha)));
        return v;
      };
      let last = -1, lastPart = -1, color = 0;
      for (let k = 0; k < b.count; k++) {
        const i = b.entity[k];
        if (i !== last || b.part[k] !== lastPart) {
          last = i;
          lastPart = b.part[k];
          const e = list.shown[i];
          if (special.has(e.id) || on.hidden.has(list.layer[i])) color = 0;
          else {
            const whole = on.tint(e.id) ?? list.color[i] ?? on.ink;
            const part = list.strokes[i]![lastPart];
            // A block instance's parts keep their own colour while the instance is not tinted (as in core drawEntity).
            const css = part !== e && whole === (ownColor(e) ?? on.ink) ? (part.color ?? whole) : whole;
            color = pack(css, on.locked.has(list.layer[i]) ? LOCKED_ALPHA : 1);
          }
        }
        out[k] = color;
      }
    },
  };
}

const indexOf = new WeakMap<DisplayList, Map<EntityId, number>>();

/** The display-list indices the canvas draws after each GPU stage, in paint order: what the GPU cannot draw, plus the special entities. */
export function canvasStages(list: DisplayList, b: StrokeBuffers, special: readonly (EntityId | null)[]): (readonly number[])[] {
  let at = indexOf.get(list);
  if (!at) indexOf.set(list, (at = new Map(list.source.map((e, i) => [e.id, i]))));
  const extra = b.stages.map(() => new Set<number>());
  for (const id of special) {
    const i = id === null ? undefined : at.get(id);
    if (i !== undefined) extra[b.stageOf[i]].add(i);
  }
  return b.stages.map(({ canvas }, s) => {
    if (extra[s].size === 0) return canvas;
    for (const i of canvas) extra[s].add(i);
    return [...extra[s]].sort((x, y) => x - y);
  });
}
