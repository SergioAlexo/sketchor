/** Drag-select decides what the next Delete or Move acts on; the two directions must mean what they do in every CAD program. */
import { describe, expect, it } from "vitest";
import { entitiesInBox, entityInBox } from "./boxSelect";
import type { Entity } from "./entities";

const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
type Case = [name: string, entity: Entity];
const at = (x: number, y: number) => ({ x, y });

const inside: Case[] = [
  ["point", { id: "e", type: "point", p: at(5, 5) }],
  ["line", { id: "e", type: "line", a: at(1, 1), b: at(9, 9) }],
  ["circle", { id: "e", type: "circle", center: at(5, 5), radius: 4 }],
  ["arc", { id: "e", type: "arc", center: at(5, 5), radius: 4, startAngle: 0, endAngle: 2, ccw: true }],
  ["polyline", { id: "e", type: "polyline", closed: false, points: [at(1, 1), at(9, 1), at(9, 9)] }],
];
const across: Case[] = [
  ["line passing right through", { id: "e", type: "line", a: at(-5, 5), b: at(15, 5) }],
  ["circle whose centre is outside", { id: "e", type: "circle", center: at(-3, 5), radius: 5 }],
  ["arc with one end outside", { id: "e", type: "arc", center: at(10, 5), radius: 3, startAngle: -1.5, endAngle: 3, ccw: true }],
  ["polyline with one corner outside", { id: "e", type: "polyline", closed: false, points: [at(5, 5), at(20, 5)] }],
];
const outside: Case[] = [
  ["point", { id: "e", type: "point", p: at(11, 5) }],
  ["line passing the corner", { id: "e", type: "line", a: at(8, 15), b: at(15, 8) }],
  ["circle around the whole box", { id: "e", type: "circle", center: at(5, 5), radius: 50 }],
  ["polyline", { id: "e", type: "polyline", closed: true, points: [at(20, 20), at(30, 20), at(30, 30)] }],
];

describe("entityInBox", () => {
  it.each(inside)("both directions take a %s inside the box", (_, e) => {
    expect([entityInBox(e, box, "window"), entityInBox(e, box, "crossing")]).toEqual([true, true]);
  });
  it.each(across)("only crossing takes a %s", (_, e) => {
    expect([entityInBox(e, box, "window"), entityInBox(e, box, "crossing")]).toEqual([false, true]);
  });
  it.each(outside)("neither takes a %s that doesn't touch the box", (_, e) => {
    expect([entityInBox(e, box, "window"), entityInBox(e, box, "crossing")]).toEqual([false, false]);
  });

  it("never takes an entity with nothing in it", () => {
    const empty: Entity = { id: "e", type: "polyline", closed: false, points: [] };
    expect(entitiesInBox([empty], box, "crossing")).toEqual([]);
    expect(entitiesInBox([empty], box, "window")).toEqual([]);
  });
});
