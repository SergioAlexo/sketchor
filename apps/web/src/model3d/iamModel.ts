import type { AssemblyPlan, PlacedNode } from "@sketchor/core";
import { placeMesh } from "./placeMesh";
import type { OcctMesh, OcctNode, OcctResult } from "./types";

/** What the user is told; each has its translation (`core.*` and `corev.*` messages). */
export const IAM_MESSAGES = {
  needParts: "An Inventor assembly keeps its parts in separate files. Choose the folder that holds them.",
  noneFound: "None of this assembly's parts are in that folder.",
  empty: "Sketchor cannot find any components in this Inventor assembly; export it as STEP from Inventor",
  hidden: "Components hidden in Inventor are not shown.",
  unplaced: "Some components are left out because their position could not be read.",
  cut: "This assembly has more components than Sketchor can show; the rest are left out.",
};

const NAMES_SHOWN = 4;

/** "Not found: a.ipt, b.ipt", with the list kept to a readable length. */
export function notFoundNote(names: readonly string[]): string {
  return `Files not found: ${shortList(names)}`;
}
export function unreadableNote(names: readonly string[]): string {
  return `Parts that could not be read: ${shortList(names)}`;
}

function shortList(names: readonly string[]): string {
  const more = names.length - NAMES_SHOWN;
  const some = names.slice(0, NAMES_SHOWN).join(", ");
  return more > 0 ? some.concat(" (+", String(more), ")") : some;
}

/** Puts each part's geometry, read once, wherever the plan uses it. `readPart` gives null for a part it cannot read. */
export async function iamToOcct(plan: AssemblyPlan, readPart: (file: string) => Promise<OcctMesh[] | null>): Promise<{ result: OcctResult; notes: string[] }> {
  const geometry = new Map<string, OcctMesh[]>();
  const unreadable: string[] = [];
  for (const file of plan.parts) {
    const meshes = await readPart(file);
    if (meshes?.length) geometry.set(file, meshes);
    else unreadable.push(file.replace(/^.*\//, ""));
  }
  const meshes: OcctMesh[] = [];
  const node = (from: PlacedNode): OcctNode => ({
    name: from.name,
    meshes: (from.part ? geometry.get(from.part) ?? [] : []).map((mesh) => {
      const copy = placeMesh(mesh, from.matrix);
      copy.name = from.name;
      return meshes.push(copy) - 1;
    }),
    children: from.children.map(node).filter((c) => c.meshes!.length || c.children!.length),
  });
  const root = node(plan.root);
  const notes = [
    ...(plan.missing.length ? [notFoundNote(plan.missing)] : []),
    ...(unreadable.length ? [unreadableNote(unreadable)] : []),
    ...(plan.hidden ? [IAM_MESSAGES.hidden] : []),
    ...(plan.unplaced ? [IAM_MESSAGES.unplaced] : []),
    ...(plan.cut ? [IAM_MESSAGES.cut] : []),
  ];
  return { result: { success: true, meshes, root }, notes };
}
