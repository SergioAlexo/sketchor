/// <reference lib="webworker" />
/** DR-04: projects a model to 2D off the main thread; an assembly of thousands of parts takes seconds. */
import { drawModel, type ViewRequest } from "./faceTo2d";
import type { Model3D } from "./types";

self.onmessage = (ev: MessageEvent<{ model: Model3D; hidden: number[]; req: ViewRequest }>) => {
  const { model, hidden, req } = ev.data;
  let result: ReturnType<typeof drawModel>;
  try {
    result = drawModel(model, new Set(hidden), req);
  } catch (err) {
    result = { error: `The projection failed: ${(err as Error).message}` };
  }
  (self as DedicatedWorkerGlobalScope).postMessage(result);
};
