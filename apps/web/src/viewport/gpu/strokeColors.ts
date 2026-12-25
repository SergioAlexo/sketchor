import { HATCH_PART_PAINT, ownColor, packHexColor, SPECK_PX, TINT_BELOW_PX, type DisplayList, type EntityId, type StrokeBuffers, type StrokeColors, type WorldRect } from "@sketchor/core";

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
  const base = [on.ink, [...on.hidden].join("\u0001"), [...on.locked].join("\u0001"), tinted].join("\u0000");
  const special = indicesOf(list, on.special);
  const seen = new Map<string, number>();
  const pack = (css: string, alpha: number): number => {
    const k = `${css}|${alpha}`;
    let v = seen.get(k);
    if (v === undefined) seen.set(k, (v = packColor(ctx, css, alpha)));
    return v;
  };
  return {
    // Hovering or selecting recolours only the blocks it happens in.
    key: ({ start, end }) => {
      let key = base;
      for (let k = firstFrom(special, start); k < special.length && special[k] < end; k++) key += `|${special[k] - start}`;
      return key;
    },
    fill: (out, { geo, start }) => {
      const hits = new Set(special);
      let last = -1, lastPart = -1, color = 0;
      for (let k = 0; k < geo.count; k++) {
        const i = start + geo.entity[k];
        if (i !== last || geo.part[k] !== lastPart) {
          last = i;
          lastPart = geo.part[k];
          const e = list.shown[i];
          if (hits.has(i) || on.hidden.has(list.layer[i])) color = 0;
          else {
            const whole = on.tint(e.id) ?? list.color[i] ?? on.ink;
            const alpha = on.locked.has(list.layer[i]) ? LOCKED_ALPHA : 1;
            if (e.type === "hatch") {
              const paint = e.paint.kind === "solid" ? e.paint.color : (e.backgroundColor ?? whole);
              color = pack(lastPart === HATCH_PART_PAINT ? paint : whole, alpha * (1 - Math.min(1, Math.max(0, e.transparency ?? 0))));
            } else {
              const part = list.strokes[i]![lastPart];
              // A block instance's parts keep their own colour while the instance is not tinted (as in core drawEntity).
              const css = part !== e && whole === (ownColor(e) ?? on.ink) ? (part.color ?? whole) : whole;
              color = pack(css, alpha);
            }
          }
        }
        out[k] = color;
      }
    },
  };
}

/** The first position in a sorted list whose value is at least `v`. */
function firstFrom(sorted: readonly number[], v: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

let found: { list: DisplayList; key: string; at: number[] } | null = null;

/** Where these entities are in the display list, in paint order. Remembered, because it is asked every frame. */
function indicesOf(list: DisplayList, ids: readonly (EntityId | null)[]): readonly number[] {
  const wanted = new Set(ids);
  wanted.delete(null);
  if (wanted.size === 0) return [];
  const key = [...wanted].join("\u0001");
  if (found?.list === list && found.key === key) return found.at;
  const at: number[] = [];
  list.source.forEach((e, i) => {
    if (wanted.has(e.id)) at.push(i);
  });
  found = { list, key, at };
  return at;
}

/** The display-list indices the canvas draws after each GPU stage, in paint order: what the GPU cannot draw, plus the special entities. */
export function canvasStages(list: DisplayList, b: StrokeBuffers, special: readonly (EntityId | null)[]): (readonly number[])[] {
  const extra = b.stages.map((): number[] => []);
  for (const i of indicesOf(list, special)) if (b.onGpu[i]) extra[b.stageOf[i]].push(i);
  return b.stages.map(({ canvas }, s) => (extra[s].length === 0 ? canvas : [...canvas, ...extra[s]].sort((x, y) => x - y)));
}

/** Whether a pattern the GPU draws shows as a tint at this zoom, for the status bar's notice. */
export function tintedOnGpu(list: DisplayList, b: StrokeBuffers, scale: number, hidden: ReadonlySet<string>, r: WorldRect): boolean {
  return b.patterns.some(({ index: i, minSpacing, truncated }) => {
    if (!(truncated || minSpacing * scale < TINT_BELOW_PX) || hidden.has(list.layer[i])) return false;
    const [minX, minY, maxX, maxY] = list.bounds.subarray(i * 4, i * 4 + 4);
    return maxX >= r.minX && minX <= r.maxX && maxY >= r.minY && minY <= r.maxY && Math.max(maxX - minX, maxY - minY) * scale >= SPECK_PX;
  });
}
