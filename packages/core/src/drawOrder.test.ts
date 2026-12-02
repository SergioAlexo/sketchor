import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { entitiesToDxf } from "./dxfExport";
import { entitiesToDxf2018 } from "./dxfw";
import { parseDxf } from "./dxf";
import { annotationDrawOrderCommands, drawOrderCommands, drawOrderOf, inDrawOrder, layerRuns, type DrawOrderMove } from "./drawOrder";
import type { Entity } from "./entities";
import "./kinds/builtin";
import { parseCode, diffToCommands, toCode } from "./sketchtext";
import { entitiesToSvgDocument } from "./svg";

/**
 * H-08: draw order decides what covers what. If a writer ignores it, a solid hatch exported over its outline or a
 * label buried under a fill is only noticed on the printed part; if a move renumbers the wrong entity, Ctrl+Z
 * cannot explain what happened.
 */
const line = (id: string, y: number, extra: Partial<Extract<Entity, { type: "line" }>> & { space?: string } = {}): Entity => ({ id, type: "line", a: { x: 0, y }, b: { x: 10, y }, ...extra });

function setup(...entities: Entity[]) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const entity of entities) bus.execute({ type: "add-entity", entity });
  const painted = () => inDrawOrder(doc.all()).map((e) => e.id);
  const run = (ids: string[], move: DrawOrderMove, ref?: string) => {
    const commands = drawOrderCommands(doc, ids, move, ref);
    for (const c of commands) bus.execute(c);
    return commands.length;
  };
  return { doc, bus, painted, run };
}

describe("draw order edits", () => {
  const four = () => setup(line("a", 0), line("b", 1), line("c", 2), line("d", 3));

  it("front and back move only the chosen entities, keeping their order among themselves", () => {
    const { doc, painted, run } = four();
    run(["c", "a"], "front");
    expect(painted()).toEqual(["b", "d", "a", "c"]);
    expect(doc.get("b")!.drawOrder).toBeUndefined();
    run(["d", "c"], "back");
    expect(painted()).toEqual(["d", "c", "b", "a"]);
  });

  it("above and under sit next to the reference, between it and its neighbours", () => {
    const { painted, run } = four();
    run(["d"], "front");
    run(["a"], "above", "d");
    expect(painted()).toEqual(["b", "c", "d", "a"]);
    run(["a"], "under", "d");
    expect(painted()).toEqual(["b", "c", "a", "d"]);
  });

  it("repeating a move adds no undo step, and one undo restores the previous order", () => {
    const { bus, painted, run } = four();
    expect(run(["a"], "front")).toBe(1);
    expect(run(["a"], "front")).toBe(0);
    bus.undo();
    expect(painted()).toEqual(["a", "b", "c", "d"]);
  });

  it("does nothing without a usable reference or with nothing else in the space", () => {
    const { run } = four();
    expect(run(["a"], "above")).toBe(0);
    expect(run(["a"], "above", "a")).toBe(0);
    expect(run(["a", "b", "c", "d"], "front")).toBe(0);
    expect(run(["missing"], "back")).toBe(0);
  });

  it("paper-space entities do not count as neighbours of model ones", () => {
    const { doc, run } = setup(line("a", 0), line("b", 1), line("p", 2, { space: "Layout1", drawOrder: 50 }));
    run(["a"], "front");
    expect(drawOrderOf(doc.get("a")!)).toBeLessThan(50);
  });

  it("many halvings between neighbours keep the order strict", () => {
    const { painted, run } = setup(line("r", 0), line("top", 1, { drawOrder: 1 }), line("x", 2), line("y", 3));
    for (let i = 0; i < 30; i++) run([i % 2 ? "x" : "y"], "above", "r");
    expect(painted().indexOf("x")).toBeGreaterThan(painted().indexOf("r"));
    expect(painted().indexOf("x")).toBeLessThan(painted().indexOf("top"));
  });

  it("text to front and hatch to back", () => {
    const text: Entity = { id: "t", type: "text", at: { x: 0, y: 0 }, text: "A", height: 3, rotation: 0 };
    const { doc, bus, painted } = setup(text, line("a", 0));
    for (const c of annotationDrawOrderCommands(doc, "textToFront", null)) bus.execute(c);
    expect(painted()).toEqual(["a", "t"]);
    expect(annotationDrawOrderCommands(doc, "hatchToBack", null)).toEqual([]);
  });
});

describe("writers paint in draw order", () => {
  const ordered = [line("over", 7, { drawOrder: 2 }), line("under", 3, { drawOrder: -1, layer: "B" }), line("mid", 5)];

  it("SVG splits a layer so another layer can sit between its parts", () => {
    const runs = layerRuns([line("a", 0, { layer: "A" }), line("b", 1, { layer: "B", drawOrder: 1 }), line("c", 2, { layer: "A", drawOrder: 2 })]);
    expect(runs.map((r) => r.layer)).toEqual(["A", "B", "A"]);
    const svg = entitiesToSvgDocument(ordered, { padding: 0 });
    const ys = [...svg.matchAll(/<line x1="[^"]*" y1="([^"]*)"/g)].map((m) => Number(m[1]));
    expect(ys).toEqual([4, 2, 0]);
  });

  it("DXF 2018 writes back to front and brings the numbers back", () => {
    const parsed = parseDxf(entitiesToDxf2018(ordered)).entities;
    expect(parsed.map((e) => e.id)).toEqual(["under", "mid", "over"]);
    expect(parsed.map(drawOrderOf)).toEqual([-1, 0, 2]);
  });

  it("DXF R12 writes back to front", () => {
    const parsed = parseDxf(entitiesToDxf(ordered)).entities;
    expect(parsed.map((e) => (e.type === "line" ? e.a.y : null))).toEqual([3, 5, 7]);
  });

  it("a sketch-code edit keeps the order", () => {
    const { doc, bus } = setup(line("a", 0, { name: "L1", drawOrder: 4 }));
    const code = toCode(doc).replace("10", "20");
    for (const c of diffToCommands(doc, parseCode(code).entities)) bus.execute(c);
    expect(doc.get("a")).toMatchObject({ drawOrder: 4 });
  });
});
