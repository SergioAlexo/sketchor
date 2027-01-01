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

/** Half the cube's side, how far an edge's bevel reaches into a face, and how much deeper a corner is cut, in pixels. */
export const HALF = 32;
const BEVEL = 9;
const CUT = 5;

/** One of the 26 parts of the cube's surface, each its own flat plate that looks from its own direction. */
export interface CubePiece {
  kind: "face" | "edge" | "corner";
  /** What a click looks from: each part -1, 0 or 1. */
  dir: Vec;
  face?: CubeFace;
  /** Unit normal, right and up of the plate, and its distance from the cube's centre. */
  n: Vec;
  r: Vec;
  t: Vec;
  distance: number;
  /** Outline on the plate, from its middle, y up, counterclockwise. */
  outline: [number, number][];
}

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec): Vec => a.map((v) => v / Math.hypot(...a)) as Vec;

function piece(dir: Vec): CubePiece {
  const n = unit(dir);
  const face = CUBE_FACES.find((f) => f.n.join() === dir.join());
  // An edge's plate runs along its edge; a corner's stands as upright as it can.
  const up: Vec = Math.abs(n[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1];
  const along = dir.map((v) => (v === 0 ? 1 : 0)) as Vec;
  const kind = face ? "face" : dir.includes(0) ? "edge" : "corner";
  const t = face ? face.t : kind === "edge" ? along : unit(up.map((v, k) => v - dot(up, n) * n[k]) as Vec);
  const r = face ? face.r : cross(t, n);
  // Every corner of the solid is `HALF`, `HALF - BEVEL` and `HALF - BEVEL - CUT` along the three axes in some order.
  const [a, b, c] = [HALF, HALF - BEVEL, HALF - BEVEL - CUT];
  const all = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]].flatMap((p) =>
    [1, -1].flatMap((x) => [1, -1].flatMap((y) => [1, -1].map((z) => [p[0] * x, p[1] * y, p[2] * z] as Vec))),
  );
  const distance = Math.max(...all.map((p) => dot(p, n)));
  const outline = all
    .filter((p) => dot(p, n) > distance - 1e-6)
    .map((p) => [dot(p, r), dot(p, t)] as [number, number])
    .sort((p, q) => Math.atan2(p[1], p[0]) - Math.atan2(q[1], q[0]));
  return { kind, dir, face, n, r, t, distance, outline };
}

export const CUBE_PIECES: readonly CubePiece[] = [-1, 0, 1]
  .flatMap((x) => [-1, 0, 1].flatMap((y) => [-1, 0, 1].map((z) => [x, y, z] as Vec)))
  .filter((d) => d.some((v) => v !== 0))
  .map(piece);

/** Half the width and height of a plate. */
export function pieceSize(p: CubePiece): [number, number] {
  return [0, 1].map((k) => Math.max(...p.outline.map((o) => Math.abs(o[k])))) as [number, number];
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

/** One arrow press with Z kept up: `right` and `up` are -1, 0 or 1. */
export function stepAngles({ az, el }: Angles, right: number, up: number, degrees: number): Angles {
  const step = (degrees * Math.PI) / 180;
  return { az: az + right * step, el: Math.max(-MAX_EL, Math.min(MAX_EL, el + up * step)) };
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

/** `matrix3d` that stands a plate `half` away from the cube's centre where it belongs. */
export function faceMatrix(e: ArrayLike<number>, face: Pick<CubeFace, "n" | "r" | "t">, half: number): string {
  const x = toCss(e, face.r);
  // CSS y runs down the element.
  const y = toCss(e, [-face.t[0], -face.t[1], -face.t[2]]);
  const z = toCss(e, face.n);
  const m = [...x, 0, ...y, 0, ...z, 0, z[0] * half, z[1] * half, z[2] * half, 1];
  return `matrix3d(${m.map((n) => +n.toFixed(6)).join(",")})`;
}
