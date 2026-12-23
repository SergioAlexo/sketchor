/**
 * SolidWorks' cached display tessellation (`Contents/DisplayLists`): one table
 * of triangle strips per B-rep face, in metres. It is what SolidWorks itself
 * draws, so it is as fine as the saved view, not exact geometry. Layout from
 * cadmpeg's SLDPRT specification §8 (CC BY 4.0).
 *
 * Tables are found by their six typed array descriptors, whose lengths have to
 * agree with each other, so the surrounding records need no decoding.
 */

export interface FaceTessellation {
  /** xyz per vertex, millimetres. */
  positions: number[];
  /** Empty, or parallel to `positions`. */
  normals: number[];
  indices: number[];
}

/** (item size, kind) of the six arrays; every one has flags = 2. */
const SHAPE: readonly [number, number][] = [[4, 8], [12, 100], [12, 100], [4, 8], [4, 8], [1, 8]];
const MAX_VERTICES = 8_000_000;

export function readDisplayList(data: Uint8Array): FaceTessellation[] {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const faces: FaceTessellation[] = [];
  let vertices = 0;

  const table = (start: number): number => {
    const at: number[] = [];
    const counts: number[] = [];
    let o = start;
    for (const [size, kind] of SHAPE) {
      if (o + 16 > data.length) return 0;
      if (view.getUint32(o, true) !== size || view.getUint32(o + 4, true) !== kind || view.getUint32(o + 8, true) !== 2) return 0;
      const n = view.getUint32(o + 12, true);
      if (n > (data.length - o - 16) / size) return 0;
      at.push(o + 16);
      counts.push(n);
      o += 16 + n * size;
    }
    const [strips, count, normalCount] = counts;
    let sum = 0;
    const lengths: number[] = [];
    for (let i = 0; i < strips; i++) {
      const len = view.getUint32(at[0] + i * 4, true);
      if (len < 3) return 0;
      lengths.push(len);
      sum += len;
    }
    if (strips === 0 || sum !== count || (normalCount !== 0 && normalCount !== count)) return 0;
    if ((vertices += count) > MAX_VERTICES) return 0;

    const floats = (from: number, n: number, scale: number): number[] | null => {
      const out = new Array<number>(n * 3);
      for (let i = 0; i < n * 3; i++) {
        const v = view.getFloat32(from + i * 4, true) * scale;
        if (!Number.isFinite(v)) return null;
        out[i] = v;
      }
      return out;
    };
    const positions = floats(at[1], count, 1000);
    const normals = floats(at[2], normalCount, 1);
    if (!positions || !normals) return 0;

    const indices: number[] = [];
    let base = 0;
    for (const len of lengths) {
      for (let k = 0; k + 2 < len; k++) {
        let [a, b, c] = k % 2 ? [base + k + 1, base + k, base + k + 2] : [base + k, base + k + 1, base + k + 2];
        // Wind each triangle to agree with the stored normals, where there are any.
        if (normals.length && facing(positions, normals, a, b, c) < 0) [b, c] = [c, b];
        indices.push(a, b, c);
      }
      base += len;
    }
    faces.push({ positions, normals, indices });
    return o - start;
  };

  // Every table opens with item size 4, kind 8, flags 2.
  for (let i = data.indexOf(4); i >= 0 && i + 16 <= data.length; i = data.indexOf(4, i + 1)) {
    if (data[i + 1] || data[i + 2] || data[i + 3] || data[i + 4] !== 8 || data[i + 8] !== 2) continue;
    const used = table(i);
    if (used) i += used - 1;
  }
  return faces;
}

function facing(p: number[], n: number[], a: number, b: number, c: number): number {
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
  const nx = n[a * 3] + n[b * 3] + n[c * 3], ny = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1], nz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2];
  return (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
}
