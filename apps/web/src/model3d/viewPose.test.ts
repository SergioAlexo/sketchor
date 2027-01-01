import { describe, expect, it } from "vitest";
import * as THREE from "three";
import {
  anglesAt, backOf, between, eyeOf, fit, isUpright, orbit, pan, pixelSize, placeFlat, placePerspective, type Pose, rolled,
  targetDepth, turnedOnScreen, upOf, uprightAt, zoomAbout,
} from "./viewPose";
import { CUBE_FACES } from "./viewCubeMath";

/**
 * Every movement of the 3D view goes through these. An error shows as a model that slides away under the mouse, jumps
 * when perspective is switched, or is cut open when zoomed; all are checked here as "this point stays where it was".
 */
const W = 800;
const H = 600;
const model = { center: new THREE.Vector3(10, 20, 30), radius: 50 };
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function onScreen(p: Pose, flat: boolean, at: THREE.Vector3): [number, number] {
  let camera: THREE.Camera;
  if (flat) placeFlat((camera = new THREE.OrthographicCamera()) as THREE.OrthographicCamera, p, W / H, model);
  else placePerspective((camera = new THREE.PerspectiveCamera()) as THREE.PerspectiveCamera, p, W / H);
  const s = at.clone().project(camera);
  return [((s.x + 1) / 2) * W, ((1 - s.y) / 2) * H];
}
const same = (a: number[], b: number[], digits = 4) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], digits));

const start = () => fit(uprightAt({ az: -0.7, el: 0.5 }), model, W / H);
const POINT = v(25, 5, 40);

