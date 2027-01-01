/**
 * An Inventor assembly (.iam) names its parts by the path they had on the computer that saved it. These are the pure
 * steps between that list and a picture: which of the files at hand is meant, and where every part ends up once
 * sub-assemblies are opened too. Reading files is the caller's business.
 */

/** One component, as the reader module (native/ipt-reader) lists it. */
export interface InventorComponent {
  /** The path Inventor saved, usually absolute and from someone else's computer. */
  path: string;
  name: string;
  /** Three rows of four, millimetres; null when the file does not say where the component is. */
  matrix: number[] | null;
  /** Switched off in Inventor. Suppressed components are not listed at all. */
  hidden: boolean;
}

const segments = (path: string): string[] => path.split(/[\\/]+/).filter((s) => s && s !== ".");
const lower = (path: string): string[] => segments(path.toLowerCase());

/** Inventor keeps every earlier save of a part, under the same name, in folders called this. */
const isOldVersion = (parts: string[]): boolean => parts.slice(0, -1).includes("oldversions");

/**
 * The file `saved` means, out of `files` (paths below one folder), or null. The name must match; between files of one
 * name the one whose folders match the saved path furthest wins, then the one nearest to `from`, the file that asks.
 */
export function findComponentFile(saved: string, files: readonly string[], from = ""): string | null {
  const want = lower(saved);
  const name = want[want.length - 1];
  if (!name) return null;
  const home = lower(from).slice(0, -1);
  let best: string | null = null;
  let bestScore: number[] = [];
  for (const file of files) {
    const have = lower(file);
    if (have[have.length - 1] !== name) continue;
    if (isOldVersion(have) && !isOldVersion(want)) continue;
    let tail = 0;
    while (tail < have.length && tail < want.length && have[have.length - 1 - tail] === want[want.length - 1 - tail]) tail++;
    let shared = 0;
    while (shared < home.length && shared < have.length - 1 && home[shared] === have[shared]) shared++;
    const score = [tail, shared, -have.length];
    const d = score.map((v, i) => v - (bestScore[i] ?? -Infinity)).find((v) => v !== 0) ?? 0;
    if (best === null || d > 0) {
      best = file;
      bestScore = score;
    }
  }
  return best;
}

/** The list in the reader module's output. Throws when it is not one. */
export function parseComponents(json: string): InventorComponent[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) throw new Error("not a list of components");
  return list.map((c: Partial<InventorComponent>) => ({
    path: String(c.path ?? ""),
    name: String(c.name ?? ""),
    matrix: Array.isArray(c.matrix) && c.matrix.length === 12 && c.matrix.every(Number.isFinite) ? c.matrix : null,
    hidden: c.hidden === true,
  }));
}

/** A part or a sub-assembly in its place. */
export interface PlacedNode {
  name: string;
  /** The part file to show here; absent for an assembly. */
  part?: string;
  /** From the part's own coordinates to those of the top assembly. */
  matrix: number[];
  children: PlacedNode[];
}

export interface AssemblyPlan {
  root: PlacedNode;
  /** Every part file used, once each. */
  parts: string[];
  /** File names nothing was found for, or that could not be read as an assembly. */
  missing: string[];
  hidden: number;
  /** Components whose place the file does not give. */
  unplaced: number;
  /** There were more components than `MAX_COMPONENTS`; the rest are left out. */
  cut: boolean;
}

/** A damaged or hostile file could otherwise multiply itself without end through nested sub-assemblies. */
export const MAX_COMPONENTS = 20_000;
const MAX_DEPTH = 32;

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `a` after `b`, both three rows of four. */
function multiply(a: number[], b: number[]): number[] {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) out.push(a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0));
  }
  return out;
}

const fileName = (path: string): string => segments(path).pop() ?? path;

/** Follows an assembly down through its sub-assemblies. `read` gives a sub-assembly's components; it is asked once for each file. */
export async function planAssembly(
  name: string,
  components: readonly InventorComponent[],
  files: readonly string[],
  from: string,
  read: (file: string) => Promise<InventorComponent[]>,
): Promise<AssemblyPlan> {
  const parts = new Set<string>();
  const missing = new Set<string>();
  const assemblies = new Map<string, InventorComponent[] | null>();
  const found = new Map<string, string | null>();
  const plan: AssemblyPlan = { root: { name, matrix: IDENTITY, children: [] }, parts: [], missing: [], hidden: 0, unplaced: 0, cut: false };
  let count = 0;

  const expand = async (node: PlacedNode, list: readonly InventorComponent[], at: string, open: readonly string[]): Promise<void> => {
    const used = new Map<string, number>();
    for (const c of list) {
      if (c.hidden) {
        plan.hidden++;
        continue;
      }
      if (++count > MAX_COMPONENTS) {
        plan.cut = true;
        return;
      }
      const key = `${at}\n${c.path}`;
      if (!found.has(key)) found.set(key, findComponentFile(c.path, files, at));
      const file = found.get(key)!;
      if (!file) {
        missing.add(fileName(c.path));
        continue;
      }
      if (!c.matrix) {
        plan.unplaced++;
        continue;
      }
      const label = c.name || fileName(c.path).replace(/\.[^.]*$/, "");
      const nth = (used.get(label) ?? 0) + 1;
      used.set(label, nth);
      const child: PlacedNode = { name: c.name || `${label}:${nth}`, matrix: multiply(node.matrix, c.matrix), children: [] };
      if (/\.iam$/i.test(file)) {
        if (open.includes(file) || open.length >= MAX_DEPTH) continue; // an assembly inside itself
        if (!assemblies.has(file)) assemblies.set(file, await read(file).catch(() => null));
        const inner = assemblies.get(file);
        if (!inner) {
          missing.add(fileName(file));
          continue;
        }
        await expand(child, inner, file, [...open, file]);
        if (child.children.length === 0) continue;
      } else {
        child.part = file;
        parts.add(file);
      }
      node.children.push(child);
    }
  };
  await expand(plan.root, components, from, [from]);
  plan.parts = [...parts];
  plan.missing = [...missing].sort();
  return plan;
}

/** Which of several assemblies dropped together are the top ones: those no other one names. All of them if that leaves none. */
export function topAssemblies<T extends { name: string; bytes: Uint8Array }>(files: readonly T[]): T[] {
  const top = files.filter((f) => !files.some((other) => other !== f && mentions(other.bytes, fileName(f.name))));
  return top.length ? top : [...files];
}

/** Whether a file holds `name` after a folder separator, as UTF-16 text in any case, which is how Inventor saves paths. */
function mentions(bytes: Uint8Array, name: string): boolean {
  const low = [...`\\${name.toLowerCase()}`].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8]);
  const up = [...`\\${name.toUpperCase()}`].flatMap((ch) => [ch.charCodeAt(0) & 255, ch.charCodeAt(0) >> 8]);
  if (low.length !== up.length) return false;
  const last = bytes.length - low.length;
  for (let i = bytes.indexOf(0x5c); i >= 0 && i <= last; i = bytes.indexOf(0x5c, i + 1)) {
    let k = 1;
    while (k < low.length && (bytes[i + k] === low[k] || bytes[i + k] === up[k])) k++;
    if (k === low.length) return true;
  }
  return false;
}
