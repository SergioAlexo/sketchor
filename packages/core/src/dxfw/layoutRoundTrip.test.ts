import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import type { BlockDefinition } from "../blocks/types";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import type { Entity, ViewportEntity } from "../entities";
import { newLayout, paperSpec, withSpace } from "../layouts/types";
import { newViewport } from "../layouts/viewport";
import { diffToCommands, parseCode, toCode } from "../sketchtext";
import { entitiesToDxf2018 } from "./index";

/**
 * Sheets must survive a save as DXF: which layouts exist and in what order, their paper, what is drawn on each, and
 * every viewport (window, scale, frozen layers, lock, clip). Paper entities must not leak into model space.
 */
const line = (id: string, x: number): Entity => ({ id, type: "line", a: { x, y: 0 }, b: { x: x + 10, y: 0 } });

function build(insUnits: number, scale: number) {
  const a = newLayout("Plan", paperSpec("A4", "landscape"));
  const b = { ...newLayout("Detail", paperSpec("A3", "portrait")), plotSettings: { scaleLineweights: false, plotStyle: "monochrome" as const, center: false, plotArea: "layout" as const } };
  const vp1: ViewportEntity = { ...newViewport({ x: 20, y: 30, w: 150, h: 100 }, { center: { x: 500, y: 250 }, scale: 0.02 }, { id: "vp1", space: "Plan" }), frozenLayers: ["WALLS"], locked: true, name: "VP1" };
  const vp2: ViewportEntity = { ...newViewport({ x: 10, y: 10, w: 100, h: 100 }, { center: { x: 0, y: 0 }, scale: 0.1 }, { id: "vp2", space: "Detail" }), clip: [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 60, y: 110 }] };
  const model = [{ ...line("m1", 0), layer: "WALLS" } as Entity, line("m2", 100)];
  const text = entitiesToDxf2018(model, {
    insUnits,
    scale,
    layouts: [
      { layout: a, entities: [vp1, withSpace(line("p1", 5), "Plan")] },
      { layout: b, entities: [vp2, withSpace(line("p2", 7), "Detail")] },
    ],
  });
  return { text, parsed: parseDxf(text) };
}

describe("DXF layouts and viewports round trip", () => {
  for (const [label, units, scale] of [["mm", 4, 1], ["inch", 1, 1 / 25.4]] as const) {
    it(`restores layouts, paper entities and viewports (${label})`, () => {
      const { parsed } = build(units, scale);
      expect(parsed.layouts.map((l) => l.name)).toEqual(["Plan", "Detail"]);
      expect(parsed.layouts[0].paper).toMatchObject({ size: "A4", orientation: "landscape" });
      expect(parsed.layouts[1].paper).toMatchObject({ size: "A3", orientation: "portrait" });
      expect(parsed.layouts[1].plotSettings.plotStyle).toBe("monochrome");
      // Model space holds only the model.
      expect(parsed.entities.map((e) => e.id).sort()).toEqual(["m1", "m2"]);
      const byLayout = (n: string) => parsed.paperEntities.filter((e) => (e as { space?: string }).space === n);
      expect(byLayout("Plan").map((e) => e.type).sort()).toEqual(["line", "viewport"]);
      expect(byLayout("Detail").map((e) => e.type).sort()).toEqual(["line", "viewport"]);
      const vp = parsed.paperEntities.find((e) => e.id === "vp1") as ViewportEntity;
      expect(vp.center.x).toBeCloseTo(95, 3);
      expect(vp.scale).toBeCloseTo(0.02, 6);
      expect(vp.viewCenter.x).toBeCloseTo(500, 3);
      expect(vp).toMatchObject({ locked: true, frozenLayers: ["WALLS"], name: "VP1" });
      const vp2 = parsed.paperEntities.find((e) => e.id === "vp2") as ViewportEntity;
      expect(vp2.clip).toHaveLength(3);
      // The clip polyline is the window, not a second drawing entity.
      expect(byLayout("Detail").filter((e) => e.type === "polyline")).toHaveLength(0);
    });
  }

  it("writes the structure other CAD expects", () => {
    const { text } = build(4, 1);
    expect(text).toContain("*Paper_Space0");
    expect((text.match(/\n0\nLAYOUT\n/g) ?? []).length).toBe(3); // Model + two sheets
    expect((text.match(/\n0\nVIEWPORT\n/g) ?? []).length).toBe(4); // overall + ours, per sheet
    expect(text).toMatch(/\n67\n1\n/);
  });

  it("a file with paper-space entities and no LAYOUT objects gets one layout", () => {
    const dxf = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n5\n21\n0\n0\nLINE\n67\n1\n8\n0\n10\n0\n20\n0\n11\n9\n21\n0\n0\nENDSEC\n0\nEOF\n";
    const p = parseDxf(dxf);
    expect(p.entities).toHaveLength(1);
    expect(p.layouts).toHaveLength(1);
    expect(p.paperEntities).toHaveLength(1);
  });

  it("returns no layouts for a model-only file", () => {
    const p = parseDxf(entitiesToDxf2018([line("a", 0)]));
    expect(p.layouts).toEqual([]);
    expect(p.paperEntities).toEqual([]);
  });
});

