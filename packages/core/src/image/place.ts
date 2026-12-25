/**
 * Raster pictures of PDF and PostScript as image entities: samples of any depth and colour space to pixels, and the
 * matrix that places them to an upright-or-turned box. Both importers hand over the same few numbers.
 *
 * An image entity is a box with a rotation, so a mirrored picture has its rows flipped (a JPEG gets an EXIF tag
 * instead, it is never re-encoded) and a sheared one becomes the box with the same sides. Rectangular clips crop the
 * pixels; a JPEG or a curved clip keeps the rest visible, which the caller reports.
 */
import type { ImageEntity } from "../entities";
import { newEntityId } from "../entities";
import type { Clip, ClipBox } from "../eps/clip";
import type { Rgb } from "../eps/color";
import type { ToWorld } from "../eps/paint";
import { bytesToBase64, rgbaToPngDataUrl } from "../eps/png";
import type { RgbaImage } from "../eps/tiff";
import { jpegInfo, jpegOriented } from "./codec";

/** Longest side of an imported picture, pixels: sharp on a sheet, small enough to live in the drawing file. */
export const MAX_IMPORT_SIDE = 2048;
/** A JPEG is kept as it is, so its size is all there is to cap. */
export const MAX_JPEG_BYTES = 32 * 1024 * 1024;

export type Raster = { kind: "pixels"; image: RgbaImage } | { kind: "jpeg"; bytes: Uint8Array };

type Mat = readonly [number, number, number, number, number, number];

export interface SampleLayout {
  width: number;
  height: number;
  bits: number;
  components: number;
  data: Uint8Array;
  /** Low / high value per component; default 0..1 (0..2^bits-1 when `indexed`). */
  decode?: readonly number[] | null;
  indexed?: boolean;
  /** Each component's row on its own, one after the other (PostScript with several data sources). */
  planar?: boolean;
  toRgb: (c: number[]) => Rgb;
  /** A stencil: samples are paint / no paint, `toRgb` gives the paint. */
  stencil?: boolean;
  /** Raw sample ranges (low, high per component) that are not painted. */
  colorKey?: readonly number[] | null;
}

/**
 * Samples to pixels, box-averaged down to `maxSide` on the way so a 60-megapixel scan never exists as RGBA. Missing
 * data counts as zero. Null for impossible layouts.
 */
