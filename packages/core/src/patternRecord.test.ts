/**
 * SK-09: changing an array's count must not throw away the copies a drawing
 * already refers to, or leave strays behind.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import type { CircleEntity, Entity } from "./entities";
import { gridCells, pathPatternCopyCount, type PatternSpec } from "./pattern";
import { createPatternCommands, mirrorAxisLine, pathArrayCommands, patternOf, patternRecords, updatePatternCommands } from "./patternRecord";

const source: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 };
const grid = (columns: number, columnSpacing = 20, rows = 1): PatternSpec => ({ kind: "rectangular", columns, rows, columnSpacing, rowSpacing: 30 });

const build = (constrained = false) => {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "add-entity", entity: source });
  bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c"], grid(3), constrained) });
  const circles = () => doc.all().filter((e): e is CircleEntity => e.type === "circle");
  const centres = () => circles().map((e) => `${Math.round(e.center.x)},${Math.round(e.center.y)}`).sort();
  const change = (spec: PatternSpec) => bus.execute({ type: "batch", commands: updatePatternCommands(doc, "P1", spec) });
  return { doc, bus, circles, centres, change };
};

describe("editable patterns", () => {
  it("keeps copy ids while growing, shrinking and respacing, and undoes", () => {
    const { doc, bus, circles, centres, change } = build();
    const first = circles().map((e) => e.id);
    change(grid(4, 10, 2));
    expect(circles()).toHaveLength(8);
    expect(circles().map((e) => e.id)).toEqual(expect.arrayContaining(first));
    change(grid(2, 25));
    expect(centres()).toEqual(["0,0", "25,0"]);
    expect(circles()[1].id).toBe(first[1]);
    bus.undo();
    expect(circles()).toHaveLength(8);
    bus.undo();
    expect(centres()).toEqual(["0,0", "20,0", "40,0"]);
    expect(patternOf(doc, first[2])?.name).toBe("P1");
  });

  it("follows the original, and leaves a deleted copy deleted", () => {
    const { doc, bus, circles, centres, change } = build();
    bus.execute({ type: "delete-entities", ids: [circles()[1].id] });
    bus.execute({ type: "update-entity", entity: { ...source, center: { x: 1, y: 2 }, radius: 8 } as Entity });
    expect(centres()).toEqual(["1,2", "41,2"]);
    expect(circles().every((e) => e.radius === 8)).toBe(true);
    change(grid(4));
    expect(centres()).toEqual(["1,2", "41,2", "61,2"]);
    expect(patternRecords(doc)[0].copies).toHaveLength(3);
  });

  it("re-ties a constrained pattern to its new spacing without conflicts", () => {
    const { bus, centres, change } = build(true);
    change(grid(3, 50));
    expect(centres()).toEqual(["0,0", "100,0", "50,0"]);
    expect(bus.lastSolve?.conflicts).toEqual([]);
    bus.execute({ type: "update-entity", entity: { ...source, center: { x: 0, y: 7 } } as Entity });
    expect(centres()).toEqual(["0,7", "100,7", "50,7"]);
  });

  it("survives a DXF round trip", () => {
    const { doc } = build();
    const back = parseDxf(entitiesToDxf2018(doc.all(), { patterns: doc.records("patterns") }));
    expect(back.patterns).toEqual(patternRecords(doc));
  });
});

describe("grid spacing modes", () => {
  it("spreads over a total size and centres on the original", () => {
    const at = (spec: Partial<Extract<PatternSpec, { kind: "rectangular" }>>) =>
      gridCells({ kind: "rectangular", columns: 5, rows: 1, columnSpacing: 40, rowSpacing: 0, ...spec }).map((c) => c.dx);
    expect(at({})).toEqual([40, 80, 120, 160]);
    expect(at({ extent: true })).toEqual([10, 20, 30, 40]);
    expect(at({ centred: true })).toEqual([40, -40, 80, -80]);
    expect(at({ centred: true, extent: true })).toEqual([10, -10, 20, -20]);
    expect(at({ columns: 1, extent: true })).toEqual([]);
  });

  it("ties a centred constrained grid without conflicts", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: source });
    bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c"], { kind: "rectangular", columns: 3, rows: 1, columnSpacing: 20, rowSpacing: 0, centred: true }, true) });
    expect(bus.lastSolve?.conflicts).toEqual([]);
    expect(doc.all().map((e) => Math.round((e as CircleEntity).center.x)).sort((a, b) => a - b)).toEqual([-20, 0, 20]);
  });
});

describe("editable path arrays", () => {
  const setup = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: { ...source, center: { x: 0, y: -20 } } as Entity });
    const path: Entity = { id: "p", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
    bus.execute({ type: "add-entity", entity: path });
    const spec = { kind: "path", path: "p", mode: "count", count: 3, spacing: 0, align: false } as const;
    bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c", "p"], spec) });
    const xs = () => doc.all().filter((e): e is CircleEntity => e.type === "circle" && e.id !== "c").map((e) => `${Math.round(e.center.x)},${Math.round(e.center.y)}`).sort();
    return { doc, bus, spec, xs, path };
  };

  it("records the originals without the path, and the copies follow the path and the original", () => {
    const { doc, bus, xs, path } = setup();
    expect(patternRecords(doc)[0].sources).toEqual(["c"]);
    expect(xs()).toEqual(["0,0", "100,0", "50,0"]);
    bus.execute({ type: "update-entity", entity: { ...path, b: { x: 0, y: 60 } } as Entity });
    expect(xs()).toEqual(["0,0", "0,30", "0,60"]);
    bus.undo();
    expect(xs()).toEqual(["0,0", "100,0", "50,0"]);
  });

  it("changes the count keeping ids; a deleted path leaves the copies alone", () => {
    const { doc, bus, spec, xs } = setup();
    const first = patternRecords(doc)[0].copies.map((c) => c.id);
    bus.execute({ type: "batch", commands: updatePatternCommands(doc, "P1", { ...spec, count: 5 }) });
    expect(xs()).toHaveLength(5);
    expect(patternRecords(doc)[0].copies.slice(0, 3).map((c) => c.id)).toEqual(first);
    bus.execute({ type: "delete-entities", ids: ["p"] });
    expect(updatePatternCommands(doc, "P1", { ...spec, count: 2 })).toEqual([]);
    expect(xs()).toHaveLength(5);
  });
});

describe("linked mirrors", () => {
  const setup = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const axis: Entity = { id: "axis", type: "line", a: { x: 10, y: 0 }, b: { x: 10, y: 50 } };
    bus.execute({ type: "add-entity", entity: source });
    bus.execute({ type: "add-entity", entity: axis });
    const line = mirrorAxisLine(doc, { x: 10, y: 50 }, { x: 10, y: 0 }, ["c"]);
    bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c"], { kind: "mirror", a: { x: 10, y: 50 }, b: { x: 10, y: 0 }, line }) });
    const copy = () => doc.all().find((e): e is CircleEntity => e.type === "circle" && e.id !== "c")!;
    return { doc, bus, axis, line, copy };
  };

  it("follows the original and the picked line, and undoes", () => {
    const { bus, axis, line, copy } = setup();
    expect(line).toBe("axis");
    expect(copy().center.x).toBeCloseTo(20, 9);
    bus.execute({ type: "update-entity", entity: { ...source, center: { x: 4, y: 0 } } as Entity });
    expect(copy().center.x).toBeCloseTo(16, 9);
    bus.execute({ type: "update-entity", entity: { ...axis, a: { x: 30, y: 0 }, b: { x: 30, y: 50 } } as Entity });
    expect(copy().center.x).toBeCloseTo(56, 9);
    bus.undo();
    expect(copy().center.x).toBeCloseTo(16, 9);
  });

  it("survives a DXF round trip", () => {
    const { doc } = setup();
    const back = parseDxf(entitiesToDxf2018(doc.all(), { patterns: doc.records("patterns") }));
    expect(back.patterns).toEqual(patternRecords(doc));
  });

  it("leaves the copy in place when the line is deleted", () => {
    const { bus, copy } = setup();
    bus.execute({ type: "delete-entities", ids: ["axis"] });
    bus.execute({ type: "update-entity", entity: { ...source, center: { x: -5, y: 0 } } as Entity });
    expect(copy().center.x).toBeCloseTo(20, 9);
  });
});

describe("a grid that follows a line", () => {
  it("lays columns along the line and turns with it", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const guide: Entity = { id: "g", type: "line", a: { x: 0, y: 0 }, b: { x: 0, y: 9 } };
    bus.execute({ type: "add-entity", entity: source });
    bus.execute({ type: "add-entity", entity: guide });
    bus.execute({ type: "batch", commands: createPatternCommands(doc, ["c", "g"], { ...grid(3), direction: "g" } as PatternSpec, true) });
    const ends = () => doc.all().filter((e): e is CircleEntity => e.type === "circle" && e.id !== "c").map((e) => `${Math.round(e.center.x)},${Math.round(e.center.y)}`).sort();
    expect(ends()).toEqual(["0,20", "0,40"]);
    expect(doc.constraints()).toEqual([]);
    bus.execute({ type: "update-entity", entity: { ...guide, b: { x: -9, y: 0 } } as Entity });
    expect(ends()).toEqual(["-20,0", "-40,0"]);
    bus.undo();
    expect(ends()).toEqual(["0,20", "0,40"]);
  });
});

describe("pathArrayCommands", () => {
  const setup = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: source });
    bus.execute({ type: "add-entity", entity: { id: "p", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } } });
    return { doc, bus };
  };
  const spec = { path: "p", mode: "count", count: 3, spacing: 0, align: true, replaceSource: true } as const;

  it("linked: records the array and never deletes the originals", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "batch", commands: pathArrayCommands(doc, ["c"], spec, true) });
    expect(doc.get("c")).toBeDefined();
    expect(patternRecords(doc)).toHaveLength(1);
    expect(patternRecords(doc)[0].spec).not.toHaveProperty("replaceSource");
  });
  it("not linked: plain copies, originals replaced when asked", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "batch", commands: pathArrayCommands(doc, ["c"], spec, false) });
    expect(doc.get("c")).toBeUndefined();
    expect(patternRecords(doc)).toHaveLength(0);
    expect(doc.all().filter((e) => e.type === "circle")).toHaveLength(3);
  });

  it("never stacks a copy on an original that already stands on the path", () => {
    // Two identical outlines on one spot are cut twice.
    const kept = { ...spec, replaceSource: false };
    for (const linked of [true, false]) {
      const { doc, bus } = setup();
      const circles = () => doc.all().flatMap((e) => (e.type === "circle" ? [e.center.x] : [])).sort((a, b) => a - b);
      expect(pathPatternCopyCount(doc, kept, [source])).toBe(2);
      bus.execute({ type: "batch", commands: pathArrayCommands(doc, ["c"], kept, linked) });
      expect(circles()).toEqual([0, 50, 100]);
      if (!linked) continue;
      bus.execute({ type: "batch", commands: updatePatternCommands(doc, "P1", { ...kept, kind: "path", count: 5 }) });
      expect(circles()).toEqual([0, 25, 50, 75, 100]);
    }
  });
});
