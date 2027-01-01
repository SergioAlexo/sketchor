import { nameStepParts, type ExtrudeSpec } from "@sketchor/core";
import type { Model3D } from "../model3d/types";
import type { BuildRequest, BuildResponse } from "./modelling.worker";

/** Main-thread side of the modelling worker: one worker, started at the first part and again after a crash. */

type Unnumbered<T> = T extends unknown ? Omit<T, "id"> : never;

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: BuildResponse) => void; reject: (e: Error) => void }>();

function start(): Worker {
  const w = new Worker(new URL("./modelling.worker.ts", import.meta.url), { type: "module" });
  w.onmessage = (ev: MessageEvent<BuildResponse>) => {
    waiting.get(ev.data.id)?.resolve(ev.data);
    waiting.delete(ev.data.id);
  };
  w.onerror = (ev) => {
    // The module's memory is not to be trusted after this, so the next request gets a new worker.
    w.terminate();
    if (worker === w) worker = null;
    for (const job of waiting.values()) job.reject(new Error(ev.message || "the modelling engine stopped"));
    waiting.clear();
  };
  return w;
}

async function ask(req: Unnumbered<BuildRequest>): Promise<Extract<BuildResponse, { ok: true }>> {
  const id = nextId++;
  worker ??= start();
  const to = worker;
  const answer = await new Promise<BuildResponse>((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    to.postMessage({ ...req, id });
  });
  if (!answer.ok) throw new Error(answer.error);
  return answer;
}

export async function buildPart(specs: ExtrudeSpec[], name: string): Promise<Model3D> {
  const answer = await ask({ want: "model", specs, name, key: `part:${crypto.randomUUID()}` });
  if (!("model" in answer)) throw new Error("the modelling engine gave no model");
  return answer.model;
}

export async function partAsStep(specs: ExtrudeSpec[], name: string): Promise<Uint8Array> {
  const answer = await ask({ want: "step", specs });
  if (!("step" in answer)) throw new Error("the modelling engine gave no STEP file");
  return new TextEncoder().encode(nameStepParts(answer.step, name));
}
