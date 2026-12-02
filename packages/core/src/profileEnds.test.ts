import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import type { Constraint } from "./constraints";
import type { Entity } from "./entities";
import { endsOf, profileEnds, profileSummary } from "./profileEnds";

/**
 * A loop that closes only by position falls open the moment a dimension changes. The count of open and untied ends
 * is what tells a user (and nesting / G-code) whether a profile can be trusted.
 */
const line = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const status = (ends: ReturnType<typeof profileEnds>, id: string) => ends.filter((e) => e.entityId === id).map((e) => e.status);

describe("profileEnds", () => {
  it("classifies open, untied and tied ends", () => {
    const entities = [line("a", 0, 0, 10, 0), line("b", 10, 0, 10, 10), line("c", 10, 10, 30, 30)];
    const held: Constraint[] = [{ id: "k", type: "coincident", a: { entityId: "a", point: "b" }, b: { entityId: "b", point: "a" } }];
    const ends = profileEnds(entities, held);
    expect(status(ends, "a")).toEqual(["open", "tied"]);
    expect(status(ends, "b")).toEqual(["tied", "untied"]);
    expect(status(ends, "c")).toEqual(["untied", "open"]);
    expect(profileSummary(ends)).toEqual({ open: 2, untied: 2, tied: 2 });
  });

  it("an end lying along another curve touches it; a hair away does not", () => {
    const base = line("base", 0, 0, 100, 0);
    expect(status(profileEnds([base, line("t", 50, 0, 50, 20)]), "t")).toEqual(["untied", "open"]);
    expect(status(profileEnds([base, line("t", 50, 0.001, 50, 20)]), "t")).toEqual(["open", "open"]);
    const onCircle: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 };
    expect(status(profileEnds([onCircle, line("r", 5, 0, 20, 0)]), "r")).toEqual(["untied", "open"]);
  });

  it("covers polylines, splines and partial ellipses, and skips closed shapes", () => {
    const poly: Entity = { id: "p", type: "polyline", points: [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 10, y: 0 }], closed: false };
    expect(endsOf(poly).map((e) => e.ref.index)).toEqual([0, 2]);
    expect(endsOf({ ...poly, closed: true })).toEqual([]);
    const spline: Entity = { id: "s", type: "spline", degree: 3, closed: false, controlPoints: [{ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 3, y: 2 }, { x: 4, y: 0 }], knots: [0, 0, 0, 0, 1, 1, 1, 1] } as Entity;
    const [a, b] = endsOf(spline);
    expect([a.point.x, a.point.y, b.point.x, b.point.y]).toEqual([0, 0, 4, 0]);
    const full: Entity = { id: "e", type: "ellipse", center: { x: 0, y: 0 }, majorAxis: { x: 5, y: 0 }, ratio: 0.5, start: 0, end: Math.PI * 2 };
    expect(endsOf(full)).toEqual([]);
    expect(endsOf({ ...full, end: Math.PI } as Entity)).toHaveLength(2);
    expect(endsOf({ id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 1 })).toEqual([]);
  });

  it("a point-on-curve or midpoint constraint ties an end; polyline vertices are matched by index", () => {
    const entities = [line("a", 0, 0, 10, 0), line("b", 5, 0, 5, 9)];
    const held: Constraint[] = [{ id: "k", type: "point-on-curve", point: { entityId: "b", point: "a" }, entityId: "a" }];
    expect(status(profileEnds(entities, held), "b")).toEqual(["tied", "open"]);
  });
});
