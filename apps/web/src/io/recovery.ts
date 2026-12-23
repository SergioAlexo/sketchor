/**
 * QA-01: crash recovery. While a tab has unsaved changes its document is written to IndexedDB every few seconds
 * (format v3 JSON), and removed again on save or close. After a crash, a killed process or a power cut the next
 * launch offers the tabs back, opened as unsaved copies - never over the original file.
 *
 * The logic here is storage-agnostic (`RecoveryStore`), so it is tested without a browser. Two things keep it from
 * misleading the user: a snapshot belongs to the page instance that wrote it and counts as orphaned only when that
 * instance's heartbeat has stopped (a second window must not "recover" the first one's live tabs), and a tick only
 * ever deletes snapshots it wrote itself (a fresh launch must not erase the ones it is about to offer).
 */

export interface RecoverySnapshot {
  /** The tab's session id; unique per page instance. */
  id: string;
  /** Page instance that wrote it. */
  owner: string;
  name: string;
  savedAt: number;
  /** `SketchDocument.toJSON()` as text. */
  json: string;
  /** Revision at the time, so an unchanged tab is not written again. */
  revision: number;
}

export interface RecoveryStore {
  put(snapshot: RecoverySnapshot): Promise<void>;
  delete(id: string): Promise<void>;
  all(): Promise<RecoverySnapshot[]>;
  /** Heartbeats by page instance (ms since epoch). */
  beat(owner: string, at: number): Promise<void>;
  beats(): Promise<Record<string, number>>;
}

/** What the autosaver reads from a tab; `SketchDocument` and `DocSession` satisfy it structurally. */
export interface RecoverableTab {
  id: string;
  name: string;
  dirty: boolean;
  /** A 3D model tab or a tab still loading: nothing to save. */
  skip?: boolean;
  revision: number;
  entityCount: number;
  toJSON: () => unknown;
}

export interface RecoveryOptions {
  store: RecoveryStore;
  owner: string;
  now?: () => number;
  /** Snapshots larger than this many characters are not kept (the tab is reported in `skipped`). */
  maxChars?: number;
  /** Drawings with more entities than this are not serialised on the main thread. */
  maxEntities?: number;
}

export const DEFAULT_MAX_CHARS = 64_000_000;
export const DEFAULT_MAX_ENTITIES = 250_000;
/** A page instance whose heartbeat is older than this has stopped (several ticks missed). */
export const ORPHAN_AFTER_MS = 60_000;

export interface TickReport {
  written: string[];
  removed: string[];
  skipped: string[];
}

export function createAutosaver(opts: RecoveryOptions) {
  const now = opts.now ?? Date.now;
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const maxEntities = opts.maxEntities ?? DEFAULT_MAX_ENTITIES;
  const mine = new Map<string, number>(); // id -> revision last written

  return {
    /** One pass over the open tabs. Never throws: a failing store only means nothing was kept this time. */
    async tick(tabs: readonly RecoverableTab[]): Promise<TickReport> {
      const report: TickReport = { written: [], removed: [], skipped: [] };
      try {
        await opts.store.beat(opts.owner, now());
        const live = new Set<string>();
        for (const tab of tabs) {
          if (tab.skip || !tab.dirty) continue;
          live.add(tab.id);
          if (mine.get(tab.id) === tab.revision) continue;
          if (tab.entityCount > maxEntities) {
            report.skipped.push(tab.id);
            continue;
          }
          const json = JSON.stringify(tab.toJSON());
          if (json.length > maxChars) {
            report.skipped.push(tab.id);
            continue;
          }
          await opts.store.put({ id: tab.id, owner: opts.owner, name: tab.name, savedAt: now(), json, revision: tab.revision });
          mine.set(tab.id, tab.revision);
          report.written.push(tab.id);
        }
        for (const id of [...mine.keys()]) {
          if (live.has(id)) continue;
          await opts.store.delete(id);
          mine.delete(id);
          report.removed.push(id);
        }
      } catch {
        /* storage unavailable or full: recovery is best effort */
      }
      return report;
    },
  };
}

/** Snapshots whose writer has stopped, oldest first: what a launch offers back. `self` is never orphaned. */
export function orphaned(snapshots: readonly RecoverySnapshot[], beats: Readonly<Record<string, number>>, self: string, now: number, graceMs = ORPHAN_AFTER_MS): RecoverySnapshot[] {
  return snapshots
    .filter((s) => s.owner !== self && now - (beats[s.owner] ?? 0) > graceMs)
    .sort((a, b) => a.savedAt - b.savedAt);
}

/* --------------------------------- IndexedDB --------------------------------- */

const DB_NAME = "sketchor-recovery";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("snapshots", { keyPath: "id" });
      req.result.createObjectStore("beats");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run<T>(store: "snapshots" | "beats", mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onerror = tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      }),
  );
}

export const indexedDbRecoveryStore: RecoveryStore = {
  put: (snapshot) => run("snapshots", "readwrite", (s) => s.put(snapshot)).then(() => undefined),
  delete: (id) => run("snapshots", "readwrite", (s) => s.delete(id)).then(() => undefined),
  all: () => run("snapshots", "readonly", (s) => s.getAll() as IDBRequest<RecoverySnapshot[]>),
  beat: (owner, at) => run("beats", "readwrite", (s) => s.put(at, owner)).then(() => undefined),
  beats: async () => {
    const db = await open();
    return new Promise<Record<string, number>>((resolve, reject) => {
      const tx = db.transaction("beats", "readonly");
      const out: Record<string, number> = {};
      const cursor = tx.objectStore("beats").openCursor();
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (c) {
          out[String(c.key)] = Number(c.value);
          c.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(out);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  },
};

/** An in-memory store, for tests. */
export function memoryRecoveryStore(): RecoveryStore & { snapshots: Map<string, RecoverySnapshot>; heartbeats: Record<string, number> } {
  const snapshots = new Map<string, RecoverySnapshot>();
  const heartbeats: Record<string, number> = {};
  return {
    snapshots,
    heartbeats,
    put: async (s) => void snapshots.set(s.id, s),
    delete: async (id) => void snapshots.delete(id),
    all: async () => [...snapshots.values()],
    beat: async (owner, at) => void (heartbeats[owner] = at),
    beats: async () => ({ ...heartbeats }),
  };
}
