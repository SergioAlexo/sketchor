import type { Bounds } from "../dxf";
import type { Point } from "../geometry";
import { PaintGrid } from "./paintGrid";

/** Every stage costs a pass and a copy of the whole canvas. */
export const MAX_STAGES = 4;
/** Cells along the longer side of the drawing for telling what may touch what; more in a big drawing, whose parts are smaller. */
export const cellsFor = (entities: number): number => (entities > 30_000 ? 2048 : 1024);
/** Hatched areas side by side must not count as touching, or a row of them would need a stage each. */
const BIG_CELLS = 512;

/** The last grids, used again: making megabytes of them for every edit is slower than emptying them. */
let spare: [PaintGrid, PaintGrid] | null = null;

/** Decides the stage of each entity, in paint order: never before the stage of anything earlier that it may touch. One at a time. */
export class Stager {
  /** 1 + stage, by who painted. */
  private readonly gpu: PaintGrid;
  private readonly canvas: PaintGrid;
  private readonly k: number;
  constructor(private readonly minX: number, private readonly minY: number, private readonly size: number, cells: number) {
    if (spare?.[0].cols === cells) for (const g of spare) g.clear();
    else spare = [new PaintGrid(cells, cells, BIG_CELLS, true), new PaintGrid(cells, cells, BIG_CELLS, true)];
    [this.gpu, this.canvas] = spare;
    this.k = cells / size;
  }

  // Half a cell of margin around every box: line width, and strokes that meet exactly at a cell's edge.
  private last(g: PaintGrid, x0: number, y0: number, x1: number, y1: number): number {
    const { k, minX, minY } = this;
    return g.last((x0 - minX) * k - 0.5, (y0 - minY) * k - 0.5, (x1 - minX) * k + 0.5, (y1 - minY) * k + 0.5);
  }
  private mark(g: PaintGrid, x0: number, y0: number, x1: number, y1: number, value: number): void {
    const { k, minX, minY } = this;
    g.mark((x0 - minX) * k - 0.5, (y0 - minY) * k - 0.5, (x1 - minX) * k + 0.5, (y1 - minY) * k + 0.5, value);
  }

  /** The GPU stage for a stroke in this box, or -1 when it has to go to the canvas. */
  stroke(x0: number, y0: number, x1: number, y1: number): number {
    // Until the canvas has painted something, everything is in the first stage.
    const stage = this.canvas.lastAnywhere() === 0 ? 0 : Math.max(this.last(this.canvas, x0, y0, x1, y1), this.last(this.gpu, x0, y0, x1, y1) - 1, 0);
    if (stage >= MAX_STAGES) return -1;
    this.known(x0, y0, x1, y1, stage);
    return stage;
  }
  /** A stroke whose GPU stage is known already. */
  known(x0: number, y0: number, x1: number, y1: number, stage: number): void {
    this.mark(this.gpu, x0, y0, x1, y1, stage + 1);
  }
  /** The canvas stage for anything else; null bounds = it may be anywhere. */
  other(boxes: readonly Bounds[] | null): number {
    let stage = 0;
    if (!boxes) {
      stage = Math.max(this.gpu.lastAnywhere(), this.canvas.lastAnywhere(), 1) - 1;
      this.canvas.markAll(stage + 1);
      return stage;
    }
    for (const b of boxes) stage = Math.max(stage, this.last(this.gpu, b.minX, b.minY, b.maxX, b.maxY) - 1, this.last(this.canvas, b.minX, b.minY, b.maxX, b.maxY) - 1);
    for (const b of boxes) this.mark(this.canvas, b.minX, b.minY, b.maxX, b.maxY, stage + 1);
    return stage;
  }
  /** An infinite construction line: boxes along the part of it that crosses the drawing. */
  along(a: Point, b: Point): Bounds[] | null {
    const dx = b.x - a.x, dy = b.y - a.y;
    if (!(Math.hypot(dx, dy) > 0) || !Number.isFinite(dx + dy)) return null;
    const steps = 128;
    const step = this.size / steps;
    const steep = Math.abs(dy) > Math.abs(dx);
    const at = (v: number) => (steep ? a.x + ((v - a.y) / dy) * dx : a.y + ((v - a.x) / dx) * dy);
    const out: Bounds[] = [];
    for (let i = 0; i < steps; i++) {
      const v0 = (steep ? this.minY : this.minX) + i * step;
      const u0 = at(v0), u1 = at(v0 + step);
      const lo = Math.min(u0, u1), hi = Math.max(u0, u1);
      out.push(steep ? { minX: lo, maxX: hi, minY: v0, maxY: v0 + step } : { minX: v0, maxX: v0 + step, minY: lo, maxY: hi });
    }
    return out;
  }
}