export function samplesToImage(s: SampleLayout, maxSide = MAX_IMPORT_SIDE): RgbaImage | null {
  const { width: W, height: H, bits, components: n, data } = s;
  if (!(Number.isInteger(W) && Number.isInteger(H) && W > 0 && H > 0) || ![1, 2, 4, 8, 16].includes(bits) || n < 1 || n > 32) return null;
  const k = Math.max(1, Math.ceil(Math.max(W, H) / maxSide));
  const w = Math.ceil(W / k);
  const h = Math.ceil(H / k);
  const top = bits === 16 ? 65535 : (1 << bits) - 1;
  const lo = Array.from({ length: n }, (_, c) => s.decode?.[2 * c] ?? 0);
  const span = Array.from({ length: n }, (_, c) => (s.decode?.[2 * c + 1] ?? (s.indexed ? top : 1)) - lo[c]!);
  const rowBytes = Math.ceil((W * (s.planar ? 1 : n) * bits) / 8);
  const sampleAt = (row: number, x: number, c: number): number => {
    const base = s.planar ? (row * n + c) * rowBytes : row * rowBytes;
    const i = s.planar ? x : x * n + c;
    if (bits === 8) return data[base + i] ?? 0;
    if (bits === 16) return ((data[base + 2 * i] ?? 0) << 8) | (data[base + 2 * i + 1] ?? 0);
    const bit = i * bits;
    return ((data[base + (bit >> 3)] ?? 0) >> (8 - bits - (bit & 7))) & top;
  };
  const value = (raw: number, c: number) => lo[c]! + (raw / top) * span[c]!;
  // One component: every colour is worked out once.
  const table = n === 1 && !s.stencil ? Array.from({ length: Math.min(top, 255) + 1 }, (_, i) => s.toRgb([value(bits === 16 ? i * 257 : i, 0)])) : null;
  const paint = s.stencil ? s.toRgb([]) : null;
  const raw: number[] = new Array<number>(n).fill(-1);
  let last: Rgb = [0, 0, 0];
  const rgba = new Uint8Array(w * h * 4);
  const sums = new Float64Array(w * 5);
  for (let y = 0; y < h; y++) {
    sums.fill(0);
    for (let yy = y * k; yy < Math.min(H, (y + 1) * k); yy++) {
      for (let x = 0; x < W; x++) {
        const o = Math.floor(x / k) * 5;
        let seen = true;
        if (s.stencil) {
          last = paint!;
          seen = value(sampleAt(yy, x, 0), 0) < 0.5;
        } else {
          let same = true;
          for (let c = 0; c < n; c++) {
            const v = sampleAt(yy, x, c);
            if (v !== raw[c]) {
              raw[c] = v;
              same = false;
            }
          }
          if (!same) last = table ? table[bits === 16 ? raw[0]! >> 8 : raw[0]!]! : s.toRgb(raw.map(value));
          if (s.colorKey) seen = raw.some((v, c) => v < (s.colorKey![2 * c] ?? 0) || v > (s.colorKey![2 * c + 1] ?? -1));
        }
        sums[o + 4]! += 1;
        if (!seen) continue;
        sums[o]! += last[0];
        sums[o + 1]! += last[1];
        sums[o + 2]! += last[2];
        sums[o + 3]! += 1;
      }
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const seen = sums[x * 5 + 3]!;
      for (let c = 0; c < 3; c++) rgba[o + c] = seen ? Math.round(Math.min(1, Math.max(0, sums[x * 5 + c]! / seen)) * 255) : 0;
      rgba[o + 3] = Math.round((seen / sums[x * 5 + 4]!) * 255);
    }
  }
  return { width: w, height: h, rgba };
}

/** `image` with the lightness of `mask` (any size) as its transparency. */
export function withSoftMask(image: RgbaImage, mask: RgbaImage): RgbaImage {
  // A sharp mask on a coarse picture (a logo on a flat colour) decides the size of the result.
  const width = Math.max(image.width, mask.width);
  const height = Math.max(image.height, mask.height);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const yi = Math.floor((y * image.height) / height) * image.width;
    const ym = Math.floor((y * mask.height) / height) * mask.width;
    for (let x = 0; x < width; x++) {
      const i = (yi + Math.floor((x * image.width) / width)) * 4;
      const m = (ym + Math.floor((x * mask.width) / width)) * 4;
      const o = (y * width + x) * 4;
      rgba[o] = image.rgba[i]!;
      rgba[o + 1] = image.rgba[i + 1]!;
      rgba[o + 2] = image.rgba[i + 2]!;
      rgba[o + 3] = Math.round((image.rgba[i + 3]! * mask.rgba[m]!) / 255);
    }
  }
  return { width, height, rgba };
}

const flipRows = (im: RgbaImage): RgbaImage => {
  const row = im.width * 4;
  const rgba = new Uint8Array(im.rgba.length);
  for (let y = 0; y < im.height; y++) rgba.set(im.rgba.subarray(y * row, (y + 1) * row), (im.height - 1 - y) * row);
  return { ...im, rgba };
};

