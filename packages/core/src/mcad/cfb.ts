/**
 * OLE2 / Compound File Binary reader: the envelope of Autodesk Inventor files
 * and of SolidWorks files saved before 2015. Never throws; a broken chain or
 * directory yields fewer streams.
 */

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffa; // every value at or above this is a marker, not a sector
const MAX_STREAM = 512 * 1024 * 1024;

export interface CfbStream {
  /** Slash-joined storage path, e.g. `Contents/DisplayLists`. */
  path: string;
  size: number;
  read(): Uint8Array;
}

export const isCfb = (b: Uint8Array): boolean => b.length >= 512 && MAGIC.every((v, i) => b[i] === v);

export function readCfb(bytes: Uint8Array): CfbStream[] {
  if (!isCfb(bytes)) return [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number): number => (o >= 0 && o + 4 <= bytes.length ? view.getUint32(o, true) : END + 4);
  const shift = view.getUint16(30, true);
  if (shift !== 9 && shift !== 12) return [];
  const ss = 1 << shift;
  const maxSectors = Math.ceil(bytes.length / ss);
  const offsetOf = (sector: number) => (sector + 1) * ss;

  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const s = u32(76 + i * 4);
    if (s < END) fatSectors.push(s);
  }
  for (let s = u32(68), seen = 0; s < END && seen < maxSectors; seen++) {
    const base = offsetOf(s);
    for (let i = 0; i < ss / 4 - 1; i++) {
      const v = u32(base + i * 4);
      if (v < END) fatSectors.push(v);
    }
    s = u32(base + ss - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors.slice(0, maxSectors)) for (let i = 0; i < ss / 4; i++) fat.push(u32(offsetOf(s) + i * 4));

  const chain = (start: number, table: number[]): number[] => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let s = start; s < END && s < table.length && !seen.has(s); s = table[s]) {
      seen.add(s);
      out.push(s);
    }
    return out;
  };
  const readRegular = (start: number, size: number): Uint8Array => {
    const out = new Uint8Array(Math.min(size, MAX_STREAM, bytes.length));
    let at = 0;
    for (const s of chain(start, fat)) {
      if (at >= out.length) break;
      const o = offsetOf(s);
      const part = bytes.subarray(o, Math.min(o + ss, o + (out.length - at), bytes.length));
      out.set(part, at);
      at += part.length;
    }
    return out.subarray(0, at);
  };

  const dirBytes = readRegular(u32(48), MAX_STREAM);
  const dir = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  interface Entry { name: string; type: number; left: number; right: number; child: number; start: number; size: number }
  const entries: Entry[] = [];
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const len = Math.min(Math.max(dir.getUint16(o + 64, true) - 2, 0), 62);
    let name = "";
    for (let i = 0; i < len; i += 2) name += String.fromCharCode(dir.getUint16(o + i, true));
    entries.push({
      name,
      type: dirBytes[o + 66],
      left: dir.getUint32(o + 68, true),
      right: dir.getUint32(o + 72, true),
      child: dir.getUint32(o + 76, true),
      start: dir.getUint32(o + 116, true),
      size: dir.getUint32(o + 120, true),
    });
  }
  const root = entries[0];
  if (!root || root.type !== 5) return [];

  const cutoff = u32(56);
  let mini: Uint8Array | null = null;
  let miniFat: number[] | null = null;
  const readMini = (start: number, size: number): Uint8Array => {
    if (!mini || !miniFat) {
      mini = readRegular(root.start, root.size);
      miniFat = [];
      for (const s of chain(u32(60), fat)) for (let i = 0; i < ss / 4; i++) miniFat.push(u32(offsetOf(s) + i * 4));
    }
    const out = new Uint8Array(Math.min(size, mini.length));
    let at = 0;
    for (const s of chain(start, miniFat)) {
      if (at >= out.length) break;
      const part = mini.subarray(s * 64, Math.min(s * 64 + 64, s * 64 + (out.length - at), mini.length));
      out.set(part, at);
      at += part.length;
    }
    return out.subarray(0, at);
  };

  const streams: CfbStream[] = [];
  const visited = new Set<number>();
  // An explicit stack: the sibling trees come from the file and may be deep or cyclic.
  const todo: [number, string][] = [[root.child, ""]];
  while (todo.length) {
    const [id, prefix] = todo.pop()!;
    const e = entries[id];
    if (!e || visited.has(id)) continue;
    visited.add(id);
    todo.push([e.left, prefix], [e.right, prefix]);
    const path = prefix + e.name;
    if (e.type === 1) todo.push([e.child, `${path}/`]);
    else if (e.type === 2) {
      streams.push({ path, size: e.size, read: () => (e.size < cutoff ? readMini(e.start, e.size) : readRegular(e.start, e.size)) });
    }
  }
  return streams;
}
