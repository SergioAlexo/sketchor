/**
 * What the file writers and importers need to know about the pictures an image entity carries in its `data:` URI:
 * reading a PNG to pixels, the header of a JPEG (it is passed through as it is, never re-encoded), base64. No browser
 * API, so it runs in core, in workers and in Node tests alike. The bytes may come from any file a user opened:
 * everything is bounds-checked and capped, and a damaged picture is null, not an exception.
 */
import { inflate } from "../pdf/inflate";
import type { RgbaImage } from "../eps/tiff";

/** Pixels one picture may have. */
export const MAX_IMAGE_PIXELS = 80_000_000;

const B64_VALUE = (() => {
  const t = new Int8Array(256).fill(-1);
  [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].forEach((c, i) => (t[c.charCodeAt(0)] = i));
  t[45] = 62; // the URL-safe alphabet
  t[95] = 63;
  return t;
})();

export function base64ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let n = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length; i++) {
    const v = B64_VALUE[s.charCodeAt(i) & 255]!;
    if (v < 0) continue;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
    }
  }
  return out.subarray(0, n);
}

/** The bytes and MIME type of a `data:` URI, or null for anything else. */
export function dataUrlBytes(url: string): { mime: string; bytes: Uint8Array } | null {
  const comma = url.indexOf(",");
  if (comma < 0 || !/^data:/i.test(url.slice(0, 5))) return null;
  const head = url.slice(5, comma).toLowerCase();
  const mime = head.split(";")[0]!.trim();
  const body = url.slice(comma + 1);
  if (/;\s*base64/.test(head)) return { mime, bytes: base64ToBytes(body.includes("%") ? unescapeLatin(body) : body) };
  return { mime, bytes: Uint8Array.from(unescapeLatin(body), (c) => c.charCodeAt(0) & 255) };
}

const unescapeLatin = (s: string): string => s.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));

/* ---------------------------------- PNG ---------------------------------- */

const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;

export function decodePng(b: Uint8Array): RgbaImage | null {
  const u32 = (o: number) => (b[o]! << 24 | b[o + 1]! << 16 | b[o + 2]! << 8 | b[o + 3]!) >>> 0;
  if (b.length < 33 || u32(0) !== 0x89504e47 || u32(4) !== 0x0d0a1a0a) return null;
  const width = u32(16);
  const height = u32(20);
  const depth = b[24]!;
  const type = b[25]!;
  const channels = [1, 0, 3, 1, 2, 0, 4][type] ?? 0;
  if (!width || !height || width * height > MAX_IMAGE_PIXELS || !channels || ![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && channels > 1)) return null;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let p = 33; p + 8 <= b.length; ) {
    const len = u32(p);
    const kind = String.fromCharCode(b[p + 4]!, b[p + 5]!, b[p + 6]!, b[p + 7]!);
    const data = b.subarray(p + 8, Math.min(b.length, p + 8 + len));
    if (kind === "PLTE") palette = data;
    else if (kind === "tRNS") trns = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    p += 12 + len;
  }
  if (!idat.length || (type === 3 && !palette)) return null;
  const packed = new Uint8Array(idat.reduce((n, d) => n + d.length, 0));
  idat.reduce((o, d) => (packed.set(d, o), o + d.length), 0);

  const bpp = channels * depth;
  const passes = b[28] === 1 ? ADAM7.map(([x, y, dx, dy]) => ({ x, y, dx, dy })) : [{ x: 0, y: 0, dx: 1, dy: 1 }];
  const sized = passes.map((q) => ({ ...q, w: Math.ceil((width - q.x) / q.dx), h: Math.ceil((height - q.y) / q.dy) })).filter((q) => q.w > 0 && q.h > 0);
  const raw = inflate(packed, sized.reduce((n, q) => n + q.h * (1 + Math.ceil((q.w * bpp) / 8)), 0));

  const rgba = new Uint8Array(width * height * 4);
  const step = Math.max(1, bpp >> 3);
  const scale = depth < 8 ? 255 / ((1 << depth) - 1) : 1;
  const key = trns && type !== 3 && trns.length >= channels * 2 ? Array.from({ length: channels }, (_, c) => (trns![c * 2]! << 8) | trns![c * 2 + 1]!) : null;
  let at = 0;
  for (const q of sized) {
    const stride = Math.ceil((q.w * bpp) / 8);
    let above = new Uint8Array(stride);
    for (let y = 0; y < q.h; y++) {
      const filter = raw[at++];
      const row = new Uint8Array(stride);
      row.set(raw.subarray(at, at + stride)); // a truncated file leaves zeros
      at += stride;
      if (filter) {
        for (let i = 0; i < stride; i++) {
          const left = i >= step ? row[i - step]! : 0;
          const up = above[i]!;
          const corner = i >= step ? above[i - step]! : 0;
          row[i] = row[i]! + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0);
        }
      }
      for (let x = 0; x < q.w; x++) {
        const o = ((q.y + y * q.dy) * width + q.x + x * q.dx) * 4;
        const v = (c: number): number => (depth === 16 ? (row[(x * channels + c) * 2]! << 8) | row[(x * channels + c) * 2 + 1]! : depth === 8 ? row[x * channels + c]! : (row[(x * depth) >> 3]! >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1));
        const byte = (c: number): number => (depth === 16 ? v(c) >> 8 : v(c) * scale);
        let alpha = 255;
        if (type === 3) {
          const k = v(0);
          for (let c = 0; c < 3; c++) rgba[o + c] = palette![k * 3 + c] ?? 0;
          alpha = trns?.[k] ?? 255;
        } else {
          const color = channels >= 3;
          for (let c = 0; c < 3; c++) rgba[o + c] = byte(color ? c : 0);
          if (type & 4) alpha = byte(channels - 1);
          else if (key && key.every((k, c) => v(c) === k)) alpha = 0;
        }
        rgba[o + 3] = alpha;
      }
      above = row;
    }
  }
  return { width, height, rgba };
}

