/**
 * The preview picture SolidWorks and Inventor save inside their files: a PNG
 * (`PreviewPNG`, or an OLE summary property) or a device-independent bitmap.
 * This is what thumbnails and drawing files are shown from.
 */
import type { CfbStream } from "./cfb";
import { contentOf } from "./streams";

export interface McadPreview {
  mime: "image/png" | "image/bmp";
  data: Uint8Array;
  width: number;
  height: number;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_SIDE = 16384;

function findPng(d: Uint8Array): McadPreview | null {
  for (let at = d.indexOf(PNG[0]); at >= 0; at = d.indexOf(PNG[0], at + 1)) {
    if (!PNG.every((v, i) => d[at + i] === v)) continue;
    const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
    for (let o = at + 8; o + 12 <= d.length; ) {
      const len = view.getUint32(o);
      const next = o + 12 + len;
      if (next > d.length) break;
      // "IEND"
      if (view.getUint32(o + 4) === 0x49454e44) {
        const width = view.getUint32(at + 16);
        const height = view.getUint32(at + 20);
        if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) break;
        return { mime: "image/png", data: d.slice(at, next), width, height };
      }
      o = next;
    }
  }
  return null;
}

/** A bare BITMAPINFOHEADER near the start of a stream, turned into a .bmp file. */
function findDib(d: Uint8Array): McadPreview | null {
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  for (let at = 0; at <= Math.min(d.length - 40, 512); at++) {
    if (view.getUint32(at, true) !== 40 || view.getUint16(at + 12, true) !== 1) continue;
    const width = view.getInt32(at + 4, true);
    const height = Math.abs(view.getInt32(at + 8, true));
    const bits = view.getUint16(at + 14, true);
    if (width <= 0 || width > MAX_SIDE || !height || height > MAX_SIDE || ![1, 4, 8, 16, 24, 32].includes(bits)) continue;
    if (view.getUint32(at + 16, true) !== 0) continue; // uncompressed only
    const colours = bits <= 8 ? view.getUint32(at + 32, true) || 1 << bits : 0;
    const pixels = Math.ceil((width * bits) / 32) * 4 * height;
    const size = 40 + colours * 4 + pixels;
    if (at + size > d.length) continue;
    const data = new Uint8Array(14 + size);
    const head = new DataView(data.buffer);
    data[0] = 0x42;
    data[1] = 0x4d;
    head.setUint32(2, data.length, true);
    head.setUint32(10, 14 + 40 + colours * 4, true);
    data.set(d.subarray(at, at + size), 14);
    return { mime: "image/bmp", data, width, height };
  }
  return null;
}

export function previewFromStreams(streams: CfbStream[]): McadPreview | null {
  const candidates = streams.filter((s) => /(^|\/)preview(png)?$/i.test(s.path) || /(^|\/)(\u0005|summaryinformation)/i.test(s.path));
  let png: McadPreview | null = null;
  let dib: McadPreview | null = null;
  for (const s of candidates) {
    const d = contentOf(s);
    const p = findPng(d);
    if (p && (!png || p.width * p.height > png.width * png.height)) png = p;
    if (!p && !dib) dib = findDib(d);
  }
  return png ?? dib;
}
