import { decodeDxfBytes, isBlockFile } from "@sketchor/core";

/**
 * B-06: the block library's folder of drawings and its favourite files. A file or folder is remembered by path in
 * the desktop app and by File System Access handle in the browser; handles only survive in IndexedDB, so both lists
 * live there. Everything here fails soft: a folder can be renamed, unplugged or have its permission withdrawn, and
 * the panel must say so rather than break.
 */

type Permitted = { queryPermission?: (d: { mode: "read" }) => Promise<PermissionState>; requestPermission?: (d: { mode: "read" }) => Promise<PermissionState> };
export type DirHandle = Pick<FileSystemDirectoryHandle, "name"> & Permitted & { values: () => AsyncIterable<{ kind: string; name: string }> };
export type FileHandle = Pick<FileSystemFileHandle, "name" | "getFile"> & Permitted & { isSameEntry?: (other: never) => Promise<boolean> };

/** Where a remembered folder or file is: exactly one of the two. */
export interface BlockFolder {
  name: string;
  path?: string;
  handle?: DirHandle;
}
export interface BlockFileRef {
  name: string;
  path?: string;
  handle?: FileHandle;
  mtime?: number;
  size?: number;
}

export type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
/** The desktop shell's command bridge; undefined in a browser. */
export function desktopInvoke(): Invoke | undefined {
  return (globalThis as { __TAURI__?: { core: { invoke: Invoke } } }).__TAURI__?.core.invoke;
}

