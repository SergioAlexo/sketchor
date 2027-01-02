import * as THREE from "three";
import { anglesOf, type Angles, directionOf, type Vec } from "./viewCubeMath";

/**
 * Where the 3D viewer looks from, as plain data, and every way it can move. Pure, so orbiting past a pole or swapping
 * the projection is tested without a canvas.
 *
 * The same pose drives both projections: the flat view shows, at every depth, the size the perspective one shows at
 * `target`. `q` turns camera axes into world axes (+X right, +Y up, +Z toward the viewer).
 */
export interface Pose {
  target: THREE.Vector3;
  q: THREE.Quaternion;
  /** From the target to the perspective eye. */
  dist: number;
}

/** The model as the camera needs it: a sphere round it. */
export interface Ball {
  center: THREE.Vector3;
  radius: number;
}

export const FOV = 35;
const TAN = Math.tan((FOV * Math.PI) / 360);

const axis = (q: THREE.Quaternion, x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(q);
/** From the target toward the viewer. */
export const backOf = (p: Pose) => axis(p.q, 0, 0, 1);
export const upOf = (p: Pose) => axis(p.q, 0, 1, 0);
export const eyeOf = (p: Pose) => p.target.clone().addScaledVector(backOf(p), p.dist);
/** World length of one pixel at the target, in a canvas `height` pixels tall. */
export const pixelSize = (p: Pose, height: number) => (2 * p.dist * TAN) / Math.max(1, height);

/** The orientation with Z up on screen. */
export function uprightAt({ az, el }: Angles): THREE.Quaternion {
  const right = new THREE.Vector3(-Math.sin(az), Math.cos(az), 0);
  const back = new THREE.Vector3(...directionOf({ az, el }));
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, back.clone().cross(right), back));
}

export function isUpright(q: THREE.Quaternion): boolean {
  return Math.abs(axis(q, 1, 0, 0).z) < 1e-6 && axis(q, 0, 1, 0).z > -1e-6;
}

/** Heading and height of a view. An upright one keeps its heading even when it looks straight down. */
export function anglesAt(q: THREE.Quaternion): Angles {
  const back = axis(q, 0, 0, 1);
  if (!isUpright(q)) return anglesOf(back.toArray() as Vec);
  const right = axis(q, 1, 0, 0);
  return { az: Math.atan2(-right.x, right.y), el: Math.atan2(back.z, Math.max(0, axis(q, 0, 1, 0).z)) };
}

/** Turns the view to `q` while `pivot` keeps its place on screen. */
export function turnAbout(p: Pose, q: THREE.Quaternion, pivot: THREE.Vector3): Pose {
  const turn = q.clone().multiply(p.q.clone().invert());
  return { target: p.target.clone().sub(pivot).applyQuaternion(turn).add(pivot), q: q.clone(), dist: p.dist };
}

/**
 * One drag of `dx`, `dy` pixels: a full turn per canvas height. With `keepUp` it turns round the vertical and tilts,
 * stopping at the poles; without, it turns about the axes of the screen and never stops.
 */
export function orbit(p: Pose, dx: number, dy: number, height: number, pivot: THREE.Vector3, keepUp: boolean): Pose {
  const k = (2 * Math.PI) / Math.max(1, height);
  if (!keepUp) return turnAbout(p, turnedOnScreen(p.q, -dx * k, dy * k), pivot);
  const a = anglesAt(p.q);
  return turnAbout(p, uprightAt(clampPole({ az: a.az - dx * k, el: a.el + dy * k })), pivot);
}

/** The viewer moved `right` and `up` round the model, in radians, along the screen's own axes. */
export function turnedOnScreen(q: THREE.Quaternion, right: number, up: number): THREE.Quaternion {
  const angle = Math.hypot(right, up);
  if (angle === 0) return q.clone();
  return q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(-up / angle, right / angle, 0), angle)).normalize();
}

/** The picture turned clockwise on screen. */
export function rolled(q: THREE.Quaternion, clockwise: number): THREE.Quaternion {
  return q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), clockwise)).normalize();
}

