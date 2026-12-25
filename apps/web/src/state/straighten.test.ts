/**
 * Straighten turns a whole selection at once. A wrong angle or pivot does not
 * look broken, it leaves a part slightly off square, which shows up at the
 * machine. So the checks apply the plan and look at where the edge landed.
 */
import { describe, expect, it } from "vitest";
import { dist, transformed, type Entity, type LineEntity, type Point } from "@sketchor/core";
import { straightenTransform, type StraightenInput } from "./straighten";

const line = (id: string, a: Point, b: Point): LineEntity => ({ id, type: "line", a, b });
const plan = (entities: Entity[], over: Partial<StraightenInput> = {}) =>
  straightenTransform((id) => entities.find((e) => e.id === id), { selection: entities.map((e) => e.id), edgeId: entities[0]!.id, segment: null, axis: "horizontal", pivot: "center", ...over });

describe("straightenTransform", () => {
  it("lands the edge on the chosen axis by at most a quarter turn, keeping its length", () => {
    for (let deg = -175; deg <= 180; deg += 5) {
      const r = (deg * Math.PI) / 180;
      const e = line("e", { x: 7, y: -3 }, { x: 7 + 40 * Math.cos(r), y: -3 + 40 * Math.sin(r) });
      for (const axis of ["horizontal", "vertical"] as const) {
        const p = plan([e], { axis })!;
        expect(Math.abs(p.rotation)).toBeLessThanOrEqual(Math.PI / 2 + 1e-12);
        const t = transformed(e, p.pivot, 0, 0, p.rotation, 1) as LineEntity;
        expect(axis === "horizontal" ? t.b.y - t.a.y : t.b.x - t.a.x).toBeCloseTo(0, 9);
        expect(dist(t.a, t.b)).toBeCloseTo(40, 9);
      }
    }
  });

  it("offers three pivots, two of them on the edge itself", () => {
    const e = line("e", { x: 0, y: 0 }, { x: 10, y: 4 }), other = line("o", { x: 100, y: 100 }, { x: 120, y: 100 });
    expect(plan([e, other], { pivot: "edge-start" })!.pivot).toEqual({ x: 0, y: 0 });
    expect(plan([e, other], { pivot: "edge-mid" })!.pivot).toEqual({ x: 5, y: 2 });
    expect(plan([e, other])!.pivot.x).toBeGreaterThan(10);
  });

  it("uses the clicked side of a polyline, the first one when none was named", () => {
    const poly: Entity = { id: "p", type: "polyline", closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 11, y: 10 }] };
    expect(plan([poly])!.rotation).toBeCloseTo(0, 12);
    expect(plan([poly], { segment: 1, axis: "vertical" })!.rotation).toBeCloseTo(Math.atan2(1, 10), 12);
  });

  it("refuses a curved side, a side that no longer exists, a circle, and an edge outside the selection", () => {
    const poly: Entity = { id: "p", type: "polyline", closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], bulges: [1, 0] };
    expect(plan([poly], { segment: 0 })).toBeNull();
    expect(plan([poly], { segment: 9 })).toBeNull();
    expect(plan([{ id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 1 }])).toBeNull();
    const e = line("e", { x: 0, y: 0 }, { x: 1, y: 1 });
    expect(plan([e], { selection: [] })).toBeNull();
    expect(plan([e], { edgeId: null })).toBeNull();
    expect(plan([e], { edgeId: "gone", selection: ["gone"] })).toBeNull();
  });
});
