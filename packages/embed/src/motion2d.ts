/**
 * E-05, 2D: the motion a drawing makes once play is pressed. Pure, so the
 * numbers are tested without a canvas.
 *
 *  - "float": a gentle Lissajous drift of the view — at full intensity
 *    ±1.5 % translation, ±0.8° rotation and ±1 % zoom, at 0.047–0.071 Hz.
 *    The frequencies have no common period short enough to notice, so the
 *    drift never visibly loops.
 *  - pointer tilt: the canvas leans toward the cursor by up to ±6° (CSS
 *    perspective rotate), through the same springs as the 3D bias.
 *  - parallax: while it floats, the drawing's layers sit at slightly different
 *    depths and slide over each other by up to 0.6 % toward the pointer.
 *  - "draw": every line runs along its own length, one starting after another
 *    in draw order, ~2.5 s in all, before handing over to the float.
 */

export interface FloatPose {
  /** Translation as a fraction of the canvas width / height. */
  dx: number;
  dy: number;
  /** Rotation in radians (screen, clockwise positive). */
  rot: number;
  /** Zoom factor (1 = the fitted view). */
  zoom: number;
}

export const FLOAT_TRANSLATE = 0.015;
export const FLOAT_ROTATE = (0.8 * Math.PI) / 180;
export const FLOAT_ZOOM = 0.01;
/** Largest lean toward the pointer, in degrees. */
export const TILT_DEG = 6;
/** How long "draw" takes to put the whole drawing on screen. */
export const DRAW_SECONDS = 2.5;

const TAU = Math.PI * 2;

/** The drift at time `t` (seconds), scaled by `intensity` (0 = the fitted view exactly). */
export function floatPose(t: number, intensity: number): FloatPose {
  const k = Math.max(0, Math.min(1, intensity));
  if (k === 0) return { dx: 0, dy: 0, rot: 0, zoom: 1 };
  return {
    dx: FLOAT_TRANSLATE * k * Math.sin(TAU * 0.061 * t),
    dy: FLOAT_TRANSLATE * k * Math.sin(TAU * 0.047 * t + 1.3),
    rot: FLOAT_ROTATE * k * Math.sin(TAU * 0.053 * t + 2.1),
    zoom: 1 + FLOAT_ZOOM * k * Math.sin(TAU * 0.071 * t + 0.4),
  };
}

/** Smoothstep-style ease in and out (0 → 1, flat at both ends). */
export function easeInOut(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c * c * (3 - 2 * c);
}

/** The share of "draw" one stroke takes: long enough to see the line run, with the others overlapping it. */
const TRACE_SHARE = 0.4;

/**
 * "draw" after `elapsed` seconds: how far along its length item `index` of
 * `count` has been drawn (0 = not started, 1 = finished). Items start one
 * after another in draw order and overlap, so a drawing of thousands of
 * short lines still shows them running rather than popping in. A later item
 * is never further along than an earlier one.
 */
export function traceProgress(elapsed: number, index: number, count: number, seconds = DRAW_SECONDS): number {
  if (count <= 0) return 1;
  const share = Math.max(TRACE_SHARE, 1 / count);
  const start = count > 1 ? (1 - share) * (index / (count - 1)) : 0;
  return easeInOut((elapsed / seconds - start) / share + 1e-12);
}

/** Which items are finished (`< done`) and which the pen has reached (`< started`) after `elapsed` seconds. */
export function traceWindow(elapsed: number, count: number, seconds = DRAW_SECONDS): { done: number; started: number } {
  // Progress falls with the index, so both are the end of a prefix.
  const prefix = (ok: (f: number) => boolean): number => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ok(traceProgress(elapsed, mid, count, seconds))) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return { done: prefix((f) => f >= 1), started: prefix((f) => f > 1e-9) };
}

/** Most depths a drawing is split into: each one is a bitmap the size of the canvas. */
export const PARALLAX_PLANES = 4;
/** How far the front plane slides at most, as a fraction of the canvas' smaller side: enough to read as depth, too little to pull a dimension off its part. */
export const PARALLAX_SHIFT = 0.006;

/**
 * Sorts layers into depths, back to front: the plane of each layer, 0 being the back. `items` are the drawing's
 * entities in draw order. Planes are painted one after another, so layers whose entities take turns in that order
 * share a plane when one of them covers what is under it (`opaque`: a fill, a hatch, a picture); splitting them would
 * change what hides what. Plain lines may part.
 */
export function parallaxPlanes(items: readonly { layer: string; opaque: boolean }[], max = PARALLAX_PLANES): Map<string, number> {
  const spans = new Map<string, { layers: string[]; first: number; last: number; opaque: boolean; count: number }>();
  items.forEach(({ layer, opaque }, i) => {
    const s = spans.get(layer);
    if (!s) spans.set(layer, { layers: [layer], first: i, last: i, opaque, count: 1 });
    else {
      s.last = i;
      s.opaque ||= opaque;
      s.count++;
    }
  });
  // Already in the order of their first entity. Merging can stretch a span over one that was clear of it, hence the loop.
  let groups = [...spans.values()];
  for (let again = true; again; ) {
    again = false;
    const out: typeof groups = [];
    for (const g of groups) {
      const hit = out.find((o) => o.last > g.first && (o.opaque || g.opaque));
      if (!hit) {
        out.push(g);
        continue;
      }
      hit.layers.push(...g.layers);
      hit.last = Math.max(hit.last, g.last);
      hit.opaque ||= g.opaque;
      hit.count += g.count;
      again = true;
    }
    groups = out;
  }
  // Too many: neighbours share a plane, the lightest pair first.
  while (groups.length > Math.max(1, max)) {
    let at = 0;
    for (let i = 1; i + 1 < groups.length; i++) if (groups[i].count + groups[i + 1].count < groups[at].count + groups[at + 1].count) at = i;
    const [a, b] = groups.splice(at, 2);
    groups.splice(at, 0, { layers: [...a.layers, ...b.layers], first: a.first, last: Math.max(a.last, b.last), opaque: a.opaque || b.opaque, count: a.count + b.count });
  }
  return new Map(groups.flatMap((g, i) => g.layers.map((l) => [l, i] as const)));
}

/** Where plane `index` of `count` has slid to, as a fraction of the canvas' smaller side: with the drift a little, with the pointer (-1…1) more. The back plane stays. */
export function planeShift(index: number, count: number, pose: FloatPose, pointer: { x: number; y: number }, amount: number): { x: number; y: number } {
  if (count < 2 || amount <= 0) return { x: 0, y: 0 };
  const depth = PARALLAX_SHIFT * Math.min(1, amount) * (index / (count - 1));
  return { x: depth * (0.7 * pointer.x + (0.3 * pose.dx) / FLOAT_TRANSLATE), y: depth * (0.7 * pointer.y + (0.3 * pose.dy) / FLOAT_TRANSLATE) };
}

/** The CSS transform that leans the canvas toward a pointer bias (-1…1 each way). */
export function tiltTransform(x: number, y: number): string {
  const rx = (-y * TILT_DEG).toFixed(3);
  const ry = (x * TILT_DEG).toFixed(3);
  return `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg)`;
}
