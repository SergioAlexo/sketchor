/**
 * A wrong sign here shows the user the back of their part under a button that
 * says "Front", or a cube that turns the opposite way from the model.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { anglesOf, CUBE_FACES, directionOf, spotDirection, stepDirection, toCss, type Vec } from "./viewCubeMath";

/** The camera rotation the viewer would have when looking from `d` with Z up. */
function viewRotation(d: Vec): number[] {
  const camera = new THREE.PerspectiveCamera();
  camera.up.set(0, 0, 1);
  camera.position.set(...directionOf(anglesOf(d))).multiplyScalar(10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera.matrixWorldInverse.elements;
}

const close = (a: Vec, b: Vec) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));

describe("view cube", () => {
  it("shows each face square-on, upright and unmirrored when picked", () => {
    for (const face of CUBE_FACES) {
      const m = viewRotation(face.n);
      close(toCss(m, face.n), [0, 0, 1]);
      close(toCss(m, face.r), [1, 0, 0]);
      close(toCss(m, face.t), [0, -1, 0]);
    }
  });

  it("has 26 distinct directions: faces, edges and corners", () => {
    const all = new Set(CUBE_FACES.flatMap((f) => [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => spotDirection(f, i, j).join()))));
    expect(all.size).toBe(26);
  });

  it("steps toward the side the arrow is on", () => {
    close(stepDirection([0, -1, 0], 1, 0, 90), [1, 0, 0]);
    expect(stepDirection([0, -1, 0], 0, 1, 15)[2]).toBeGreaterThan(0);
  });

  it("stops at the pole instead of flipping over", () => {
    close(stepDirection([0, 0, 1], 0, 1, 90), [0, 0, 1]);
  });
});
