/** The "open end" tint is how a user finds the gap in a profile before cutting it. */
import { expect, it } from "vitest";
import { freeEndpointEntityIds } from "./connectivity";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { Entity } from "./entities";

const docOf = (...entities: Entity[]) => {
  const doc = new SketchDocument();
  new CommandBus(doc).execute({ type: "batch", commands: entities.map((entity) => ({ type: "add-entity", entity })) });
  return doc;
};
const line = (id: string, ax: number, ay: number, bx: number, by: number): Entity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });
const box = (gap = 0) => [line("s", 0, 0, 10, 0), line("e", 10, 0, 10, 5), line("n", 10, 5, 0, 5), line("w", 0, 5, 0, gap)];

it("a closed rectangle has no free ends; opening a corner flags the two lines at it", () => {
  expect(freeEndpointEntityIds(docOf(...box()))).toEqual(new Set());
  expect(freeEndpointEntityIds(docOf(...box(1)))).toEqual(new Set(["s", "w"]));
});

it("counts ends closer than the tolerance as joined", () => {
  expect(freeEndpointEntityIds(docOf(...box(0.01)), 0.02).size).toBe(0);
  expect(freeEndpointEntityIds(docOf(...box(0.01)), 0.005).size).toBe(2);
});

it("an arc closes a slot by its two ends, and a circle has none to close", () => {
  const arc: Entity = { id: "arc", type: "arc", center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI, ccw: true };
  const circle: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 2 };
  expect(freeEndpointEntityIds(docOf(arc, circle, line("chord", -5, 0, 5, 0)))).toEqual(new Set());
});
