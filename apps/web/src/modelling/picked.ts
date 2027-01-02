import { faceRef, type FaceRef, type PartTopology, type Vec3, type VertexRef } from "@sketchor/core";
import type { SelRef } from "../model3d/measure";
import type { PartView } from "./partStore";

/** Turns what is picked in the 3D view into what a sketch or a feature saves about it. */

const vec = (a: ArrayLike<number>, i: number): Vec3 => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];

/** A point that is surely on the face: the middle of its largest triangle. */
function pointOn({ model }: PartView, face: number): Vec3 {
  const m = model!;
  let best: Vec3 = [0, 0, 0];
  let size = -1;
  for (let k = m.faces.triStart[face]; k < m.faces.triStart[face] + m.faces.triCount[face]; k++) {
    const [a, b, c] = [0, 1, 2].map((i) => vec(m.positions, m.indices[k * 3 + i]));
    const [u, v] = [b.map((n, i) => n - a[i]), c.map((n, i) => n - a[i])];
    const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
    if (area > size) [size, best] = [area, a.map((n, i) => (n + b[i] + c[i]) / 3) as Vec3];
  }
  return best;
}

/** The face picked last, or null. `flat`: only if it is a plane. */
export function pickedFace(part: PartView, selection: readonly SelRef[], flat = true): FaceRef | null {
  const ref = selection.at(-1);
  if (!part.model || ref?.kind !== "face" || (flat && !part.model.faces.planar[ref.index])) return null;
  return faceRef(part.names?.faces[ref.index] ?? [], pointOn(part, ref.index), flat ? vec(part.model.faces.normal, ref.index) : undefined);
}

export function pickedCorner(part: PartView, selection: readonly SelRef[]): VertexRef | null {
  const ref = selection.at(-1);
  if (!part.model || ref?.kind !== "vertex") return null;
  const at = vec(part.model.nodes.xyz, ref.index);
  const near = (part.names?.corners ?? []).map((c) => ({ c, d: Math.hypot(...c.at.map((v, k) => v - at[k])) })).sort((a, b) => a.d - b.d)[0];
  return near && near.d < 1e-2 ? { vertex: near.c.faces, at: near.c.at } : null;
}

/** The shown part as far as a plane on one of its faces needs it, to preview a plane on it without asking the engine. */
export function shownTopology(part: PartView | undefined): PartTopology | null {
  if (!part?.model || !part.names) return null;
  const { model, names } = part;
  const faces = names.faces.map((n, i) => ({ names: n, plane: model.faces.planar[i] ? [...vec(model.faces.centroid, i), ...vec(model.faces.normal, i)] : null }));
  return { faces, vertices: [], distance: (i, at) => Math.hypot(...pointOn(part, i).map((v, k) => v - at[k])) };
}
