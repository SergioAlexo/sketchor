import * as THREE from "three";
import { offPlane, type PlaneFrame, type Point } from "@sketchor/core";
import type { StagePreview, StageRegion } from "./stage";

/** Triangles of a region at a height over its plane. */
function cap({ region, frame }: Omit<StageRegion, "on">, height: number, out: number[]): void {
  const rings = [region.outline, ...region.holes].map((ring) => ring.map((p) => new THREE.Vector2(p.x, p.y)));
  const points = rings.flat();
  for (const triangle of THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1))) for (const i of triangle) out.push(...offPlane(frame, points[i], height));
}

function wall(ring: readonly Point[], frame: PlaneFrame, from: number, to: number, out: number[]): void {
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const [p, q, r, s] = [offPlane(frame, a, from), offPlane(frame, b, from), offPlane(frame, b, to), offPlane(frame, a, to)];
    out.push(...p, ...q, ...r, ...p, ...r, ...s);
  });
}

export const regionTriangles = (r: Omit<StageRegion, "on">): number[] => {
  const out: number[] = [];
  cap(r, 0, out);
  return out;
};

export function previewTriangles(p: StagePreview): number[] {
  const out: number[] = [];
  cap(p, p.from, out);
  cap(p, p.to, out);
  for (const ring of [p.region.outline, ...p.region.holes]) wall(ring, p.frame, p.from, p.to, out);
  return out;
}

/** The overlay as objects to put in the scene; they are made anew when anything in it changes. */
export class StageObjects {
  readonly group = new THREE.Group();

  show(lines: { numbers: readonly number[]; color: string }[], regions: readonly StageRegion[], preview: readonly StagePreview[], accent: string): void {
    this.clear();
    for (const { numbers, color } of lines) {
      if (numbers.length === 0) continue;
      const material = new THREE.LineBasicMaterial({ color });
      this.add(new THREE.LineSegments(geometry(numbers), material), 5);
    }
    for (const on of [false, true]) {
      const numbers = regions.filter((r) => r.on === on).flatMap(regionTriangles);
      if (numbers.length > 0) this.add(new THREE.Mesh(geometry(numbers), translucent(accent, on ? 0.45 : 0.1)), 6);
    }
    const body = preview.flatMap(previewTriangles);
    if (body.length > 0) this.add(new THREE.Mesh(geometry(body), translucent(accent, 0.22)), 7);
  }

  private add(object: THREE.Mesh | THREE.LineSegments, order: number): void {
    object.renderOrder = order;
    object.frustumCulled = false;
    this.group.add(object);
  }

  clear(): void {
    for (const o of [...this.group.children] as (THREE.Mesh | THREE.LineSegments)[]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
      this.group.remove(o);
    }
  }
}

const geometry = (numbers: readonly number[]): THREE.BufferGeometry => new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(numbers), 3));
const translucent = (color: string, opacity: number): THREE.Material => new THREE.MeshBasicMaterial({ color, opacity, transparent: true, side: THREE.DoubleSide, depthWrite: false });
