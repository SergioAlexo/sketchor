import { create } from "zustand";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { describeImportError, formatBytes, isOomError } from "./importError";
import { COARSE_THRESHOLD_BYTES } from "./tessellation";
import type { PartFolder } from "../io/partFolder";
import type { FileReply, ParseRequest, ParseResponse } from "./occt.worker";
import type { Model3D, ModelFormat } from "./types";

/**
 * Main-thread side of 3D model import: a small pool of OpenCascade workers
 * (occt.worker.ts), request de-duplication, and a priority queue so that
 * opening a file always jumps ahead of the file browser's thumbnails.
 *
 * Why a pool rather than one worker: reading a STEP file is single-threaded
 * inside wasm and can take a long time, so a folder of previews would
 * otherwise serialise behind one slow assembly — and an *open* would queue
 * behind the previews. With a few workers the previews fill in in parallel
 * and an open gets a worker as soon as one frees up. Idle workers are
 * retired after a while because each one keeps a wasm heap alive.
 *
 * Results are cached persistently (modelCache.ts, inside the worker), so
 * only the first look at a given file ever pays for the parse.
 */

const MAX_WORKERS = Math.max(1, Math.min(3, (navigator.hardwareConcurrency ?? 2) - 1));
const IDLE_RETIRE_MS = 90_000;

export type LoadPriority = "open" | "thumbnail";

/** File kinds the 3D pipeline reads. */
export function modelFormatOf(name: string): ModelFormat | null {
  if (/\.(step|stp)$/i.test(name)) return "step";
  if (/\.(iges|igs)$/i.test(name)) return "iges";
  if (/\.(brep|brp)$/i.test(name)) return "brep";
  if (/\.3dm$/i.test(name)) return "3dm";
  if (/\.stl$/i.test(name)) return "stl";
  if (/\.obj$/i.test(name)) return "obj";
  if (/\.ply$/i.test(name)) return "ply";
  if (/\.3mf$/i.test(name)) return "3mf";
  if (/\.gltf$/i.test(name)) return "gltf";
  if (/\.glb$/i.test(name)) return "glb";
  if (/\.sldprt$/i.test(name)) return "sldprt";
  if (/\.sldasm$/i.test(name)) return "sldasm";
  if (/\.ipt$/i.test(name)) return "ipt";
  if (/\.iam$/i.test(name)) return "iam";
  if (/\.fcstd$/i.test(name)) return "fcstd";
  return null;
}

/** SolidWorks and Inventor drawings: only their saved preview picture can be shown. */
export function isPreviewOnlyFile(name: string): boolean {
  return /\.(slddrw|idw)$/i.test(name);
}

/** Files read as bytes and opened through `openModelBytes`. */
export function isModelFile(name: string): boolean {
  return modelFormatOf(name) !== null || isPreviewOnlyFile(name);
}

