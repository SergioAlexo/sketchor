import { setHatchFillOffload, type HatchEntity, type HatchFill } from "@sketchor/core";

/**
 * H-02: installs the Web Worker that generates very large hatch fills (core `hatchFillForDisplay` decides which),
 * so a dense pattern over a big area no longer freezes a frame. One worker, jobs answered in order of arrival;
 * a worker that cannot start or dies makes every job reject, and core then generates on the main thread as before.
 */
let installed = false;

export function installHatchOffload(): void {
  if (installed || typeof Worker === "undefined") return;
  installed = true;
  let worker: Worker | null = null;
  let next = 1;
  const waiting = new Map<number, { resolve: (f: HatchFill) => void; reject: (e: unknown) => void }>();
  const failAll = (why: unknown) => {
    for (const w of waiting.values()) w.reject(why);
    waiting.clear();
    worker = null;
  };
  const start = (): Worker => {
    const w = new Worker(new URL("./hatchFill.worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (ev: MessageEvent<{ id: number; fill: HatchFill | null }>) => {
      const job = waiting.get(ev.data.id);
      if (!job) return;
      waiting.delete(ev.data.id);
      if (ev.data.fill) job.resolve(ev.data.fill);
      else job.reject(new Error("hatch fill failed in the worker"));
    };
    w.onerror = (e) => {
      failAll(e);
      w.terminate();
    };
    return w;
  };
  setHatchFillOffload(
    (hatch: HatchEntity) =>
      new Promise<HatchFill>((resolve, reject) => {
        try {
          worker ??= start();
          const id = next++;
          waiting.set(id, { resolve, reject });
          worker.postMessage({ id, hatch });
        } catch (e) {
          reject(e);
        }
      }),
  );
}
