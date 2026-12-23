/**
 * QA-04: opt-in timing spans, exported as a Chrome trace (chrome://tracing,
 * Perfetto). Off by default, when a span costs one flag test. Kept in memory
 * and never sent anywhere; usage statistics are a separate thing.
 */

export interface TraceEvent {
  name: string;
  ph: "X";
  /** Microseconds since profiling started. */
  ts: number;
  dur: number;
  pid: 1;
  tid: 1;
}

const MAX_EVENTS = 200_000;

let events: TraceEvent[] | null = null;
let origin = 0;

export function startProfiling(): void {
  events = [];
  origin = performance.now();
}

/** Stops and returns what was recorded, as a Chrome trace; null when profiling was not on. */
export function stopProfiling(): { traceEvents: TraceEvent[] } | null {
  const done = events;
  events = null;
  return done && { traceEvents: done };
}

export function span<T>(name: string, fn: () => T): T {
  if (!events) return fn();
  const start = performance.now();
  try {
    return fn();
  } finally {
    if (events && events.length < MAX_EVENTS) events.push({ name, ph: "X", ts: Math.round((start - origin) * 1000), dur: Math.round((performance.now() - start) * 1000), pid: 1, tid: 1 });
  }
}
