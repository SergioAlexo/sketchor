/// <reference lib="webworker" />
/**
 * H-02: generates one pattern hatch's strokes off the main thread. The hatch arrives with its pattern definition
 * inline (`paint.def`, resolved by `hatchFillForDisplay`), so no pattern registry is needed here; the stroke
 * buffers go back as transferables.
 */
import { hatchFill, type HatchEntity, type HatchFill } from "@sketchor/core";

interface Job {
  id: number;
  hatch: HatchEntity;
}

self.onmessage = (ev: MessageEvent<Job>) => {
  const { id, hatch } = ev.data;
  let fill: HatchFill | null = null;
  try {
    fill = hatchFill(hatch);
  } catch {
    fill = null;
  }
  if (!fill) {
    (self as DedicatedWorkerGlobalScope).postMessage({ id, fill: null });
    return;
  }
  // Copies when the buffer is the shared empty one, so transferring never detaches a module constant.
  const segments = fill.segments.length ? fill.segments : new Float32Array(0);
  const dots = fill.dots.length ? fill.dots : new Float32Array(0);
  (self as DedicatedWorkerGlobalScope).postMessage({ id, fill: { ...fill, segments, dots } }, [segments.buffer, dots.buffer]);
};