/**
 * Paper is measured in plot units (mm or inches) whatever the drawing is measured in. A centimetre, metre or foot
 * drawing that writes its sheet in drawing units opens with the border and title block 10x to 1000x off.
 */
describe("sheets of drawings in cm, m and ft", () => {
  const FILE_UNITS = [["cm", 5, 0.1, 1], ["m", 6, 0.001, 1], ["ft", 2, 1 / 304.8, 1 / 25.4]] as const;
  const block: BlockDefinition = { name: "TAG", basePoint: { x: 0, y: 0 }, entities: [{ id: "b1", type: "line", a: { x: 0, y: 0 }, b: { x: 20, y: 0 } }], attributeDefs: [], explodable: true, scaleUniformly: false };

  function sheet(insUnits: number, scale: number) {
    const layout = newLayout("Plan", paperSpec("A4", "landscape"));
    const vp = { ...newViewport({ x: 20, y: 30, w: 150, h: 100 }, { center: { x: 5000, y: 2500 }, scale: 0.02 }, { id: "vp1", space: "Plan" }) };
    const insert = { id: "i1", type: "insert", block: "TAG", insert: { x: 200, y: 40 }, scale: { x: 2, y: 2 }, rotation: 0, space: "Plan" } as unknown as Entity;
    const text = { id: "t1", type: "text", at: { x: 40, y: 15 }, text: "A", height: 3.5, rotation: 0, space: "Plan" } as Entity;
    return entitiesToDxf2018([line("m1", 1000)], { insUnits, scale, blocks: [block], layouts: [{ layout, entities: [vp, withSpace(line("p1", 5), "Plan"), insert, text] }] });
  }

  function expectSheet(text: string) {
    const parsed = parseDxf(text);
    const get = (type: Entity["type"]) => parsed.paperEntities.find((e) => e.type === type)!;
    const l = get("line") as Extract<Entity, { type: "line" }>;
    expect(l.a.x).toBeCloseTo(5, 3);
    expect(l.b.x).toBeCloseTo(15, 3);
    expect((get("text") as Extract<Entity, { type: "text" }>).height).toBeCloseTo(3.5, 3);
    const i = get("insert") as Extract<Entity, { type: "insert" }>;
    expect(i.insert.x).toBeCloseTo(200, 3);
    // 20 mm of block body at scale 2 is 40 mm on the sheet.
    const body = parsed.blocks.find((b) => b.name === "TAG")!.entities[0] as Extract<Entity, { type: "line" }>;
    expect((body.b.x - body.a.x) * i.scale.x).toBeCloseTo(40, 3);
    const vp = get("viewport") as ViewportEntity;
    expect(vp.center.x).toBeCloseTo(95, 2);
    expect(vp.width).toBeCloseTo(150, 2);
    expect(vp.viewCenter.x).toBeCloseTo(5000, 2);
    expect(vp.scale).toBeCloseTo(0.02, 6);
    const model = parsed.entities[0] as Extract<Entity, { type: "line" }>;
    expect(model.a.x).toBeCloseTo(1000, 3);
  }

  for (const [label, insUnits, scale, paperPerMm] of FILE_UNITS) {
    it(`round-trips a sheet in a ${label} drawing`, () => {
      expectSheet(sheet(insUnits, scale));
    });

    it(`writes a ${label} drawing's sheet in plot units, as other CAD reads it`, () => {
      const text = sheet(insUnits, scale);
      const record = text.split(/\n0\n(?=[A-Z])/).find((r) => r.startsWith("LINE\n") && r.includes("\n67\n1\n"))!;
      const x = Number(/\n10\n([^\n]+)/.exec(record)![1]);
      expect(x).toBeCloseTo(5 * paperPerMm, 4);
      // Without the Sketchor record (another program's file) the sheet still measures right.
      expectSheet(text.replace("SKETCHOR_DATA", "OTHER_DATA"));
    });
  }

  it("still reads a file from the older writer, whose sheet was in drawing units", () => {
    // That writer's output: a millimetre-numbered sheet declared as centimetres, with no plot-unit marker.
    const mm = sheet(4, 1);
    const legacy = mm.replace(/\$INSUNITS\n70\n *4\n/, "$INSUNITS\n70\n5\n").replace('"paperUnits":"plot",', "");
    expect(legacy).not.toBe(mm);
    const l = parseDxf(legacy).paperEntities.find((e) => e.type === "line") as Extract<Entity, { type: "line" }>;
    expect(l.a.x).toBeCloseTo(50, 3);
  });
});

