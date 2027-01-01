import type { OcctMesh } from "./types";

/** Affine map, three rows of four. */
export type Matrix34 = ArrayLike<number>;

/**
 * A copy of a mesh somewhere else: one file's geometry is read once and placed wherever an assembly uses it.
 * Scales and mirrors are allowed; a mirror turns the triangles round so that the faces still look outwards.
 */
export function placeMesh(mesh: OcctMesh, m: Matrix34 | null): OcctMesh {
  const from = mesh.attributes?.position?.array;
  if (!m || !from) return { ...mesh };
  const position = new Float32Array(from.length);
  for (let i = 0; i + 2 < from.length; i += 3) {
    for (let r = 0; r < 3; r++) position[i + r] = m[r * 4] * from[i] + m[r * 4 + 1] * from[i + 1] + m[r * 4 + 2] * from[i + 2] + m[r * 4 + 3];
  }
  // Normals turn with the cofactors, which stay right under an uneven scale.
  const c = [
    m[5] * m[10] - m[6] * m[9], m[6] * m[8] - m[4] * m[10], m[4] * m[9] - m[5] * m[8],
    m[2] * m[9] - m[1] * m[10], m[0] * m[10] - m[2] * m[8], m[1] * m[8] - m[0] * m[9],
    m[1] * m[6] - m[2] * m[5], m[2] * m[4] - m[0] * m[6], m[0] * m[5] - m[1] * m[4],
  ];
  const mirrored = m[0] * c[0] + m[1] * c[1] + m[2] * c[2] < 0;
  const sign = mirrored ? -1 : 1;
  const old = mesh.attributes?.normal?.array;
  let normal: Float32Array | undefined;
  if (old) {
    normal = new Float32Array(old.length);
    for (let i = 0; i + 2 < old.length; i += 3) {
      const n = [0, 1, 2].map((r) => sign * (c[r * 3] * old[i] + c[r * 3 + 1] * old[i + 1] + c[r * 3 + 2] * old[i + 2]));
      const len = Math.hypot(n[0], n[1], n[2]) || 1;
      for (let r = 0; r < 3; r++) normal[i + r] = n[r] / len;
    }
  }
  let index = mesh.index;
  if (mirrored && index) {
    const turned = Uint32Array.from(index.array);
    for (let i = 0; i + 2 < turned.length; i += 3) [turned[i + 1], turned[i + 2]] = [turned[i + 2], turned[i + 1]];
    index = { array: turned };
  }
  return { ...mesh, attributes: { position: { array: position }, ...(normal ? { normal: { array: normal } } : {}) }, index };
}
