/**
 * The stream filters PDF and PostScript share, except the picture codecs (JPEG, fax, JPEG 2000). Every decoder is
 * capped, takes damaged data as far as it goes and never throws.
 */
import { inflate } from "../pdf/inflate";
import { paeth } from "./codec";

export const MAX_FILTER_BYTES = 256 * 1024 * 1024;

/** The number-valued entries of a filter's parameter dictionary. */
export interface FilterParams {
  Predictor?: number;
  Colors?: number;
  BitsPerComponent?: number;
  Columns?: number;
  EarlyChange?: number;
}

class Sink {
  private b: Uint8Array;
  n = 0;
  constructor(size: number) {
    this.b = new Uint8Array(Math.max(64, size));
  }
  push(v: number): void {
    if (this.n === this.b.length) {
      const g = new Uint8Array(this.b.length * 2);
      g.set(this.b);
      this.b = g;
    }
    this.b[this.n++] = v;
  }
  at(i: number): number {
    return this.b[i]!;
  }
  done(): Uint8Array {
    return this.b.slice(0, this.n);
  }
  get full(): boolean {
    return this.n > MAX_FILTER_BYTES;
  }
}

/** Decoded bytes, or null when the filter is not one of these. */
export function decodeFilter(name: string, d: Uint8Array, params: FilterParams = {}): Uint8Array | null {
  switch (name) {
    case "FlateDecode": return unpredict(inflate(d, MAX_FILTER_BYTES), params);
    case "LZWDecode": return unpredict(lzw(d, params.EarlyChange ?? 1), params);
    case "ASCIIHexDecode": return asciiHex(d);
    case "ASCII85Decode": return ascii85(d);
    case "RunLengthDecode": return runLength(d);
    default: return null;
  }
}

export function asciiHex(d: Uint8Array): Uint8Array {
  const out = new Sink(d.length >> 1);
  let hi = -1;
  for (const c of d) {
    if (c === 62) break;
    const v = c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1;
    if (v < 0) continue;
    if (hi < 0) hi = v;
    else {
      out.push(hi * 16 + v);
      hi = -1;
    }
  }
  if (hi >= 0) out.push(hi * 16);
  return out.done();
}

/** ASCII85 up to its `~` (white space skipped, `z` = four zeros, a partial last group handled). */
export function ascii85(d: Uint8Array): Uint8Array {
  const out = new Sink(Math.ceil((d.length * 4) / 5));
  let v = 0;
  let n = 0;
  for (const c of d) {
    if (c === 126 || out.full) break;
    if (c === 122 && n === 0) {
      for (let k = 0; k < 4; k++) out.push(0);
      continue;
    }
    if (c < 33 || c > 117) continue;
    v = v * 85 + c - 33;
    if (++n < 5) continue;
    for (let s = 16777216; s >= 1; s /= 256) out.push(Math.floor(v / s) & 255);
    v = n = 0;
  }
  if (n > 1) {
    for (let k = n; k < 5; k++) v = v * 85 + 84;
    for (let k = 0, s = 16777216; k < n - 1; k++, s /= 256) out.push(Math.floor(v / s) & 255);
  }
  return out.done();
}

export function runLength(d: Uint8Array): Uint8Array {
  const out = new Sink(d.length * 2);
  let i = 0;
  while (i < d.length && !out.full) {
    const l = d[i++]!;
    if (l === 128) break;
    if (l < 128) for (let k = 0; k <= l && i < d.length; k++) out.push(d[i++]!);
    else {
      const v = d[i++] ?? 0;
      for (let k = 0; k < 257 - l; k++) out.push(v);
    }
  }
  return out.done();
}

export function lzw(d: Uint8Array, early: number): Uint8Array {
  const out = new Sink(d.length * 3);
  // Each table entry is where its string stands in the output already written.
  const at = new Uint32Array(4096);
  const len = new Uint32Array(4096);
  let size = 258;
  let bits = 9;
  let acc = 0;
  let have = 0;
  let prevAt = -1;
  let prevLen = 0;
  for (let i = 0; !out.full; ) {
    while (have < bits && i < d.length) {
      acc = ((acc << 8) | d[i++]!) & 0xffffff;
      have += 8;
    }
    if (have < bits) break;
    const code = (acc >> (have - bits)) & ((1 << bits) - 1);
    have -= bits;
    if (code === 256) {
      size = 258;
      bits = 9;
      prevAt = -1;
      continue;
    }
    if (code === 257) break;
    const start = out.n;
    if (code < 256) out.push(code);
    else if (code < size) for (let k = 0, s = at[code]!; k < len[code]!; k++) out.push(out.at(s + k));
    else if (prevAt >= 0) {
      for (let k = 0; k < prevLen; k++) out.push(out.at(prevAt + k));
      out.push(out.at(prevAt));
    } else break;
    if (prevAt >= 0 && size < 4096) {
      at[size] = prevAt; // the previous string and the byte that followed it
      len[size++] = prevLen + 1;
    }
    prevAt = start;
    prevLen = out.n - start;
    const next = size + early;
    bits = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
  }
  return out.done();
}

/** Undoes the PNG (10..15) and TIFF (2) predictors. */
export function unpredict(data: Uint8Array, p: FilterParams): Uint8Array {
  const pred = p.Predictor ?? 1;
  if (!(pred >= 2)) return data;
  const pos = (v: number | undefined, d: number) => Math.max(1, Math.floor(v ?? d) || d);
  const colors = pos(p.Colors, 1);
  const bpc = pos(p.BitsPerComponent, 8);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((colors * bpc * pos(p.Columns, 1)) / 8);
  if (rowBytes > 1 << 26) return data;
  if (pred === 2) {
    if (bpc !== 8) return data;
    const out = new Uint8Array(data);
    for (let r = 0; r + rowBytes <= out.length; r += rowBytes) for (let i = bpp; i < rowBytes; i++) out[r + i] = out[r + i]! + out[r + i - bpp]!;
    return out;
  }
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const src = r * (rowBytes + 1) + 1;
    const filter = data[src - 1];
    const dst = r * rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? out[dst + i - bpp]! : 0;
      const up = r > 0 ? out[dst - rowBytes + i]! : 0;
      const corner = r > 0 && i >= bpp ? out[dst - rowBytes + i - bpp]! : 0;
      out[dst + i] = data[src + i]! + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, corner) : 0);
    }
  }
  return out;
}