/** L-07: a window another program turned cannot be drawn turned here; it must say so, show the right place, and be handed back turned. */
describe("a viewport with a view twist", () => {
  const vp = (over: Partial<ViewportEntity> = {}): ViewportEntity => ({ ...newViewport({ x: 20, y: 30, w: 150, h: 100 }, { center: { x: 500, y: 250 }, scale: 0.02 }, { id: "vp1", space: "S" }), ...over });
  const write = (e: ViewportEntity, insUnits = 4, scale = 1) => entitiesToDxf2018([line("m", 0)], { insUnits, scale, layouts: [{ layout: newLayout("S"), entities: [e] }] });
  const read = (text: string) => {
    const r = parseDxf(text);
    return { r, vp: r.paperEntities.find((e): e is ViewportEntity => e.type === "viewport")! };
  };

  for (const [insUnits, scale] of [[4, 1], [1, 1 / 25.4]]) {
    it(`keeps the angle and the model point it shows, and warns (unit ${insUnits})`, () => {
      const { r, vp: back } = read(write(vp({ twist: Math.PI / 6 }), insUnits, scale));
      expect(back.twist).toBeCloseTo(Math.PI / 6, 6);
      expect(back.viewCenter.x).toBeCloseTo(500, 3);
      expect(back.viewCenter.y).toBeCloseTo(250, 3);
      expect(back.scale).toBeCloseTo(0.02, 8);
      expect(r.warnings.filter((w) => w.includes("turned by 30 degrees"))).toHaveLength(1);
    });
  }

  it("a quarter turn: group 12 is in the turned axes, measured from the target", () => {
    // Model (500, 250) seen with the view turned +90 degrees lies at (-250, 500) of the view.
    const text = write(vp({ twist: Math.PI / 2 }));
    expect(text).toContain("\n12\n-250.0\n22\n500.0\n");
    const moved = text.replace("\n12\n-250.0\n22\n500.0\n", "\n12\n0.0\n22\n0.0\n").replace(/\n17\n0\.0\n27\n0\.0\n(?=37\n0\.0\n42\n50\.0\n43\n0\.0\n44\n0\.0\n45\n5000)/, "\n17\n500.0\n27\n250.0\n");
    expect(read(moved).vp.viewCenter).toMatchObject({ x: 500, y: 250 });
  });

  it("an edit in the code panel keeps the angle", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "batch", commands: [{ type: "add-layout", layout: newLayout("S") }, { type: "add-entity", entity: vp({ name: "V1", twist: 0.5 }) }] });
    const code = toCode(doc);
    expect(code).toContain("150");
    const commands = diffToCommands(doc, parseCode(code.replace("150", "160")).entities);
    bus.execute({ type: "batch", commands });
    expect(doc.get("vp1")).toMatchObject({ width: 160, twist: 0.5 });
  });

  it("an ordinary viewport neither warns nor gains a twist; a side view warns", () => {
    const text = write(vp());
    const plain = read(text);
    expect(plain.vp).not.toHaveProperty("twist");
    expect(plain.r.warnings).toEqual([]);
    const side = read(text.replace(/\n16\n0\.0\n26\n0\.0\n36\n1\.0\n/g, "\n16\n0.0\n26\n-1.0\n36\n0.0\n"));
    expect(side.r.warnings.some((w) => w.includes("from the side"))).toBe(true);
  });
});