/** The bounds of the unit square under `m`. */
export function unitBox(m: Mat): ClipBox {
  const xs = [m[4], m[4] + m[0], m[4] + m[2], m[4] + m[0] + m[2]];
  const ys = [m[5], m[5] + m[1], m[5] + m[3], m[5] + m[1] + m[3]];
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

export interface PlacedImage {
  entity: ImageEntity;
  /** A clip cuts the picture where it could not be cropped. */
  uncropped: boolean;
}

/**
 * The entity for a picture whose first sample row starts at (0, 0) of the unit square and whose rows go down towards
 * (0, 1); `m` takes that square to page points. Null when there is nothing to see or the matrix is unusable.
 */
export function placeRaster(source: Raster, m: Mat, clip: Clip | null, tf: ToWorld, layer?: string, urls?: Map<string, string>): PlacedImage | null {
  if (!m.every(Number.isFinite)) return null;
  let [a, b, c, d, e, f] = m;
  if (!(Math.hypot(a, b) > 1e-6 && Math.hypot(c, d) > 1e-6)) return null;
  let raster = source;
  let part = "";
  let uncropped = false;
  if (clip) {
    const box = unitBox(m);
    const v = clip.box;
    const TOL = 0.05;
    const cut = box.x0 < v.x0 - TOL || box.y0 < v.y0 - TOL || box.x1 > v.x1 + TOL || box.y1 > v.y1 + TOL;
    uncropped = clip.paths.length > 0;
    const det = a * d - b * c;
    const straight = (Math.abs(b) < 1e-6 && Math.abs(c) < 1e-6) || (Math.abs(a) < 1e-6 && Math.abs(d) < 1e-6);
    if (cut && raster.kind === "pixels" && straight) {
      const { width: W, height: H, rgba } = raster.image;
      const at = (x: number, y: number) => [((x - e) * d - (y - f) * c) / det, ((y - f) * a - (x - e) * b) / det] as const;
      const p = at(Math.max(box.x0, v.x0), Math.max(box.y0, v.y0));
      const q = at(Math.min(box.x1, v.x1), Math.min(box.y1, v.y1));
      const range = (i: 0 | 1, size: number): [number, number] => {
        const lo = Math.min(size - 1, Math.max(0, Math.floor(Math.min(p[i], q[i]) * size + 1e-3)));
        return [lo, Math.max(lo + 1, Math.min(size, Math.ceil(Math.max(p[i], q[i]) * size - 1e-3)))];
      };
      const [x0, x1] = range(0, W);
      const [y0, y1] = range(1, H);
      const out = new Uint8Array((x1 - x0) * (y1 - y0) * 4);
      for (let y = y0; y < y1; y++) out.set(rgba.subarray((y * W + x0) * 4, (y * W + x1) * 4), (y - y0) * (x1 - x0) * 4);
      raster = { kind: "pixels", image: { width: x1 - x0, height: y1 - y0, rgba: out } };
      part = `${x0},${y0},${x1},${y1}`;
      e += (a * x0) / W + (c * y0) / H;
      f += (b * x0) / W + (d * y0) / H;
      a *= (x1 - x0) / W;
      b *= (x1 - x0) / W;
      c *= (y1 - y0) / H;
      d *= (y1 - y0) / H;
    } else if (cut) uncropped = true;
  }
  const mirrored = a * d - b * c > 0;
  if (mirrored) {
    e += c;
    f += d;
    c = -c;
    d = -d;
  }
  const key = `${part}|${mirrored}`;
  let dataUrl = urls?.get(key);
  if (!dataUrl) {
    if (raster.kind === "jpeg") dataUrl = "data:image/jpeg;base64," + bytesToBase64(jpegOriented(raster.bytes, mirrored ? 4 : 1));
    else {
      const im = mirrored ? flipRows(raster.image) : raster.image;
      dataUrl = rgbaToPngDataUrl(im.width, im.height, im.rgba);
    }
    urls?.set(key, dataUrl);
  }
  const at = tf(e + c, f + d);
  const across = tf(e + c + a, f + d + b);
  const up = tf(e, f);
  const width = Math.hypot(across.x - at.x, across.y - at.y);
  const height = Math.hypot(up.x - at.x, up.y - at.y);
  if (!(width > 1e-6 && height > 1e-6 && Number.isFinite(width) && Number.isFinite(height))) return null;
  const entity: ImageEntity = { id: newEntityId(), type: "image", insert: at, width, height, rotation: Math.atan2(across.y - at.y, across.x - at.x), dataUrl };
  if (layer) entity.layer = layer;
  return { entity, uncropped };
}

/** A usable JPEG, or null: the header must be readable and the file not absurdly large. */
export function jpegRaster(bytes: Uint8Array): Raster | null {
  return bytes.length <= MAX_JPEG_BYTES && jpegInfo(bytes) ? { kind: "jpeg", bytes } : null;
}
