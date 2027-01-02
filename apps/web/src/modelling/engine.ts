import { nameStepParts, type PartInput, type PlaneFrame } from "@sketchor/core";
import type { Model3D } from "../model3d/types";
import type { PartNames, PartRequest, PartResponse } from "./modelling.worker";
import type { FeatureState } from "./solids";

/**
 * Main-thread side of the modelling worker: one worker, started at the first part and again after a crash. A feature that stops
 * the engine twice is not tried a third time; the rest of the list is built without it.
 */

type Answer = Extract<PartResponse, { states: FeatureState[] }> | { id: number; overtaken: true };
interface Job {
  starting: string | null;
  resolve: (r: Answer) => void;
  reject: (e: Error) => void;
}

let worker: Worker | null = null;
let nextId = 1;
const jobs = new Map<number, Job>();
/** How often building each feature (by key) stopped the engine. */
const crashes = new Map<string, number>();
const MAX_CRASHES = 2;

class EngineStopped extends Error {
  constructor(
    message: string,
    readonly at: string | null,
  ) {
    super(message);
  }
}

function stop(w: Worker, message: string): void {
  w.terminate();
  if (worker !== w) return;
  worker = null;
  const lost = [...jobs.values()];
  jobs.clear();
  for (const job of lost) job.reject(new EngineStopped(message, job.starting));
}

function start(): Worker {
  const w = new Worker(new URL("./modelling.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<PartResponse>) => {
    const r = ev.data;
    const job = jobs.get(r.id);
    if (!job) return;
    if ("starting" in r) job.starting = r.starting;
    else if ("crashed" in r) stop(w, r.crashed);
    else {
      jobs.delete(r.id);
      job.resolve(r);
    }
  };
  w.onerror = (ev) => stop(w, ev.message || "the modelling engine stopped");
  return w;
}

async function ask(req: Omit<PartRequest, "id" | "broken">): Promise<Answer> {
  for (let attempt = 1; ; attempt++) {
    const id = nextId++;
    worker ??= start();
    const to = worker;
    const broken = [...crashes].filter(([, n]) => n >= MAX_CRASHES).map(([key]) => key);
    try {
      return await new Promise<Answer>((resolve, reject) => {
        jobs.set(id, { starting: null, resolve, reject });
        to.postMessage({ ...req, id, broken } satisfies PartRequest);
      });
    } catch (err) {
      if (!(err instanceof EngineStopped)) throw err;
      // Waiting behind the request that stopped it, or stopped by a feature: try again. Each feature gets two tries.
      if (err.at !== null) crashes.set(err.at, (crashes.get(err.at) ?? 0) + 1);
      if (attempt >= (err.at === null ? MAX_CRASHES : 12)) throw err;
    }
  }
}

export interface Rebuilt {
  states: FeatureState[];
  frames: Record<string, PlaneFrame>;
  key: string | null;
  /** Absent when the part is still the one that was there. */
  model?: Model3D;
  names?: PartNames;
}

/** Null when a newer call took over. */
export async function rebuildPart(input: PartInput, rollback: string | null, name: string, have: string | null): Promise<Rebuilt | null> {
  const r = await ask({ input, rollback, name, want: { what: "model", have } });
  return "overtaken" in r ? null : r;
}

export async function partAsStep(input: PartInput, rollback: string | null, name: string): Promise<Uint8Array> {
  const r = await ask({ input, rollback, name, want: { what: "step" } });
  if ("overtaken" in r || !r.step) throw new Error("there is no part");
  return new TextEncoder().encode(nameStepParts(r.step, name));
}
