import { evaluateExpr, type ParamEnv } from "../expr";

/**
 * Sketch planes and references to the part's faces and corners (docs/modelling-plan.md, sections 1 and 4). A plane is nine
 * numbers, the *frame*: origin, x direction, normal.
 */

export type Vec3 = [number, number, number];
export type PlaneFrame = number[];
export type MainPlane = "xy" | "xz" | "yz";

/** A face as a feature remembers it: where it came from, and a point on it with its normal to choose between pieces of it. */
export interface FaceRef {
  face: string;
  at: Vec3;
  normal?: Vec3;
}
/** A corner: the faces that meet in it. */
export interface VertexRef {
  vertex: string[];
  at: Vec3;
}

/** mm or degrees, or an expression kept as its text. */
export type Scalar = number | { expr: string };

export interface SketchPlane {
  on: MainPlane | FaceRef;
  /** Along the normal. */
  offset?: Scalar;
  /** Turned about the plane's own x and then y direction, in degrees. */
  tiltX?: Scalar;
  tiltY?: Scalar;
}

/** What a built part says about itself, for looking references up. Flat faces have a plane (a point, and the normal pointing out). */
export interface PartTopology {
  faces: { names: string[]; plane: number[] | null }[];
  vertices: { at: Vec3; faces: number[] }[];
  distance(face: number, at: Vec3): number;
}

export const PLANE_MESSAGES = {
  faceGone: "The face this was built on is gone. Choose another one.",
  faceUnclear: "The face this was built on was split. Choose the right piece again.",
  faceCurved: "This needs a flat face.",
  vertexGone: "The corner this was built on is gone. Choose another one.",
  damaged: "The plane is damaged in the file.",
} as const;

/** Seen from the front, the right and above, as the view cube names them. */
export const MAIN_FRAMES: Record<MainPlane, PlaneFrame> = {
  xy: [0, 0, 0, 1, 0, 0, 0, 0, 1],
  xz: [0, 0, 0, 1, 0, 0, 0, -1, 0],
  yz: [0, 0, 0, 0, 1, 0, 1, 0, 0],
};

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const isVec = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

export const isFaceRef = (v: unknown): v is FaceRef => typeof v === "object" && v !== null && typeof (v as FaceRef).face === "string" && isVec((v as FaceRef).at);
export const isVertexRef = (v: unknown): v is VertexRef =>
  typeof v === "object" && v !== null && Array.isArray((v as VertexRef).vertex) && (v as VertexRef).vertex.every((n) => typeof n === "string") && isVec((v as VertexRef).at);

export const originOf = (f: PlaneFrame): Vec3 => [f[0], f[1], f[2]];
export const xOf = (f: PlaneFrame): Vec3 => [f[3], f[4], f[5]];
export const normalOf = (f: PlaneFrame): Vec3 => [f[6], f[7], f[8]];
export const yOf = (f: PlaneFrame): Vec3 => cross(normalOf(f), xOf(f));

export function offPlane(f: PlaneFrame, p: { x: number; y: number }, height = 0): Vec3 {
  return along(along(along(originOf(f), xOf(f), p.x), yOf(f), p.y), normalOf(f), height);
}

/** A point's place on the plane, and its height above it. */
export function ontoPlane(f: PlaneFrame, p: Vec3): { x: number; y: number; height: number } {
  const d = along(p, originOf(f), -1);
  return { x: dot(d, xOf(f)), y: dot(d, yOf(f)), height: dot(d, normalOf(f)) };
}

export const sameFrame = (a: PlaneFrame, b: PlaneFrame): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

/**
 * The plane of a flat face, turned the way the view cube shows it: on a wall y points up, on a top or a bottom x is the model's X.
 * Never its longest edge, which changes when the part is edited. The border lies between the usual slopes of 45 and 60 degrees, so
 * that rounding cannot turn a sketch. The origin is the model's, dropped onto the plane.
 */
export function frameOfPlane(point: Vec3, normal: Vec3): PlaneFrame {
  const n = unit(normal).map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) as Vec3;
  const x = unit(Math.abs(n[2]) > 0.6 ? along([1, 0, 0], n, -n[0]) : cross([0, 0, 1], n));
  const origin = along([0, 0, 0], n, dot(point, n));
  return [...origin, ...x, ...n].map((v) => v + 0); // no -0
}