/** SHA-256 of the file bytes, hex — the cache key. ~30 ms for 10 MB. */
export async function hashBytes(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------------------------- progress state ---------------------------- */

export interface ModelLoad {
  id: number;
  name: string;
  priority: LoadPriority;
  phase: "queued" | "hashing" | "reading" | "cached";
  startedAt: number;
  bytes: number;
  /** Assemblies: parts read so far, and how many there are. */
  done?: number;
  total?: number;
}

interface LoadState {
  /** Loads in flight, for the progress UI. Only "open" loads are shown; thumbnails stay quiet. */
  loads: ModelLoad[];
  set: (id: number, patch: Partial<ModelLoad>) => void;
  add: (load: ModelLoad) => void;
  remove: (id: number) => void;
}

export const useModelLoads = create<LoadState>((set) => ({
  loads: [],
  set: (id, patch) => set((s) => ({ loads: s.loads.map((l) => (l.id === id ? { ...l, ...patch } : l)) })),
  add: (load) => set((s) => ({ loads: [...s.loads, load] })),
  remove: (id) => set((s) => ({ loads: s.loads.filter((l) => l.id !== id) })),
}));

/* -------------------------------- the pool ------------------------------ */

interface Job {
  id: number;
  name: string;
  hash: string;
  format: ModelFormat;
  buffer: ArrayBuffer;
  /** Captured before `buffer` is transferred to a worker and its byteLength goes to 0. */
  bytes: number;
  priority: LoadPriority;
  resolve: (m: Model3D) => void;
  reject: (e: Error) => void;
  cancelled: boolean;
  /** The key in `inflight`. */
  share: string;
  folder?: PartFolder;
}

interface Slot {
  worker: Worker;
  job: Job | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

const slots: Slot[] = [];
const queue: Job[] = [];
/** hash -> the promise every caller for that file shares. */
const inflight = new Map<string, Promise<Model3D>>();
let nextId = 1;

function spawn(): Slot {
  const worker = new Worker(new URL("./occt.worker.ts", import.meta.url), { type: "module" });
  const slot: Slot = { worker, job: null, idleTimer: null };
  worker.onmessage = (ev: MessageEvent<ParseResponse>) => onMessage(slot, ev.data);
  worker.onerror = (ev) => {
    const job = slot.job;
    slot.job = null;
    retire(slot);
    if (job) {
      settle(job);
      const raw = ev.message || "import worker crashed";
      job.reject(new Error(shownImportError(describeImportError(raw, job.name, job.bytes), job.name, job.bytes)));
    }
    pump();
  };
  slots.push(slot);
  return slot;
}

function retire(slot: Slot): void {
  const i = slots.indexOf(slot);
  if (i >= 0) slots.splice(i, 1);
  if (slot.idleTimer) clearTimeout(slot.idleTimer);
  slot.worker.terminate();
}

/** The job is over, however it ended: its progress goes, and the same file can be tried again. */
function settle(job: Job): void {
  useModelLoads.getState().remove(job.id);
  inflight.delete(job.share);
}

function onMessage(slot: Slot, msg: ParseResponse): void {
  const job = slot.job;
  if (!job || job.id !== msg.id) return;
  if ("need" in msg) {
    const reply = (bytes: ArrayBuffer | null) => slot.worker.postMessage({ id: msg.id, file: msg.need, bytes } satisfies FileReply, bytes ? [bytes] : []);
    (job.folder ? job.folder.read(msg.need) : Promise.reject(new Error("no folder"))).then(reply, () => reply(null));
    return;
  }
  if ("phase" in msg) {
    useModelLoads.getState().set(job.id, { phase: msg.phase, done: msg.done, total: msg.total });
    return;
  }
  slot.job = null;
  settle(job);
  if (msg.ok) job.resolve(msg.model);
  else job.reject(new Error(shownImportError(msg.error, job.name, job.bytes)));
  // Keep the worker warm briefly — the next thumbnail in a folder is
  // seconds away — then let it go so its wasm heap is returned.
  slot.idleTimer = setTimeout(() => {
    if (!slot.job) retire(slot);
  }, IDLE_RETIRE_MS);
  pump();
}

/** Thumbnails of files this big aren't parsed at all: a wasm heap can reach 4 GB per file, and the card can live without a picture. */
export const THUMBNAIL_MAX_BYTES = COARSE_THRESHOLD_BYTES;

/** True while a big *open* is being read — the one job worth all the memory. */
function bigOpenRunning(): boolean {
  return slots.some((s) => s.job?.priority === "open" && s.job.bytes > THUMBNAIL_MAX_BYTES);
}

/** Opens go to the front of the line, behind any other open already waiting. */
function enqueue(job: Job): void {
  const idx = job.priority === "open" ? queue.findIndex((j) => j.priority !== "open") : -1;
  queue.splice(idx === -1 ? queue.length : idx, 0, job);
}

/** An open that shares a thumbnail's parse must not wait like one. */
function promote(hash: string): void {
  const running = slots.find((s) => s.job?.hash === hash)?.job;
  if (running) running.priority = "open";
  const i = queue.findIndex((j) => j.hash === hash && j.priority !== "open");
  if (i < 0) return;
  const [job] = queue.splice(i, 1);
  job.priority = "open";
  enqueue(job);
  pump();
}

function pump(): void {
  while (queue.length > 0) {
    // While a huge file is opening, other workers' wasm heaps would compete
    // with it for memory: let only further opens through, thumbnails wait.
    if (bigOpenRunning() && queue[0].priority !== "open") return;
    const free = slots.find((s) => !s.job) ?? (slots.length < MAX_WORKERS ? spawn() : null);
    if (!free) return;
    const job = queue.shift()!;
    if (job.cancelled) {
      settle(job);
      job.reject(new Error("cancelled"));
      continue;
    }
    if (free.idleTimer) {
      clearTimeout(free.idleTimer);
      free.idleTimer = null;
    }
    free.job = job;
    const req: ParseRequest = { id: job.id, name: job.name, hash: job.hash, format: job.format, buffer: job.buffer, files: job.folder?.files };
    free.worker.postMessage(req, [job.buffer]);
  }
}

/** The worker reports in English (it has no locale); this is the same message in the interface's language. */
export function shownImportError(message: string, name: string, bytes: number): string {
  const size = formatBytes(bytes);
  const tail = ` (reading ${name}, ${size})`;
  if (message.endsWith(tail)) return t("model.importReading", { message: coreText(message.slice(0, -tail.length)), name, size });
  if (message === describeImportError("out of memory", name, bytes)) return t("model.importOom", { name, size });
  return coreText(message);
}

/**
 * Loads a model from raw file bytes, from the cache when it has been seen
 * before and by parsing otherwise. Concurrent requests for the same content
 * share one parse. `buffer` is transferred to the worker and must not be
 * reused by the caller. Pass `knownHash` when the caller already hashed the
 * bytes (the thumbnail path does, for its own cache lookup). `folder` holds an Inventor assembly's parts.
 */
export function loadModel(
  name: string,
  buffer: ArrayBuffer,
  priority: LoadPriority = "open",
  knownHash?: string,
  folder?: PartFolder,
): Promise<Model3D> {
  const format = modelFormatOf(name);
  if (!format) return Promise.reject(new Error(t("model.notSupported", { name })));
  const id = nextId++;
  const bytes = buffer.byteLength;
  const loads = useModelLoads.getState();
  loads.add({ id, name, priority, phase: "hashing", startedAt: Date.now(), bytes });

  return (knownHash ? Promise.resolve(knownHash) : hashBytes(buffer)).then((hash) => {
    // The same assembly with another folder is another model.
    const share = folder ? `${hash}:${id}` : hash;
    const existing = inflight.get(share);
    if (existing) {
      // Same file already being parsed (typically its thumbnail): ride along,
      // but keep this load visible so an open still shows progress.
      loads.set(id, { phase: "reading" });
      const clear = () => loads.remove(id);
      existing.then(clear, clear);
      if (priority === "open") promote(hash);
      return existing;
    }
    const promise = new Promise<Model3D>((resolve, reject) => {
      const job: Job = { id, name, hash, format, buffer, bytes, priority, resolve, reject, cancelled: false, folder, share };
      loads.set(id, { phase: "queued" });
      enqueue(job);
      pump();
    });
    inflight.set(share, promise);
    return promise;
  });
}

/** True while any "open" load is in progress (drives the stage overlay). */
export function useOpenLoads(): ModelLoad[] {
  return useModelLoads((s) => s.loads).filter((l) => l.priority === "open");
}