const POLE = Math.PI / 2 - 1e-4;
const clampPole = ({ az, el }: Angles): Angles => ({ az, el: Math.max(-POLE, Math.min(POLE, el)) });

/** Part way (`k` from 0 to 1) from one orientation to another; between two upright ones it stays upright. */
export function between(a: THREE.Quaternion, b: THREE.Quaternion, k: number): THREE.Quaternion {
  if (k >= 1) return b.clone();
  if (!isUpright(a) || !isUpright(b)) return a.clone().slerp(b, k);
  const [from, to] = [anglesAt(a), anglesAt(b)];
  const daz = Math.atan2(Math.sin(to.az - from.az), Math.cos(to.az - from.az));
  return uprightAt({ az: from.az + daz * k, el: from.el + (to.el - from.el) * k });
}

/** Moves the picture by pixels: what is at the target's depth follows the pointer. */
export function pan(p: Pose, dx: number, dy: number, height: number): Pose {
  const s = pixelSize(p, height);
  return { ...p, target: p.target.clone().add(axis(p.q, -dx * s, dy * s, 0)) };
}

/** Scales the view by `factor` (under 1 = closer) about a point that keeps its place on screen. */
export function zoomAbout(p: Pose, factor: number, at: THREE.Vector3): Pose {
  return { ...p, target: p.target.clone().sub(at).multiplyScalar(factor).add(at), dist: p.dist * factor };
}

/**
 * Moves the target to the depth of `at` without changing the picture: panning then follows that depth, and swapping
 * the projection keeps the size of what is there.
 */
export function targetDepth(p: Pose, at: THREE.Vector3, flat: boolean): Pose {
  const back = backOf(p);
  const shift = at.clone().sub(p.target).dot(back);
  // In perspective the eye stays, so the distance changes; a point behind it is no use.
  const dist = flat ? p.dist : p.dist - shift;
  if (!(dist > 0)) return p;
  return { ...p, target: p.target.clone().addScaledVector(back, shift), dist };
}

/** Looks straight down a plane's normal, with its x to the right: `target` in the middle and `unit` of it to a pixel. */
export function squareTo(x: Vec, normal: Vec, target: Vec, unit: number, height: number): Pose {
  const [right, back] = [new THREE.Vector3(...x), new THREE.Vector3(...normal)];
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, back.clone().cross(right), back));
  return { target: new THREE.Vector3(...target), q, dist: (unit * Math.max(1, height)) / (2 * TAN) };
}

/** Part way from one pose to another, for a turn that also moves and zooms. */
export function poseBetween(a: Pose, b: Pose, k: number): Pose {
  return { target: a.target.clone().lerp(b.target, k), q: between(a.q, b.q, k), dist: a.dist * (b.dist / a.dist) ** k };
}

/** Sees all of `ball`, keeping the orientation. */
export function fit(q: THREE.Quaternion, ball: Ball, aspect: number): Pose {
  const half = Math.min(Math.atan(TAN), Math.atan(TAN * aspect));
  return { target: ball.center.clone(), q: q.clone(), dist: (ball.radius / Math.sin(half)) * 1.05 };
}

/** Puts the perspective camera where the pose says. Its clip planes are the caller's (`fitClipPlanes`). */
export function placePerspective(camera: THREE.PerspectiveCamera, p: Pose, aspect: number): void {
  camera.position.copy(eyeOf(p));
  camera.quaternion.copy(p.q);
  camera.fov = FOV;
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

/** The flat view of the same pose. The camera stands clear of the whole model, so no zoom can cut it open. */
export function placeFlat(camera: THREE.OrthographicCamera, p: Pose, aspect: number, model: Ball): void {
  const back = backOf(p);
  const r = model.radius * 1.1;
  camera.position.copy(p.target).addScaledVector(back, model.center.clone().sub(p.target).dot(back) + r * 1.01);
  camera.quaternion.copy(p.q);
  camera.top = p.dist * TAN;
  camera.bottom = -camera.top;
  camera.right = camera.top * aspect;
  camera.left = -camera.right;
  camera.near = r * 0.01;
  camera.far = r * 2.01;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