export function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/* ---------------------------------- JPEG --------------------------------- */

export interface JpegInfo {
  width: number;
  height: number;
  /** 1 gray, 3 colour, 4 CMYK. */
  components: number;
  /** Adobe's marker: a CMYK picture with it stores inverted inks. */
  adobe: boolean;
  /** EXIF orientation 1..8 (1 = as stored). A browser turns the picture by it; PDF and PostScript do not. */
  orientation: number;
}

/** Marker segments before the image data: [marker, start of its payload, end]. */
function* segments(b: Uint8Array): Generator<[number, number, number]> {
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return;
    const m = b[p + 1]!;
    if (m === 0xff) {
      p++;
      continue;
    }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) {
      p += 2;
      continue;
    }
    const len = (b[p + 2]! << 8) | b[p + 3]!;
    if (m === 0xd9 || len < 2 || p + 2 + len > b.length) return;
    yield [m, p + 4, p + 2 + len];
    if (m === 0xda) return;
    p += 2 + len;
  }
}

const isExif = (b: Uint8Array, s: number): boolean => b[s] === 0x45 && b[s + 1] === 0x78 && b[s + 2] === 0x69 && b[s + 3] === 0x66;

function exifOrientation(b: Uint8Array, s: number, e: number): number {
  const t = s + 6;
  const le = b[t] === 0x49;
  const u16 = (o: number) => (o + 2 > e ? 0 : le ? b[o]! | (b[o + 1]! << 8) : (b[o]! << 8) | b[o + 1]!);
  const u32 = (o: number) => (le ? u16(o) + u16(o + 2) * 65536 : u16(o) * 65536 + u16(o + 2));
  const ifd = t + u32(t + 4);
  const n = Math.min(u16(ifd), 512);
  for (let i = 0; i < n; i++) {
    const r = ifd + 2 + i * 12;
    if (u16(r) === 0x0112) {
      const v = u16(r + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

export function jpegInfo(b: Uint8Array): JpegInfo | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let adobe = false;
  let orientation = 1;
  let size: Pick<JpegInfo, "width" | "height" | "components"> | null = null;
  for (const [m, s, e] of segments(b)) {
    if (m === 0xee && e - s >= 12 && b[s] === 0x41 && b[s + 1] === 0x64) adobe = true;
    else if (m === 0xe1 && e - s > 14 && isExif(b, s)) orientation = exifOrientation(b, s, e);
    else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc && e - s >= 6) size = { height: (b[s + 1]! << 8) | b[s + 2]!, width: (b[s + 3]! << 8) | b[s + 4]!, components: b[s + 5]! };
  }
  return size && size.width > 0 && size.height > 0 && [1, 3, 4].includes(size.components) ? { ...size, adobe, orientation } : null;
}

/**
 * The same JPEG with this EXIF orientation. That is how a picture placed mirrored in a PDF or EPS becomes an image
 * entity (which has no mirror) without re-encoding; 1 removes the tag, which those formats ignore but a browser obeys.
 */
export function jpegOriented(b: Uint8Array, orientation: number): Uint8Array {
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  if (orientation !== 1) {
    parts.push(Uint8Array.of(0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0));
  }
  let from = 2;
  for (const [m, s, e] of segments(b)) {
    if (m !== 0xe1 || !isExif(b, s)) continue;
    parts.push(b.subarray(from, s - 4));
    from = e;
  }
  if (from === 2 && orientation === 1) return b;
  parts.push(b.subarray(from));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}

/* ------------------------------ for the writers --------------------------- */

/** A picture the way PDF and PostScript embed it: a JPEG as it is, anything else as pixels. */
export type EmbeddableImage = { kind: "jpeg"; bytes: Uint8Array; info: JpegInfo } | { kind: "pixels"; image: RgbaImage };

/** Null for what core cannot read (WebP, GIF, SVG, a link, damaged data). */
export function embeddableImage(dataUrl: string): EmbeddableImage | null {
  const d = dataUrlBytes(dataUrl);
  if (!d) return null;
  const info = jpegInfo(d.bytes);
  if (info) return { kind: "jpeg", bytes: d.bytes, info };
  const image = decodePng(d.bytes);
  return image && { kind: "pixels", image };
}

/** Pixel size as displayed, from the header alone; null when the format is not known here. */
export function imageSize(dataUrl: string): { width: number; height: number } | null {
  const d = dataUrlBytes(dataUrl);
  if (!d) return null;
  const j = jpegInfo(d.bytes);
  if (j) return j.orientation > 4 ? { width: j.height, height: j.width } : { width: j.width, height: j.height };
  const b = d.bytes;
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50) return null;
  const at = (o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
  return at(16) && at(20) ? { width: at(16), height: at(20) } : null;
}

/**
 * Where a JPEG's stored picture goes in the unit square of the displayed one, as [a b c d e f] (y up): the identity
 * unless EXIF turns it. The writers put it in front of the entity's own placement.
 */
export function orientationMatrix(o: number): [number, number, number, number, number, number] {
  switch (o) {
    case 2: return [-1, 0, 0, 1, 1, 0];
    case 3: return [-1, 0, 0, -1, 1, 1];
    case 4: return [1, 0, 0, -1, 0, 1];
    case 5: return [0, -1, -1, 0, 1, 1];
    case 6: return [0, -1, 1, 0, 0, 1];
    case 7: return [0, 1, 1, 0, 0, 0];
    case 8: return [0, 1, -1, 0, 1, 0];
    default: return [1, 0, 0, 1, 0, 0];
  }
}
