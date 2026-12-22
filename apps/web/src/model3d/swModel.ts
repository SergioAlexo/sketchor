import { solidworksAssembly, solidworksFaces, type AssemblyNode, type FaceTessellation } from "@sketchor/core";
import type { OcctMesh, OcctNode, OcctResult } from "./types";

/**
 * SolidWorks' cached tessellation in the shape `buildModel` takes: one mesh per
 * part or placed component, one B-rep face per cached face.
 */
export function solidworksToOcct(bytes: Uint8Array, name: string): OcctResult | null {
  const label = name.replace(/\.[^.]*$/, "") || "Part";
  const assembly = /\.sldasm$/i.test(name) ? solidworksAssembly(bytes) : null;
  const meshes: OcctMesh[] = [];
  if (assembly) {
    const node = (from: AssemblyNode): OcctNode => {
      const own = from.faces.length ? [meshes.push(toMesh(from.name, from.faces)) - 1] : [];
      return { name: from.name, meshes: own, children: from.children.map(node) };
    };
    const root = node(assembly);
    return { success: true, meshes, root };
  }
  const faces = solidworksFaces(bytes);
  if (!faces.length) return null;
  meshes.push(toMesh(label, faces));
  return { success: true, meshes, root: { name: label, meshes: [0] } };
}

function toMesh(name: string, faces: FaceTessellation[]): OcctMesh {
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  const brep_faces: { first: number; last: number }[] = [];
  for (const face of faces) {
    if (!face.indices.length) continue;
    const base = position.length / 3;
    const first = index.length / 3;
    const normals = face.normals.length ? face.normals : flatNormals(face.positions, face.indices);
    for (const v of face.positions) position.push(v);
    for (const v of normals) normal.push(v);
    for (const i of face.indices) index.push(base + i);
    brep_faces.push({ first, last: index.length / 3 - 1 });
  }
  return { name, brep_faces, attributes: { position: { array: position }, normal: { array: normal } }, index: { array: index } };
}

function flatNormals(p: number[], indices: number[]): number[] {
  const out = new Array<number>(p.length).fill(0);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const u = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const v = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    for (const at of [a, b, c]) for (let k = 0; k < 3; k++) out[at + k] += n[k];
  }
  for (let i = 0; i < out.length; i += 3) {
    const len = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    for (let k = 0; k < 3; k++) out[i + k] /= len;
  }
  return out;
}