describe("view pose", () => {
  it("looks along the angles it was given, upright", () => {
    const q = uprightAt({ az: -Math.PI / 2, el: 0 });
    same(backOf({ ...start(), q }).toArray(), [0, -1, 0]);
    same(upOf({ ...start(), q }).toArray(), [0, 0, 1]);
    expect(isUpright(q)).toBe(true);
  });

  it("keeps its heading when looking straight down", () => {
    const a = anglesAt(uprightAt({ az: 0.6, el: Math.PI / 2 - 1e-4 }));
    expect(a.az).toBeCloseTo(0.6, 6);
    expect(a.el).toBeCloseTo(Math.PI / 2 - 1e-4, 6);
  });

  for (const flat of [false, true])
    for (const keepUp of [false, true])
      it(`orbits round the picked point: ${flat ? "flat" : "perspective"}, ${keepUp ? "Z up" : "free"}`, () => {
        const p = start();
        const turned = orbit(p, 90, -40, H, POINT, keepUp);
        expect(turned.q.angleTo(p.q)).toBeGreaterThan(0.3);
        same(onScreen(turned, flat, POINT), onScreen(p, flat, POINT));
        expect(isUpright(turned.q)).toBe(keepUp);
      });

  it("turns the same way at first with the lock on and off", () => {
    const p = { ...start(), q: uprightAt({ az: 1, el: 0 }) };
    same(backOf(orbit(p, 20, 0, H, p.target, true)).toArray(), backOf(orbit(p, 20, 0, H, p.target, false)).toArray());
    same(backOf(orbit(p, 0, 20, H, p.target, true)).toArray(), backOf(orbit(p, 0, 20, H, p.target, false)).toArray());
  });

  it("stops at the pole with the lock on, and goes over it with the lock off", () => {
    let [locked, free] = [start(), start()];
    for (let i = 0; i < 30; i++) {
      locked = orbit(locked, 0, 10, H, locked.target, true);
      free = orbit(free, 0, 10, H, free.target, false);
    }
    expect(backOf(locked).z).toBeCloseTo(1, 4);
    expect(isUpright(locked.q)).toBe(true);
    expect(upOf(free).z).toBeLessThan(-0.5);
  });

  for (const flat of [false, true])
    it(`zooms about the point under the mouse, and pans by whole pixels: ${flat ? "flat" : "perspective"}`, () => {
      const p = start();
      same(onScreen(zoomAbout(p, 0.3, POINT), flat, POINT), onScreen(p, flat, POINT));
      const [x, y] = onScreen(p, flat, p.target);
      same(onScreen(pan(p, 30, -12, H), flat, p.target), [x + 30, y - 12]);
    });

  it("shows what is at the target's depth in the same place in both projections", () => {
    const p = targetDepth(start(), POINT, false);
    same(onScreen(p, false, POINT), onScreen(p, true, POINT));
  });

  for (const flat of [false, true])
    it(`changes the target's depth without changing the picture: ${flat ? "flat" : "perspective"}`, () => {
      const p = pan(start(), 40, 25, H);
      const q = targetDepth(p, POINT, flat);
      expect(q.target.distanceTo(p.target)).toBeGreaterThan(1);
      for (const at of [POINT, v(0, 0, 0), model.center]) same(onScreen(q, flat, at), onScreen(p, flat, at));
    });

  it("ignores a depth behind the eye", () => {
    const p = start();
    expect(targetDepth(p, eyeOf(p).addScaledVector(backOf(p), 5), false)).toBe(p);
  });

  it("never cuts the model open in the flat view, however close", () => {
    const camera = new THREE.OrthographicCamera();
    const p = zoomAbout(start(), 1e-4, POINT);
    placeFlat(camera, p, W / H, model);
    for (const side of [-1, 1]) {
      const z = model.center.clone().addScaledVector(backOf(p), side * model.radius).project(camera).z;
      expect(Math.abs(z)).toBeLessThan(1);
    }
  });

  it("fits the whole model, tilted or not, in wide and narrow panes", () => {
    for (const aspect of [0.4, 1, 2.5])
      for (const q of [start().q, rolled(start().q, 1)]) {
        const p = fit(q, model, aspect);
        expect(p.q.angleTo(q)).toBeCloseTo(0, 6);
        const camera = new THREE.PerspectiveCamera();
        placePerspective(camera, p, aspect);
        for (const d of [v(1, 0, 0), v(0, 1, 0), v(-1, 0, 0), v(0, -1, 0)]) {
          const s = model.center.clone().addScaledVector(d.applyQuaternion(q), model.radius).project(camera);
          expect(Math.max(Math.abs(s.x), Math.abs(s.y))).toBeLessThan(1);
        }
      }
  });

  it("rolls the picture clockwise", () => {
    const p = start();
    const above = p.target.clone().add(upOf(p));
    const [x, y] = onScreen({ ...p, q: rolled(p.q, 0.3) }, true, above);
    expect(x).toBeGreaterThan(W / 2);
    expect(y).toBeLessThan(H / 2);
  });

  it("steps to the side the arrow is on", () => {
    const q = uprightAt({ az: -Math.PI / 2, el: 0 });
    same(v(0, 0, 1).applyQuaternion(turnedOnScreen(q, Math.PI / 2, 0)).toArray(), [1, 0, 0]);
    same(v(0, 0, 1).applyQuaternion(turnedOnScreen(q, 0, Math.PI / 2)).toArray(), [0, 0, 1]);
  });

  it("stays upright on the way between upright views, and ends exactly on the last one", () => {
    const [front, top] = [CUBE_FACES[0], CUBE_FACES[4]].map((f) => uprightAt({ az: f.id === "top" ? 2 : -1.5, el: f.n[2] * 1.5 }));
    for (const k of [0, 0.25, 0.5, 0.9]) expect(isUpright(between(front, top, k))).toBe(true);
    const tilted = rolled(front, 0.8);
    expect(between(tilted, top, 1).angleTo(top)).toBeCloseTo(0, 6);
    expect(between(tilted, top, 0).angleTo(tilted)).toBeCloseTo(0, 6);
  });

  it("measures a pixel at the target", () => {
    const p = start();
    const [x] = onScreen(p, false, p.target);
    const right = v(1, 0, 0).applyQuaternion(p.q).multiplyScalar(pixelSize(p, H) * 50);
    expect(onScreen(p, false, p.target.clone().add(right))[0]).toBeCloseTo(x + 50, 4);
  });
});
