/**
 * H-10: the dots of a dense dotted hatch (AR-SAND, AR-CONC) as one picture. Tens of thousands of 1.5 px squares in a
 * path cost the browser's rasteriser 50 ms a frame and more; working out the same antialiased pixels here and handing
 * over one image takes a few.
 */

export interface DotMask {
  /** Top-left pixel of the mask. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** RGBA, black with the coverage as alpha. */
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** Fewer visible dots than this go through a path: an image has a fixed cost of its own. */
export const DOT_RASTER_MIN = 15000;

/**
 * Coverage of `dots` (x, y pairs in world units) drawn as squares of `size` pixels, exact to the pixel fraction each
 * square covers, on a `width` x `height` pixel canvas where px = x * scale + ox and py = oy - y * scale. Null when none is on it.
 */
export function rasterizeDots(dots: ArrayLike<number>, scale: number, ox: number, oy: number, size: number, width: number, height: number): DotMask | null {
  const half = size / 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i + 1 < dots.length; i += 2) {
    const x = dots[i] * scale + ox, y = oy - dots[i + 1] * scale;
    if (!(x > -half && x < width + half && y > -half && y < height + half)) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x0 > x1) return null;
  const left = Math.max(0, Math.floor(x0 - half)), top = Math.max(0, Math.floor(y0 - half));
  const w = Math.min(width, Math.ceil(x1 + half)) - left, h = Math.min(height, Math.ceil(y1 + half)) - top;
  if (w <= 0 || h <= 0) return null;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i + 1 < dots.length; i += 2) {
    const ax = dots[i] * scale + ox - half - left, ay = oy - dots[i + 1] * scale - half - top;
    const bx = ax + size, by = ay + size;
    if (!(bx > 0 && by > 0 && ax < w && ay < h)) continue;
    for (let py = Math.max(0, Math.floor(ay)); py < by && py < h; py++) {
      const cy = Math.min(py + 1, by) - Math.max(py, ay);
      for (let px = Math.max(0, Math.floor(ax)); px < bx && px < w; px++) {
        const cover = cy * (Math.min(px + 1, bx) - Math.max(px, ax));
        const o = (py * w + px) * 4 + 3;
        data[o] += (255 - data[o]) * cover;
      }
    }
  }
  return { x: left, y: top, width: w, height: h, data };
}

let scratch: OffscreenCanvasRenderingContext2D | null = null;

/** Draws `dots` in `color` through {@link rasterizeDots}; false (nothing drawn) where that can't be done here. */
export function drawDotImage(ctx: CanvasRenderingContext2D, dots: Float32Array, view: { scale: number; ox: number; oy: number }, size: number, color: string): boolean {
  if (typeof OffscreenCanvas === "undefined" || typeof ImageData === "undefined") return false;
  // Pixels are device pixels, so the canvas's own scale (the display's) comes in here. Anything but a plain scale is left to the path.
  const m = ctx.getTransform();
  if (m.b !== 0 || m.c !== 0 || m.a !== m.d || !(m.a > 0)) return false;
  const k = m.a;
  const mask = rasterizeDots(dots, view.scale * k, view.ox * k + m.e, view.oy * k + m.f, size * k, ctx.canvas.width, ctx.canvas.height);
  if (!mask) return true;
  scratch ??= new OffscreenCanvas(1, 1).getContext("2d");
  if (!scratch) return false;
  scratch.canvas.width = mask.width;
  scratch.canvas.height = mask.height;
  scratch.putImageData(new ImageData(mask.data, mask.width, mask.height), 0, 0);
  scratch.globalCompositeOperation = "source-in";
  scratch.fillStyle = color;
  scratch.fillRect(0, 0, mask.width, mask.height);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(scratch.canvas, mask.x, mask.y);
  ctx.restore();
  return true;
}
