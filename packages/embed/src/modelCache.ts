/**
 * E-03: parsed models and drawings cached in IndexedDB, so a visitor who comes
 * back (or a page with the same part twice) skips the parse — segmenting and
 * recovering the B-rep, or reading a large DXF, is most of the wait after the
 * download, which the browser's HTTP cache already handles.
 *
 * Keyed by the SHA-256 of the file bytes plus everything else that changes
 * the result (format, up axis, cache layout, the build), not by URL: a
 * re-uploaded file at the same URL gets a fresh parse, and the same file at
 * two URLs is parsed once. The build part is a hash of the sources
 * (vite.config.ts), so an importer fix is never hidden behind an old parse and
 * nobody has to remember a version bump; `CACHE_VERSION` is for a change of
 * what an entry looks like. Stale entries stop matching and age out.
 *
 * Every call fails soft (private mode, blocked storage, quota, a database that
 * never answers): the preview then just parses, as it would without a cache.
 * This module is a lazy chunk; the entry only loads it with the first file.
 */
import type { Drawing2D } from "./parse2d";
import type { Model3D } from "./three/types";

declare const __EMBED_BUILD__: unknown;
const BUILD = typeof __EMBED_BUILD__ === "undefined" ? "dev" : String(__EMBED_BUILD__);

export const CACHE_VERSION = 4;
/** A drawing file under this parses faster than it is hashed, looked up and copied back out. */
export const MIN_DRAWING_BYTES = 64 * 1024;
/** How long a lookup may hold up the preview. */
const LOOKUP_MS = 1500;
const TOUCH_MS = 24 * 3600 * 1000;
const DB = "sketchor-embed";
const STORE = "models";
const AGE = "age";
/** Oldest entries go first past either limit. */
export const MAX_ENTRIES = 40;
export const MAX_BYTES = 200 * 1048576;

export interface CacheEntry {
  key: string;
  /** A model or a drawing; the format in the key says which. */
  value: Model3D | Drawing2D;
  bytes: number;
  at: number;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const cacheKey = (hash: string, format: string, up: string): string => `${CACHE_VERSION}.${BUILD}:${format}:${up}:${hash}`;

/** The key for these bytes, or null when they cannot be hashed (`crypto.subtle` only exists on secure pages). */
export async function keyFor(bytes: Uint8Array, format: string, up = ""): Promise<string | null> {
  try {
    return cacheKey(await sha256Hex(bytes), format, up);
  } catch {
    return null;
  }
}

/** Roughly what `v` takes in storage: typed arrays by size (a model is nearly all of those), the rest as names + values (a drawing is all of that). */
export function storedBytes(v: unknown, seen = new Set<object>()): number {
  if (typeof v === "string") return v.length + 2;
  if (v === null || typeof v !== "object") return 9;
  if (seen.has(v)) return 0;
  seen.add(v);
  if (ArrayBuffer.isView(v)) return v.byteLength;
  let n = 0;
  if (Array.isArray(v)) for (const x of v) n += storedBytes(x, seen);
  else for (const [k, x] of Object.entries(v)) n += k.length + 2 + storedBytes(x, seen);
  return n;
}

/** Keys to delete so what's left fits both limits, oldest first. Pure. */
export function pickEvictions(entries: { key: string; bytes: number; at: number }[], maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES): string[] {
  const byAge = [...entries].sort((a, b) => a.at - b.at);
  let count = byAge.length;
  let total = byAge.reduce((s, e) => s + e.bytes, 0);
  const out: string[] = [];
  for (const e of byAge) {
    if (count <= maxEntries && total <= maxBytes) break;
    out.push(e.key);
    count--;
    total -= e.bytes;
  }
  return out;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE); // version 1: every key in it is stale
        // The index carries what eviction needs, so pruning never reads the entries themselves.
        db.createObjectStore(STORE, { keyPath: "key" }).createIndex(AGE, ["at", "bytes"]);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = Promise.resolve(null);
        };
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function lookup(key: string): Promise<CacheEntry | null> {
  const db = await openDb();
  if (!db) return null;
  const store = db.transaction(STORE, "readonly").objectStore(STORE);
  const hit = (await request(store.get(key))) as CacheEntry | undefined;
  // Mark it as seen, so pruning drops what nobody has looked at for longest - once a day, as it rewrites the whole entry.
  if (hit && Date.now() - hit.at > TOUCH_MS) void putCached(key, hit.value);
  return hit ?? null;
}

/** The parsed file under `key`, or null: not there, no storage, or no answer in time. */
export async function getCached<T extends Model3D | Drawing2D>(key: string): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), LOOKUP_MS)));
    return ((await Promise.race([lookup(key), late]))?.value ?? null) as T | null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Everything stored, without its contents. */
function listEntries(store: IDBObjectStore): Promise<{ key: string; bytes: number; at: number }[]> {
  return new Promise((resolve, reject) => {
    const out: { key: string; bytes: number; at: number }[] = [];
    const req = store.index(AGE).openKeyCursor();
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve(out);
      const [at, bytes] = c.key as [number, number];
      out.push({ key: String(c.primaryKey), bytes, at });
      c.continue();
    };
  });
}

/**
 * Stores a parsed file, then drops the oldest entries past the limits. Waits for an idle moment, because the copy into storage is made on
 * this thread.
 */
export async function putCached(key: string, value: Model3D | Drawing2D): Promise<void> {
  try {
    await new Promise<void>((r) => (typeof requestIdleCallback === "function" ? requestIdleCallback(() => r(), { timeout: 5000 }) : setTimeout(r, 200)));
    const db = await openDb();
    if (!db) return;
    const bytes = storedBytes(value);
    if (bytes > MAX_BYTES / 2) return; // one huge file shouldn't flush everything else
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    await request(store.put({ key, value, bytes, at: Date.now() } satisfies CacheEntry));
    const evict = pickEvictions(await listEntries(db.transaction(STORE, "readonly").objectStore(STORE)));
    if (evict.length) {
      const del = db.transaction(STORE, "readwrite").objectStore(STORE);
      for (const k of evict) del.delete(k);
    }
  } catch {
    // Quota or blocked storage: the preview simply re-parses next time.
  }
}
