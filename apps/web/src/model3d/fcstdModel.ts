import type { FcstdModel, FcstdNode } from "@sketchor/core";
import { placeMesh } from "./placeMesh";
import type { OcctMesh, OcctNode, OcctResult } from "./types";

export const FCSTD_MESSAGES = {
  unreadable: "Some shapes in this FreeCAD file could not be read and are not shown.",
};

/** FreeCAD's shapes, read by OpenCascade one file at a time, put together the way FreeCAD shows them. */
export async function fcstdToOcct(
  model: FcstdModel & { readShape: (file: string) => Promise<Uint8Array | undefined> },
  readBrep: (bytes: Uint8Array) => OcctResult,
): Promise<{ result: OcctResult; notes: string[] }> {
  const notes = [...model.notes];
  const read = new Map<string, OcctMesh[]>();
  let failed = false;
  for (const { file } of model.shapes) {
    if (read.has(file)) continue;
    let meshes: OcctMesh[] = [];
    try {
      const bytes = await model.readShape(file);
      // FreeCAD writes an empty file for an empty shape.
      if (bytes?.length) {
        const result = readBrep(bytes);
        if (result?.success) meshes = result.meshes ?? [];
        else failed = true;
      }
    } catch {
      failed = true;
    }
    read.set(file, meshes);
  }
  const meshes: OcctMesh[] = [];
  const placed = model.shapes.map((shape) => {
    const own = read.get(shape.file)!;
    const faceCount = own.reduce((n, m) => n + (m.brep_faces?.length ?? 0), 0);
    const colors = shape.faceColors?.length === faceCount ? shape.faceColors : undefined;
    let face = 0;
    return own.map((mesh) => {
      const copy = placeMesh(mesh, shape.matrix);
      copy.name = shape.name;
      if (shape.color) copy.color = shape.color;
      if (colors) copy.brep_faces = copy.brep_faces?.map((f) => ({ ...f, color: colors[face++] }));
      return meshes.push(copy) - 1;
    });
  });
  const node = (from: FcstdNode): OcctNode => ({
    name: from.name,
    meshes: from.shapes.flatMap((i) => placed[i]),
    children: from.children.map(node).filter((c) => c.meshes!.length || c.children!.length),
  });
  if (failed) notes.push(FCSTD_MESSAGES.unreadable);
  return { result: { success: true, meshes, root: node(model.root) }, notes };
}
