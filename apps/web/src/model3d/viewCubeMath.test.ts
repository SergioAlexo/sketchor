/**
 * A wrong sign here shows the user the back of their part under a button that
 * says "Front", or a cube that turns the opposite way from the model.
 */
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { anglesOf, CUBE_FACES, CUBE_PIECES, directionOf, stepAngles, toCss, type Vec } from "./viewCubeMath";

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
    expect(new Set(CUBE_PIECES.map((p) => p.dir.join())).size).toBe(26);
    const count = (kind: string) => CUBE_PIECES.filter((p) => p.kind === kind).length;
    expect([count("face"), count("edge"), count("corner")]).toEqual([6, 12, 8]);
  });

  it("closes: the plates cover the solid without gaps, each facing out and unmirrored", () => {
    // For any closed surface the area-weighted outward normals cancel, and a third of area x distance is the volume.
    const sum = [0, 0, 0];
    let volume = 0;
    for (const p of CUBE_PIECES) {
      const cross = [p.r[1] * p.t[2] - p.r[2] * p.t[1], p.r[2] * p.t[0] - p.r[0] * p.t[2], p.r[0] * p.t[1] - p.r[1] * p.t[0]] as Vec;
      close(cross, p.n);
      const area = p.outline.reduce((s, [x, y], i) => {
        const [u, v] = p.outline[(i + 1) % p.outline.length];
        return s + (x * v - u * y) / 2;
      }, 0);
      expect(area).toBeGreaterThan(20);
      p.n.forEach((v, k) => (sum[k] += v * area));
      volume += (area * p.distance) / 3;
    }
    close(sum as Vec, [0, 0, 0]);
    // A 64 px cube, less what the bevels and corner cuts take off: nearly all of it is left.
    expect(volume).toBeGreaterThan(0.8 * 64 ** 3);
    expect(volume).toBeLessThan(64 ** 3);
    expect(CUBE_PIECES.map((p) => p.outline.length).sort()).toEqual([...Array(12).fill(4), ...Array(8).fill(6), ...Array(6).fill(8)]);
  });

  it("steps toward the side the arrow is on", () => {
    close(directionOf(stepAngles(anglesOf([0, -1, 0]), 1, 0, 90)), [1, 0, 0]);
    expect(stepAngles(anglesOf([0, -1, 0]), 0, 1, 15).el).toBeGreaterThan(0);
  });

  it("stops at the pole instead of flipping over", () => {
    close(directionOf(stepAngles(anglesOf([0, 0, 1]), 0, 1, 90)), [0, 0, 1]);
  });
});
