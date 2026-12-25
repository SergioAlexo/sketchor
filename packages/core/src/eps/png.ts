/**
 * Minimal PNG writer (8 bit) - no dependency and no browser API, so pictures found in EPS and PDF files can be turned
 * into a `data:image/png` URI in core and in Node tests alike.
 */
import { paeth } from "../image/codec";
import { deflate } from "../image/deflate";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The fewest channels that say it all: 1 gray, 3 colour, 4 with transparency. */
export function channelsOf(rgba: Uint8Array | Uint8ClampedArray): 1 | 3 | 4 {
  let gray = true;
  for (let o = 0; o + 3 < rgba.length; o += 4) {
    if (rgba[o + 3] !== 255) return 4;
    if (rgba[o] !== rgba[o + 1] || rgba[o] !== rgba[o + 2]) gray = false;
  }
  return gray ? 1 : 3;
}

/**
 * The first `bpp` channels of `rgba` as PNG scanlines, a filter byte before each: what goes into `IDAT`, and into a
 * PDF or PostScript `FlateDecode` stream with `/Predictor 15`.
 */
export function filteredRows(width: number, height: number, bpp: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array((stride + 1) * height);
  let above = new Uint8Array(stride);
  let row = new Uint8Array(stride);
  const tried = [0, 1, 2, 4].map((f) => ({ f, line: new Uint8Array(stride) }));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) for (let c = 0; c < bpp; c++) row[x * bpp + c] = rgba[(y * width + x) * 4 + c];
    // The filter whose output is smallest as signed bytes: PNG's own rule of thumb.
    let best = tried[0];
    let least = Infinity;
    for (const t of tried) {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? row[i - bpp] : 0;
        const v = (t.f === 0 ? row[i] : t.f === 1 ? row[i] - left : t.f === 2 ? row[i] - above[i] : row[i] - paeth(left, above[i], i >= bpp ? above[i - bpp] : 0)) & 255;
        t.line[i] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < least) {
        least = sum;
        best = t;
      }
    }
    raw[y * (stride + 1)] = best.f;
    raw.set(best.line, y * (stride + 1) + 1);
    [above, row] = [row, above];
  }
  return raw;
}

/**
 * Encodes `rgba` (width*height*4 bytes) as a PNG file, DEFLATE-compressed and in the smallest colour type: a picture
 * stays in the drawing file and in every undo step, so its size matters.
 */
export function encodePng(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): Uint8Array {
  const bpp = channelsOf(rgba.subarray(0, width * height * 4));
  const z = deflate(filteredRows(width, height, bpp, rgba));

  const out = new Uint8Array(8 + 25 + (12 + z.length) + 12);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(out.buffer);
  let p = 8;
  const chunk = (type: string, data: Uint8Array) => {
    dv.setUint32(p, data.length);
    for (let i = 0; i < 4; i++) out[p + 4 + i] = type.charCodeAt(i);
    out.set(data, p + 8);
    dv.setUint32(p + 8 + data.length, crc32(out, p + 4, p + 8 + data.length));
    p += 12 + data.length;
  };
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = bpp === 1 ? 0 : bpp === 3 ? 2 : 6; // gray, RGB, RGBA
  chunk("IHDR", ihdr);
  chunk("IDAT", z);
  chunk("IEND", new Uint8Array(0));
  return out;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of `bytes` (no `btoa`/`Buffer` so it runs anywhere). */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const CH = 3 * 8192;
  for (let s = 0; s < bytes.length; s += CH) {
    let out = "";
    const e = Math.min(bytes.length, s + CH);
    for (let i = s; i < e; i += 3) {
      const a = bytes[i];
      const b = i + 1 < e ? bytes[i + 1] : 0;
      const c = i + 2 < e ? bytes[i + 2] : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] + (i + 1 < e ? B64[((b & 15) << 2) | (c >> 6)] : "=") + (i + 2 < e ? B64[c & 63] : "=");
    }
    parts.push(out);
  }
  return parts.join("");
}

/** A `data:image/png;base64,…` URI for an RGBA bitmap. */
export function rgbaToPngDataUrl(width: number, height: number, rgba: Uint8Array | Uint8ClampedArray): string {
  return "data:image/png;base64," + bytesToBase64(encodePng(width, height, rgba));
}
