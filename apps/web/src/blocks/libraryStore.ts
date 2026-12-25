import type { LibraryEntry } from "@sketchor/core";

/** The user's block library (favourites): kept in local storage, shared by every drawing. Every access is guarded — storage may be absent or full. */
const KEY = "sketchor.blockLibrary.v1";

export function loadLibrary(): LibraryEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is LibraryEntry => !!e && typeof e === "object" && typeof (e as LibraryEntry).def?.name === "string" && Array.isArray((e as LibraryEntry).def.entities));
  } catch {
    return [];
  }
}

/** Returns false when the browser refused the write (quota). */
export function saveLibrary(entries: LibraryEntry[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

/** Adds (or replaces, by block name) one entry. */
export function addToLibrary(entry: LibraryEntry): boolean {
  const all = loadLibrary();
  const old = all.find((e) => e.def.name === entry.def.name);
  const rest = all.filter((e) => e.def.name !== entry.def.name);
  // Starring a block again refreshes its geometry but keeps the user's tags.
  return saveLibrary([...rest, old?.tags && !entry.tags ? { ...entry, tags: old.tags } : entry]);
}

export function removeFromLibrary(name: string): void {
  saveLibrary(loadLibrary().filter((e) => e.def.name !== name));
}

/** B-06: replaces one entry's tags (an empty list removes them). */
export function setLibraryTags(name: string, tags: string[]): boolean {
  return saveLibrary(loadLibrary().map((e) => (e.def.name !== name ? e : tags.length > 0 ? { ...e, tags } : { def: e.def, deps: e.deps })));
}
