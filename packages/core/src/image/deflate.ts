/**
 * DEFLATE compressor (RFC 1951) in a zlib wrapper - the counterpart of `pdf/inflate.ts`, synchronous because every
 * writer that needs it (PNG data URIs, PDF and EPS images) is. LZ77 over hash chains, one dynamic Huffman table per
 * block, a stored block when compressing does not pay. Aims at small and predictable, not at zlib's last few percent.
 */

const L_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const L_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const D_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const D_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const WINDOW = 32768;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const CHAIN = 24;
/** Symbols per block: enough for the tables to pay, few enough to follow a change in the data. */
const BLOCK_SYMBOLS = 48_000;

const codeOf = (bases: readonly number[], v: number): number => {
  let lo = 0;
  let hi = bases.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bases[mid]! <= v) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};
const L_CODE = Uint8Array.from({ length: MAX_MATCH + 1 }, (_, i) => (i < MIN_MATCH ? 0 : codeOf(L_BASE, i)));
const D_CODE = Uint8Array.from({ length: WINDOW + 1 }, (_, i) => (i < 1 ? 0 : codeOf(D_BASE, i)));

/** Code lengths of a Huffman code for `freq`, none longer than `limit`. At least two symbols get a code, as decoders expect. */
function huffmanLengths(freq: ArrayLike<number>, limit: number): Uint8Array {
  const n = freq.length;
  const lens = new Uint8Array(n);
  let f = Float64Array.from({ length: n }, (_, i) => freq[i]!);
  let used = 0;
  for (let i = 0; i < n; i++) if (f[i]! > 0) used++;
  for (let i = 0; used < 2 && i < n; i++) {
    if (f[i] === 0) {
      f[i] = 1;
      used++;
    }
  }
  for (;;) {
    // Two-queue construction over the sorted leaves; `up` holds each node's parent.
    const leaves = Array.from({ length: n }, (_, i) => i).filter((i) => f[i]! > 0).sort((a, b) => f[a]! - f[b]! || a - b);
    const m = leaves.length;
    const weight = new Float64Array(2 * m - 1);
    const up = new Int32Array(2 * m - 1);
    leaves.forEach((s, i) => (weight[i] = f[s]!));
    let [a, b] = [0, m];
    for (let k = m; k < 2 * m - 1; k++) {
      let w = 0;
      for (let t = 0; t < 2; t++) {
        const pick = a < m && (b >= k || weight[a]! <= weight[b]!) ? a++ : b++;
        w += weight[pick]!;
        up[pick] = k;
      }
      weight[k] = w;
    }
    const depth = new Uint8Array(2 * m - 1);
    let max = 0;
    for (let k = 2 * m - 3; k >= 0; k--) {
      depth[k] = Math.min(255, depth[up[k]!]! + 1);
      if (k < m && depth[k]! > max) max = depth[k]!;
    }
    if (max <= limit) {
      leaves.forEach((s, i) => (lens[s] = depth[i]!));
      return lens;
    }
    f = f.map((v) => (v > 0 ? Math.ceil(v / 4) : 0)); // too deep: flatten the counts and try again
  }
}

/** Canonical codes for `lens`, bit-reversed the way the stream wants them. */
function codesOf(lens: Uint8Array): Uint16Array {
  const count = new Uint16Array(16);
  for (const l of lens) if (l) count[l]!++;
  const next = new Uint16Array(16);
  for (let l = 1, c = 0; l < 16; l++) next[l] = c = (c + (l > 1 ? count[l - 1]! : 0)) << 1;
  return Uint16Array.from(lens, (l) => {
    if (!l) return 0;
    let c = next[l]!++;
    let r = 0;
    for (let i = 0; i < l; i++) {
      r = (r << 1) | (c & 1);
      c >>= 1;
    }
    return r;
  });
}

class Bits {
  buf: Uint8Array;
  n = 0;
  private acc = 0;
  private bits = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(size);
  }
  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    const g = new Uint8Array(Math.max(this.n + k, this.buf.length * 2));
    g.set(this.buf);
    this.buf = g;
  }
  put(v: number, len: number): void {
    this.acc |= v << this.bits;
    this.bits += len;
    while (this.bits >= 8) {
      this.room(1);
      this.buf[this.n++] = this.acc & 255;
      this.acc >>>= 8;
      this.bits -= 8;
    }
  }
  align(): void {
    if (this.bits) this.put(0, 8 - this.bits);
  }
  bytes(b: Uint8Array): void {
    this.room(b.length);
    this.buf.set(b, this.n);
    this.n += b.length;
  }
}

