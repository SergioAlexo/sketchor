/**
 * Where things have been painted, on a grid: each cell keeps the highest number marked there. Answers "what is the
 * latest thing this box can touch" without comparing entities with each other. Small boxes use small cells and big
 * boxes cells eight times the size, so neither a crowd of tiny marks nor a frame around the whole drawing is slow.
 */
const COARSE = 8;

export class PaintGrid {
  private readonly coarseCols: number;
  private readonly fine: Int32Array | Uint8Array;
  /** Highest mark of big boxes, and of anything, per big cell. */
  private readonly big: Int32Array | Uint8Array;
  private readonly any: Int32Array | Uint8Array;
  /** Marked on everything ({@link markAll}), and the highest mark anywhere. */
  private floor = 0;
  private top = 0;

  /**
   * A box over more than `bigCells` small cells is kept in the big ones: quicker, and coarser about what it touches.
   * `bytes` = no mark is over 255, which makes a large grid four times smaller.
   */
  constructor(readonly cols: number, readonly rows: number, private readonly bigCells = 64, bytes = false) {
    const cells = bytes ? Uint8Array : Int32Array;
    this.coarseCols = Math.ceil(cols / COARSE);
    this.fine = new cells(cols * rows);
    this.big = new cells(this.coarseCols * Math.ceil(rows / COARSE));
    this.any = new cells(this.big.length);
  }

  /** Forgets every mark. */
  clear(): void {
    this.fine.fill(0);
    this.big.fill(0);
    this.any.fill(0);
    this.floor = this.top = 0;
  }

  /** The highest mark in the box's cells, 0 for none. Coordinates are in cells; outside counts as the edge. */
  last(x0: number, y0: number, x1: number, y1: number): number {
    return this.visit(x0, y0, x1, y1, 0);
  }

  /** Marks the box with `value` (> 0); a higher mark already there stays. */
  mark(x0: number, y0: number, x1: number, y1: number, value: number): void {
    this.visit(x0, y0, x1, y1, value);
    if (value > this.top) this.top = value;
  }

  /** The highest mark anywhere. */
  lastAnywhere(): number {
    return this.top;
  }

  markAll(value: number): void {
    this.floor = Math.max(this.floor, value);
    this.top = Math.max(this.top, value);
  }

  private visit(x0: number, y0: number, x1: number, y1: number, value: number): number {
    const c0 = cell(x0, this.cols), c1 = cell(x1, this.cols), r0 = cell(y0, this.rows), r1 = cell(y1, this.rows);
    const isBig = (c1 - c0 + 1) * (r1 - r0 + 1) > this.bigCells;
    let last = this.floor;
    for (let r = (r0 / COARSE) | 0; r <= ((r1 / COARSE) | 0); r++) {
      const row = r * this.coarseCols;
      for (let i = row + ((c0 / COARSE) | 0); i <= row + ((c1 / COARSE) | 0); i++) {
        if (value > 0) {
          if (value > this.any[i]) this.any[i] = value;
          if (isBig && value > this.big[i]) this.big[i] = value;
        } else {
          const v = isBig ? this.any[i] : this.big[i];
          if (v > last) last = v;
        }
      }
    }
    if (isBig) return last;
    for (let r = r0; r <= r1; r++) {
      for (let i = r * this.cols + c0; i <= r * this.cols + c1; i++) {
        if (value > 0) {
          if (value > this.fine[i]) this.fine[i] = value;
        } else if (this.fine[i] > last) last = this.fine[i];
      }
    }
    return last;
  }
}

/** The cell a coordinate falls in, clamped to the grid; NaN goes to the first. */
function cell(v: number, n: number): number {
  return v > 0 ? (v < n ? Math.floor(v) : n - 1) : 0;
}