/** Clearly the nearest, or null: two pieces equally near are not told apart by guessing. */
function nearest<T>(candidates: readonly T[], distance: (c: T) => number): T | null {
  const ranked = candidates.map((c) => ({ c, d: distance(c) })).sort((a, b) => a.d - b.d);
  if (ranked.length === 1) return ranked[0].c;
  const [first, second] = ranked;
  return first && second.d > first.d * 1.5 + 1e-4 ? first.c : null;
}

/** Section 1's rule: only faces of the right origin count, and the saved point merely chooses between them. */
export function findFace(part: PartTopology | null, ref: FaceRef): { index: number } | { error: string } {
  const found = (part?.faces ?? []).flatMap((f, i) => (f.names.includes(ref.face) ? [i] : []));
  if (found.length === 0) return { error: PLANE_MESSAGES.faceGone };
  const index = nearest(found, (i) => part!.distance(i, ref.at));
  return index === null ? { error: PLANE_MESSAGES.faceUnclear } : { index };
}

export function findVertex(part: PartTopology | null, ref: VertexRef): { at: Vec3 } | { error: string } {
  const meets = (v: PartTopology["vertices"][number]): boolean => ref.vertex.every((name) => v.faces.some((f) => part!.faces[f].names.includes(name)));
  const found = nearest(part && ref.vertex.length > 0 ? part.vertices.filter(meets) : [], (v) => Math.hypot(...along(v.at, ref.at, -1)));
  return found ? { at: found.at } : { error: PLANE_MESSAGES.vertexGone };
}

export function scalar(v: unknown, env: ParamEnv): number | { error: string } {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const expr = (v as { expr?: unknown } | null)?.expr;
  if (typeof expr !== "string") return { error: PLANE_MESSAGES.damaged };
  const r = evaluateExpr(expr, env);
  return r.ok ? r.value : { error: r.error };
}

function turned(f: PlaneFrame, about: Vec3, degrees: number): PlaneFrame {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  // Rodrigues.
  const turn = (v: Vec3): Vec3 => {
    const w = cross(about, v);
    const k = dot(about, v) * (1 - c);
    return [v[0] * c + w[0] * s + about[0] * k, v[1] * c + w[1] * s + about[1] * k, v[2] * c + w[2] * s + about[2] * k];
  };
  return [...originOf(f), ...turn(xOf(f)), ...turn(normalOf(f))];
}

/** `part`: what is built above the sketch; only a sketch on a face needs it. */
export function planeFrame(plane: SketchPlane | undefined, env: ParamEnv, part: PartTopology | null): { frame: PlaneFrame } | { error: string } {
  if (plane === undefined) return { frame: [...MAIN_FRAMES.xy] };
  const { on } = (plane ?? {}) as SketchPlane;
  let frame: PlaneFrame;
  if (typeof on === "string" && Object.hasOwn(MAIN_FRAMES, on)) frame = [...MAIN_FRAMES[on]];
  else if (isFaceRef(on)) {
    const found = findFace(part, on);
    if ("error" in found) return found;
    const flat = part!.faces[found.index].plane;
    if (!flat) return { error: PLANE_MESSAGES.faceCurved };
    frame = frameOfPlane(flat.slice(0, 3) as Vec3, flat.slice(3, 6) as Vec3);
  } else return { error: PLANE_MESSAGES.damaged };
  const numbers = [plane.tiltX ?? 0, plane.tiltY ?? 0, plane.offset ?? 0].map((v) => scalar(v, env));
  const bad = numbers.find((v): v is { error: string } => typeof v !== "number");
  if (bad) return bad;
  const [tiltX, tiltY, offset] = numbers as number[];
  // Offset first: a turned plane turns about its own place.
  if (offset) frame = [...along(originOf(frame), normalOf(frame), offset), ...frame.slice(3)];
  if (tiltX) frame = turned(frame, xOf(frame), tiltX);
  if (tiltY) frame = turned(frame, yOf(frame), tiltY);
  return { frame: frame.map((v) => (Math.abs(v) < 1e-12 ? 0 : v)) };
}

/** What a picked face or corner is saved as. */
export const faceRef = (names: readonly string[], at: Vec3, normal?: Vec3): FaceRef | null => (names.length > 0 ? { face: names[0], at, ...(normal ? { normal } : {}) } : null);