function writeBlock(o: Bits, lits: Uint16Array, dists: Uint16Array, n: number, raw: Uint8Array, last: boolean): void {
  const lf = new Uint32Array(286);
  const df = new Uint32Array(30);
  lf[256] = 1;
  for (let i = 0; i < n; i++) {
    if (dists[i]) {
      lf[257 + L_CODE[lits[i]!]!]!++;
      df[D_CODE[dists[i]!]!]!++;
    } else lf[lits[i]!]!++;
  }
  const ll = huffmanLengths(lf, 15);
  const dl = huffmanLengths(df, 15);
  let hlit = 286;
  while (hlit > 257 && !ll[hlit - 1]) hlit--;
  let hdist = 30;
  while (hdist > 1 && !dl[hdist - 1]) hdist--;

  // The code lengths, run-length coded: [symbol, extra value, extra bits].
  const all = [...ll.subarray(0, hlit), ...dl.subarray(0, hdist)];
  const rle: [number, number, number][] = [];
  for (let i = 0; i < all.length; ) {
    const v = all[i]!;
    let run = 1;
    while (i + run < all.length && all[i + run] === v) run++;
    i += run;
    if (v !== 0) {
      rle.push([v, 0, 0]);
      run--;
    }
    while (run >= 3) {
      const k = Math.min(run, v === 0 ? 138 : 6);
      rle.push(v !== 0 ? [16, k - 3, 2] : k <= 10 ? [17, k - 3, 3] : [18, k - 11, 7]);
      run -= k;
    }
    while (run-- > 0) rle.push([v, 0, 0]);
  }
  const cf = new Uint32Array(19);
  for (const [s] of rle) cf[s]!++;
  const cl = huffmanLengths(cf, 7);
  let hclen = 19;
  while (hclen > 4 && !cl[CL_ORDER[hclen - 1]!]) hclen--;

  let size = 17 + hclen * 3;
  for (const [s, , x] of rle) size += cl[s]! + x;
  lf.forEach((c, s) => (size += c * (ll[s]! + (s > 256 ? L_EXTRA[s - 257]! : 0))));
  df.forEach((c, s) => (size += c * (dl[s]! + D_EXTRA[s]!)));
  if (size / 8 > raw.length + 5 * Math.ceil(raw.length / 65535)) {
    for (let i = 0; i < raw.length || i === 0; i += 65535) {
      const part = raw.subarray(i, i + 65535);
      o.put(last && i + 65535 >= raw.length ? 1 : 0, 3);
      o.align();
      o.put(part.length, 16);
      o.put(~part.length & 0xffff, 16);
      o.bytes(part);
    }
    return;
  }

  o.put(last ? 1 : 0, 1);
  o.put(2, 2);
  o.put(hlit - 257, 5);
  o.put(hdist - 1, 5);
  o.put(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) o.put(cl[CL_ORDER[i]!]!, 3);
  const cc = codesOf(cl);
  for (const [s, v, x] of rle) {
    o.put(cc[s]!, cl[s]!);
    if (x) o.put(v, x);
  }
  const lc = codesOf(ll);
  const dc = codesOf(dl);
  for (let i = 0; i < n; i++) {
    const d = dists[i]!;
    const v = lits[i]!;
    if (!d) {
      o.put(lc[v]!, ll[v]!);
      continue;
    }
    const a = L_CODE[v]!;
    o.put(lc[257 + a]!, ll[257 + a]!);
    if (L_EXTRA[a]) o.put(v - L_BASE[a]!, L_EXTRA[a]!);
    const b = D_CODE[d]!;
    o.put(dc[b]!, dl[b]!);
    if (D_EXTRA[b]) o.put(d - D_BASE[b]!, D_EXTRA[b]!);
  }
  o.put(lc[256]!, ll[256]!);
}

function adler32(b: Uint8Array): number {
  let x = 1;
  let y = 0;
  for (let i = 0; i < b.length; ) {
    const end = Math.min(b.length, i + 3800); // the sums stay under 2^31 for this long
    for (; i < end; i++) {
      x += b[i]!;
      y += x;
    }
    x %= 65521;
    y %= 65521;
  }
  return ((y << 16) | x) >>> 0;
}

/** `src` as a zlib stream (what PNG `IDAT` and PDF / PostScript `FlateDecode` hold). */
export function deflate(src: Uint8Array): Uint8Array {
  const o = new Bits(Math.max(64, src.length >> 2));
  o.put(0x78, 8);
  o.put(0x9c, 8);
  const head = new Int32Array(1 << 15).fill(-1);
  const prev = new Int32Array(WINDOW);
  const lits = new Uint16Array(BLOCK_SYMBOLS);
  const dists = new Uint16Array(BLOCK_SYMBOLS);
  const N = src.length;
  let n = 0;
  let from = 0;
  const add = (i: number): number => {
    const h = ((src[i]! << 10) ^ (src[i + 1]! << 5) ^ src[i + 2]!) & 0x7fff;
    const at = head[h]!;
    prev[i & (WINDOW - 1)] = at;
    head[h] = i;
    return at;
  };
  let i = 0;
  while (i < N) {
    let best = 0;
    let dist = 0;
    if (i + MIN_MATCH <= N) {
      let at = add(i);
      const max = Math.min(MAX_MATCH, N - i);
      for (let k = 0; k < CHAIN && at >= 0 && i - at <= WINDOW; k++) {
        if (best === 0 || src[at + best] === src[i + best]) {
          let l = 0;
          while (l < max && src[at + l] === src[i + l]) l++;
          if (l > best) {
            best = l;
            dist = i - at;
            if (l === max) break;
          }
        }
        const p = prev[at & (WINDOW - 1)]!;
        if (p >= at) break; // overwritten by a newer position
        at = p;
      }
    }
    if (best >= MIN_MATCH) {
      lits[n] = best;
      dists[n++] = dist;
      const end = i + best;
      for (i++; i < end; i++) if (i + MIN_MATCH <= N) add(i);
    } else {
      lits[n] = src[i++]!;
      dists[n++] = 0;
    }
    if (n === BLOCK_SYMBOLS) {
      writeBlock(o, lits, dists, n, src.subarray(from, i), i >= N);
      from = i;
      n = 0;
    }
  }
  if (n > 0 || N === 0) writeBlock(o, lits, dists, n, src.subarray(from), true);
  o.align();
  const ad = adler32(src);
  o.bytes(Uint8Array.of(ad >>> 24, (ad >>> 16) & 255, (ad >>> 8) & 255, ad & 255));
  return o.buf.slice(0, o.n);
}
