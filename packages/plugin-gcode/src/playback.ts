import { pointAt, type Curve, type Point } from "@sketchor/core";
import { machineTimeSec, type MachineMotion } from "./machineTime";
import type { CutFeature } from "./toolpath";

/**
 * N-43: a sheet's program as a timeline that can be played back. It is the
 * list of moves `machineTimeSec` adds its total up from, so the clock of the
 * playback ends exactly on the cutting time shown everywhere else.
 */
export interface PlaybackStep {
  /** `load` is the sheet being changed: the clock runs and the head stands at home. */
  kind: "load" | "rapid" | "pierce" | "cut";
  /** Which contour, in cut order. Load steps say 0, the way home the last one. */
  feature: number;
  sec: number;
  /** The head's path: one point where it stands still, else two or more, evenly spaced in time along their length. */
  points: Point[];
}

export interface Playback {
  steps: PlaybackStep[];
  totalSec: number;
  contours: number;
}

/** Points along a cut curve, no further than `tol` from it. */
function flatten(c: Curve, tol: number): Point[] {
  if (c.kind === "segment") return [c.a, c.b];
  const raw = c.ccw ? c.endAngle - c.startAngle : c.startAngle - c.endAngle;
  const turn = 2 * Math.PI;
  const sweep = c.full ? turn : ((raw % turn) + turn) % turn || turn;
  const step = 2 * Math.acos(Math.max(0, 1 - tol / Math.max(c.radius, tol)));
  const n = Math.min(180, Math.max(2, Math.ceil(sweep / step)));
  return Array.from({ length: n + 1 }, (_, i) => pointAt(c, i / n));
}

export function toolpathPlayback(features: CutFeature[], motion: MachineMotion, opts: { loadSec?: number; tolerance?: number } = {}): Playback {
  const home = motion.home ?? { x: 0, y: 0 };
  const load = Math.max(0, opts.loadSec ?? 0);
  const steps: PlaybackStep[] = load > 0 ? [{ kind: "load", feature: 0, sec: load, points: [home] }] : [];
  const time = machineTimeSec(features, motion, (m) => {
    steps.push({ kind: m.kind, feature: m.feature, sec: m.sec, points: m.kind === "rapid" ? [m.from, m.to] : m.kind === "pierce" ? [m.at] : flatten(m.curve, opts.tolerance ?? 0.1) });
  });
  return { steps, totalSec: time.totalSec + load, contours: features.length };
}
