/**
 * SolidWorks (.sldprt .sldasm .slddrw) and Autodesk Inventor (.ipt .iam .idw)
 * files: the saved preview picture and, where SolidWorks cached one, the
 * display tessellation. Exact B-rep geometry is not read.
 */
import { readAssemblyStreams, type AssemblyNode } from "./assembly";
import { readDisplayList, type FaceTessellation } from "./displayList";
import { previewFromStreams, type McadPreview } from "./preview";
import { contentOf, readStreams } from "./streams";

export type { AssemblyNode } from "./assembly";
export type { FaceTessellation } from "./displayList";
export type { McadPreview } from "./preview";

export function mcadPreview(bytes: Uint8Array): McadPreview | null {
  try {
    return previewFromStreams(readStreams(bytes));
  } catch {
    return null;
  }
}

/** One entry per B-rep face, millimetres; empty when the file caches no tessellation. */
export function solidworksFaces(bytes: Uint8Array): FaceTessellation[] {
  try {
    return readStreams(bytes)
      .filter((s) => /(^|\/)DisplayLists(__ZLB)?$/.test(s.path))
      .flatMap((s) => readDisplayList(contentOf(s)));
  } catch {
    return [];
  }
}

/** The component tree of a SolidWorks assembly with each mesh in place; null when it cannot be built. */
export function solidworksAssembly(bytes: Uint8Array): AssemblyNode | null {
  try {
    return readAssemblyStreams(readStreams(bytes));
  } catch {
    return null;
  }
}

export * from "./inventorAssembly";
