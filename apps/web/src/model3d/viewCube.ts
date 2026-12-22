/**
 * The view cube's geometry: which direction each of its 26 hot spots looks
 * from, how the arrows step, and how the cube is turned to match the camera.
 * Z is up and a direction points from the model toward the camera.
 */

export type Vec = [number, number, number];

export interface CubeFace {
  id: "front" | "back" | "left" | "right" | "top" | "bottom";
  label: string;
  /** Outward normal, then the face's own right and up as you look straight at it. */
  n: Vec;
  r: Vec;
  t: Vec;
}

export const CUBE_FACES: readonly CubeFace[] = [
  { id: "front", label: "Front", n: [0, -1, 0], r: [1, 0, 0], t: [0, 0, 1] },
  { id: "back", label: "Back", n: [0, 1, 0], r: [-1, 0, 0], t: [0, 0, 1] },
  { id: "right", label: "Right", n: [1, 0, 0], r: [0, 1, 0], t: [0, 0, 1] },
  { id: "left", label: "Left", n: [-1, 0, 0], r: [0, -1, 0], t: [0, 0, 1] },
  { id: "top", label: "Top", n: [0, 0, 1], r: [1, 0, 0], t: [0, 1, 0] },
  { id: "bottom", label: "Bottom", n: [0, 0, -1], r: [1, 0, 0], t: [0, -1, 0] },
];

/** Direction of the spot `i` right and `j` up (-1, 0, 1) on a face: its middle, an edge or a corner. */
export function spotDirection(face: CubeFace, i: number, j: number): Vec {
  return [0, 1, 2].map((k) => face.n[k] + i * face.r[k] + j * face.t[k]) as Vec;
}

export interface Angles {
  /** Radians about Z, from +X. */
  az: number;
  /** Radians above the XY plane. */
  el: number;
}

/**
 * The orbit controls keep Z up, so straight down or up has no heading of its
 * own. Stopping a hair short of the pole fixes it: +Y is up on screen in the
 * top view, -Y in the bottom one.
 */
const MAX_EL = Math.PI / 2 - 1e-4;

export function anglesOf(d: Vec): Angles {
  const flat = Math.hypot(d[0], d[1]);
  const len = Math.hypot(flat, d[2]);
  const az = flat > len * 1e-3 ? Math.atan2(d[1], d[0]) : -Math.PI / 2;
  const el = Math.atan2(d[2], flat);
  return { az, el: Math.max(-MAX_EL, Math.min(MAX_EL, el)) };
}

export function directionOf({ az, el }: Angles): Vec {
  return [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
}

/** One arrow press from `d`: `right` and `up` are -1, 0 or 1. */
export function stepDirection(d: Vec, right: number, up: number, degrees: number): Vec {
  const { az, el } = anglesOf(d);
  const step = (degrees * Math.PI) / 180;
  return directionOf({ az: az + right * step, el: Math.max(-MAX_EL, Math.min(MAX_EL, el + up * step)) });
}

/** Onshape's arrow steps: 15 degrees, 90 with Shift, 5 with Ctrl. */
export function stepDegrees(keys: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }): number {
  return keys.shiftKey ? 90 : keys.ctrlKey || keys.metaKey ? 5 : 15;
}

/**
 * A world vector as CSS sees it (x right, y down, z toward the viewer), given
 * the camera's world→view rotation as three.js's column-major 4x4 elements.
 */
export function toCss(e: ArrayLike<number>, v: Vec): Vec {
  const at = (row: number) => e[row] * v[0] + e[row + 4] * v[1] + e[row + 8] * v[2];
  return [at(0), -at(1), at(2)];
}

/** `matrix3d` that stands a face element of a cube of half-size `half` where it belongs. */
export function faceMatrix(e: ArrayLike<number>, face: CubeFace, half: number): string {
  const x = toCss(e, face.r);
  // CSS y runs down the element.
  const y = toCss(e, [-face.t[0], -face.t[1], -face.t[2]]);
  const z = toCss(e, face.n);
  const m = [...x, 0, ...y, 0, ...z, 0, z[0] * half, z[1] * half, z[2] * half, 1];
  return `matrix3d(${m.map((n) => +n.toFixed(6)).join(",")})`;
}