/** `ask`: the browser wants a click before it lets the page read again. `gone`: missing, or not readable any more. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; reason: "ask" | "gone"; message: string };

const gone = (name: string): { ok: false; reason: "gone"; message: string } => ({ ok: false, reason: "gone", message: `${name} is not available (moved, renamed, unplugged, or access was withdrawn)` });

async function readable(h: Permitted, name: string, ask: boolean): Promise<Outcome<null>> {
  let state = (await h.queryPermission?.({ mode: "read" })) ?? "granted";
  if (state === "prompt" && ask) state = (await h.requestPermission?.({ mode: "read" })) ?? "granted";
  if (state === "granted") return { ok: true, value: null };
  return state === "prompt" ? { ok: false, reason: "ask", message: `Allow Sketchor to read ${name} again` } : gone(name);
}

/** The DXF and .sketchor files directly inside `folder`, by name. `ask` may prompt for permission, so pass it only from a click. */
export async function listBlockFolder(folder: BlockFolder, ask = false, invoke = desktopInvoke()): Promise<Outcome<BlockFileRef[]>> {
  try {
    let files: BlockFileRef[] = [];
    if (folder.path !== undefined) {
      if (!invoke) return gone(folder.name);
      const res = (await invoke("list_block_files_in_dir", { dir: folder.path })) as { name: string; path: string; mtime?: number | null; size?: number | null }[];
      files = res.map((f) => ({ name: f.name, path: f.path, ...(f.mtime != null ? { mtime: f.mtime } : {}), ...(f.size != null ? { size: f.size } : {}) }));
    } else if (folder.handle) {
      const allowed = await readable(folder.handle, folder.name, ask);
      if (!allowed.ok) return allowed;
      for await (const item of folder.handle.values()) if (item.kind === "file") files.push({ name: item.name, handle: item as unknown as FileHandle });
    } else return gone(folder.name);
    return { ok: true, value: files.filter((f) => isBlockFile(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) };
  } catch {
    return gone(folder.name);
  }
}

/** Files past this size are read only when the user asks for them. */
export const AUTO_READ_BYTES = 5_000_000;

/** A file's text. With `maxBytes` a bigger file is refused with `reason: "ask"` instead of being read. */
export async function readBlockFile(ref: BlockFileRef, opts: { ask?: boolean; maxBytes?: number } = {}, invoke = desktopInvoke()): Promise<Outcome<string>> {
  const tooBig = (size: number | undefined) => opts.maxBytes !== undefined && size !== undefined && size > opts.maxBytes;
  const big: Outcome<string> = { ok: false, reason: "ask", message: "Large file" };
  try {
    let bytes: ArrayBuffer;
    if (ref.path !== undefined) {
      if (!invoke) return gone(ref.name);
      if (tooBig(ref.size)) return big;
      bytes = (await invoke("read_file_bytes", { path: ref.path })) as ArrayBuffer;
    } else if (ref.handle) {
      const allowed = await readable(ref.handle, ref.name, opts.ask === true);
      if (!allowed.ok) return allowed;
      const file = await ref.handle.getFile();
      if (tooBig(file.size)) return big;
      bytes = await file.arrayBuffer();
    } else return gone(ref.name);
    const data = new Uint8Array(bytes);
    return { ok: true, value: /\.dxf$/i.test(ref.name) ? decodeDxfBytes(data) : new TextDecoder().decode(data) };
  } catch {
    return gone(ref.name);
  }
}

export async function sameFile(a: BlockFileRef, b: BlockFileRef): Promise<boolean> {
  if (a.path !== undefined || b.path !== undefined) return a.path === b.path;
  if (!a.handle || !b.handle || a.name !== b.name) return false;
  try {
    return a.handle.isSameEntry ? await a.handle.isSameEntry(b.handle as never) : a.handle === b.handle;
  } catch {
    return false;
  }
}

/** Adds the file to the favourites, or takes it out when it is one already. */
export async function toggleFavourite(list: readonly BlockFileRef[], file: BlockFileRef): Promise<BlockFileRef[]> {
  const kept: BlockFileRef[] = [];
  for (const f of list) if (!(await sameFile(f, file))) kept.push(f);
  // Size and date go stale; the file is read afresh whenever the list is shown.
  return kept.length < list.length ? kept : [...kept, { name: file.name, ...(file.path !== undefined ? { path: file.path } : { handle: file.handle }) }];
}

/** A typed or pasted folder path as a source; null when empty. Quotes come along with Explorer's "Copy as path". */
export function folderFromPath(raw: string): BlockFolder | null {
  const path = raw.trim().replace(/^"(.*)"$/, "$1").trim();
  if (!path) return null;
  return { name: path.split(/[/\\]/).filter(Boolean).pop() ?? path, path };
}

/** Opens the browser's folder picker; null when cancelled or not supported. */
export async function pickBlockFolder(): Promise<BlockFolder | null> {
  const pick = (globalThis as { showDirectoryPicker?: (o: { mode: "read" }) => Promise<DirHandle> }).showDirectoryPicker;
  if (!pick) return null;
  try {
    const handle = await pick.call(globalThis, { mode: "read" });
    return { name: handle.name, handle };
  } catch {
    return null;
  }
}

/* ---- remembered between sessions ---- */

export interface Remembered {
  folder: BlockFolder | null;
  favourites: BlockFileRef[];
}

const DB_NAME = "sketchor-block-folder";
const STORE = "kv";

function withStore<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

/** What was remembered, with anything malformed dropped; empty when storage is unavailable. */
export function readRemembered(folder: unknown, favourites: unknown): Remembered {
  const located = (v: unknown): v is BlockFolder & BlockFileRef => {
    const o = v as BlockFolder | null;
    return !!o && typeof o === "object" && typeof o.name === "string" && (typeof o.path === "string" || (!!o.handle && typeof o.handle === "object"));
  };
  return { folder: located(folder) ? folder : null, favourites: Array.isArray(favourites) ? favourites.filter(located) : [] };
}

export async function loadRemembered(): Promise<Remembered> {
  try {
    return readRemembered(await withStore("readonly", (s) => s.get("folder")), await withStore("readonly", (s) => s.get("favourites")));
  } catch {
    return { folder: null, favourites: [] };
  }
}

/** False when the browser would not store it: the choice then lasts for this session only. */
export async function remember<K extends keyof Remembered>(key: K, value: Remembered[K]): Promise<boolean> {
  try {
    await withStore("readwrite", (s) => s.put(value, key));
    return true;
  } catch {
    return false;
  }
}
