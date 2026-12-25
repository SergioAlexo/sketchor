/**
 * "Remove duplicates" deletes what it finds. A false match, or a partial
 * overlap treated as a copy, silently takes real edges out of the part.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { duplicateIssueLabel, fixAllDuplicates, fixDuplicate, scanForDuplicates } from "./duplicates";
import type { Entity, LineEntity } from "./entities";

const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: object = {}): Entity =>
  ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra }) as Entity;
const circle = (id: string, x: number, y: number, radius: number, extra: object = {}): Entity =>
  ({ id, type: "circle", center: { x, y }, radius, ...extra }) as Entity;
const point = (id: string, x: number, y: number): Entity => ({ id, type: "point", p: { x, y } });

function load(...entities: Entity[]) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "batch", commands: entities.map((entity) => ({ type: "add-entity", entity })) });
  return { doc, bus };
}
const found = (...entities: Entity[]) => scanForDuplicates(load(...entities).doc, { tolerance: 0.5 }).map((i) => [...i.entityIds].sort());

describe("scanForDuplicates", () => {
  it("matches stacked circles by centre and radius", () => {
    expect(found(circle("a", 0, 0, 5), circle("b", 0.4, 0, 5))).toEqual([["a", "b"]]);
    expect(found(circle("a", 0, 0, 5), circle("b", 0.6, 0, 5))).toEqual([]);
    expect(found(circle("a", 0, 0, 5), circle("b", 0, 0, 6))).toEqual([]);
  });

  it("matches lines that share a stretch, not ones that only share a direction or a corner", () => {
    expect(found(line("a", 0, 0, 10, 0), line("b", 15, 0, 5, 0))).toEqual([["a", "b"]]);
    expect(found(line("a", 0, 0, 10, 0), line("b", 20, 0, 30, 0))).toEqual([]);
    expect(found(line("a", 0, 0, 10, 0), line("b", 10, 0, 20, 0))).toEqual([]);
    expect(found(line("a", 0, 0, 10, 0), line("b", 0, 2, 10, 2))).toEqual([]);
    expect(found(line("a", 0, 0, 10, 0), line("b", 5, -5, 5, 5))).toEqual([]);
  });

  it("groups a chain of near matches into one finding", () => {
    expect(found(point("a", 0, 0), point("b", 0.4, 0), point("c", 0.8, 0), point("far", 9, 9))).toEqual([["a", "b", "c"]]);
  });

  it("never pairs the model with a sheet, nor an endless construction line with an edge", () => {
    expect(found(circle("a", 0, 0, 5), circle("b", 0, 0, 5, { space: "Sheet 1" }))).toEqual([]);
    expect(found(line("a", 0, 0, 10, 0), line("b", 0, 0, 10, 0, { space: "Sheet 1" }))).toEqual([]);
    expect(found(line("a", 0, 0, 10, 0), line("x", 0, 0, 1, 0, { infinite: true }))).toEqual([]);
  });
});

describe("fixing", () => {
  it("keeps the first copy", () => {
    const { doc, bus } = load(circle("a", 0, 0, 5), circle("b", 0, 0, 5), circle("c", 0, 0, 5));
    const [issue] = scanForDuplicates(doc);
    expect(duplicateIssueLabel(issue)).toBe("Duplicate circles");
    bus.execute({ type: "batch", commands: fixDuplicate(doc, issue) });
    expect(doc.all().map((e) => e.id)).toEqual([issue.entityIds[0]]);
  });

  it("a partial overlap becomes one line covering both", () => {
    const { doc, bus } = load(line("a", 0, 0, 10, 0, { color: "#ff0000" }), line("b", 5, 0, 20, 0), line("c", 2, 0, -5, 0));
    bus.execute({ type: "batch", commands: fixAllDuplicates(doc, scanForDuplicates(doc)) });
    const [kept, ...rest] = doc.all() as LineEntity[];
    expect(rest).toEqual([]);
    expect([kept.a.x, kept.b.x].sort((p, q) => p - q)).toEqual([-5, 20]);
  });

  it("leaves nothing for a second pass, and undoes in one step", () => {
    const drawn = [circle("c1", 0, 0, 5), circle("c2", 0.1, 0, 5), line("l1", 0, 0, 10, 0), line("l2", 4, 0, 14, 0), point("p1", 3, 3), point("p2", 3, 3)];
    const { doc, bus } = load(...drawn);
    const before = [...doc.all()].sort((a, b) => a.id.localeCompare(b.id));
    bus.execute({ type: "batch", commands: fixAllDuplicates(doc, scanForDuplicates(doc)) });
    expect(doc.all()).toHaveLength(3);
    expect(scanForDuplicates(doc)).toEqual([]);
    bus.undo();
    expect([...doc.all()].sort((a, b) => a.id.localeCompare(b.id))).toEqual(before);
  });
});
