import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { Entity } from "../entities";
import { paramEnv } from "../expr";
import { importCommands } from "../importDocument";
import { readSketchorFile, writeSketchorFile } from "../sketchorFile";
import { blockEditDocument } from "../blocks/edit";
import { FEATURE_MESSAGES, featureList, findRegion, lengthInput, modelList, nextFeatureName, PartPlanner, regionRef, regionsBySketch, regionsInput, sketchList, sketchShapes, type FeaturePlan, type FeatureRecord, type FeatureValue, type PartInput, type RegionSearch, type SketchPlan, type SketchRecord } from "./features";
import type { SketchPiece } from "./extrude";
import { xOf, yOf, frameOfPlane, MAIN_FRAMES, PLANE_MESSAGES, ontoPlane, offPlane, type PartTopology } from "./planes";
import { splitLosses } from "./ops";
import { setOpenSketch, sketchIdOf } from "./sketchOf";
import { modelEntities } from "../layouts/types";
import { profileRegions, type ProfileRegion } from "./profile";

/**
 * Saved parts are rebuilt from these records alone. A region found again in the wrong place, a key that stays the same when the
 * part changed, or an unknown feature skipped over all give a part that looks right and is not.
 */

const box = (id: string, x: number, y: number, w: number, h: number): Entity => ({ id, type: "polyline", closed: true, points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
/** What the script gets as its regions. */
const pieces = (p: FeaturePlan): SketchPiece[] => p.values!.regions as SketchPiece[];
const circle = (id: string, x: number, y: number, radius: number): Entity => ({ id, type: "circle", center: { x, y }, radius });
const extrude = (id: string, inputs: Record<string, FeatureValue> = {}, more: Partial<FeatureRecord> = {}): FeatureRecord => ({ name: `Extrude ${id}`, id, order: 0, type: "extrude", inputs: { regions: "all", depth: 10, ...inputs }, ...more });

function drawing(entities: Entity[], features: FeatureRecord[] = []): { doc: SketchDocument; bus: CommandBus } {
  const doc = new SketchDocument();
  for (const e of entities) doc._put(e);
  const bus = new CommandBus(doc);
  for (const feature of features) bus.execute({ type: "add-feature", feature });
  return { doc, bus };
}
const inputOf = (doc: SketchDocument): PartInput => ({ entities: sketchShapes(doc), sketches: sketchList(doc), features: featureList(doc), env: paramEnv(doc.records("params")) });
function planAll(input: PartInput, rollback: string | null = null, regionsOf?: RegionSearch, part: PartTopology | null = null): (FeaturePlan | SketchPlan)[] {
  const planner = new PartPlanner(input, rollback, regionsOf);
  return planner.items.map(() => planner.next(() => part)!);
}
const featuresOf = (plans: (FeaturePlan | SketchPlan)[]): FeaturePlan[] => plans.filter((p): p is FeaturePlan => p.kind === "feature");
const planPart = (input: PartInput, rollback: string | null = null, regionsOf?: RegionSearch): FeaturePlan[] => featuresOf(planAll(input, rollback, regionsOf));
const plan = (doc: SketchDocument, rollback: string | null = null) => planPart(inputOf(doc), rollback);
const names = (doc: SketchDocument): string[] => featureList(doc).map((f) => f.id);
const plate = [box("P", 0, 0, 40, 20), circle("C", 10, 10, 5)];
const at = (regions: ProfileRegion[], x: number): ProfileRegion => [...regions].sort((a, b) => Math.abs(a.inside.x - x) - Math.abs(b.inside.x - x))[0];

describe("feature commands", () => {
  it("keep the order that was asked for, and undo it in one step", () => {
    const { doc, bus } = drawing(plate, [extrude("a"), extrude("b"), extrude("c")]);
    bus.execute({ type: "add-feature", feature: extrude("d"), index: 2 });
    expect(names(doc)).toEqual(["a", "d", "b", "c"]);
    bus.execute({ type: "reorder-features", ids: ["s1", "c", "a"] });
    expect(names(doc)).toEqual(["c", "a", "d", "b"]);
    bus.undo();
    bus.undo();
    expect(names(doc)).toEqual(["a", "b", "c"]);
  });

  it("refuse a name or id that is taken, and change only the inputs named", () => {
    const { doc, bus } = drawing(plate, [extrude("a", { flip: true })]);
    bus.execute({ type: "add-feature", feature: extrude("a", {}, { name: "Other" }) });
    bus.execute({ type: "add-feature", feature: extrude("b", {}, { name: "Extrude a" }) });
    expect(names(doc)).toEqual(["a"]);
    bus.execute({ type: "update-feature", name: "Extrude a", changes: { inputs: { depth: 5, flip: null }, suppressed: true } });
    expect(doc.getRecord("features", "Extrude a")).toMatchObject({ inputs: { regions: "all", depth: 5 }, suppressed: true });
    expect((doc.getRecord("features", "Extrude a") as FeatureRecord).inputs).not.toHaveProperty("flip");
  });

  it("name the next one after the highest number", () => {
    const { doc } = drawing(plate, [extrude("1"), extrude("7")]);
    expect(nextFeatureName(doc, "Extrude")).toBe("Extrude 8");
  });

  it("follow a renamed variable, in features this version does not know too", () => {
    const { doc, bus } = drawing(plate, [extrude("a", { depth: { expr: "2*height + 1 mm" } }), extrude("b", { radius: { expr: "height" }, note: "height" }, { type: "fillet" })]);
    bus.execute({ type: "put-param", name: "height", expression: "4" });
    bus.execute({ type: "rename-table-record", table: "params", from: "height", to: "h" });
    expect(featureList(doc).map((f) => f.inputs)).toMatchObject([{ depth: { expr: "2*h + 1 mm" } }, { radius: { expr: "h" }, note: "height" }]);
    expect(plan(doc)[0].values!.depth).toBe(9);
    bus.undo();
    expect(featureList(doc)[0].inputs.depth).toEqual({ expr: "2*height + 1 mm" });
  });
});

describe("findRegion", () => {
  const before = profileRegions(plate)!;
  const plateRegion = before.find((r) => r.holes.length === 1)!;

  it("finds the region after a hole was added, a side moved, or all of it moved", () => {
    const ref = regionRef(plateRegion);
    for (const now of [
      [...plate, circle("D", 30, 10, 3)],
      [box("P", 0, 0, 90, 20), plate[1]],
      [box("P", 500, 300, 40, 20), circle("C", 510, 310, 5)],
    ]) {
      const found = findRegion(profileRegions(now)!, ref);
      expect(found?.loops.flat().map((c) => c.name)).toContain("P.0");
      expect(found?.holes.length).toBeGreaterThan(0);
    }
  });

  it("does not take a neighbour: not by position alone, and not when two fit equally well", () => {
    expect(findRegion(profileRegions([box("Q", 0, 0, 40, 20)])!, regionRef(plateRegion))).toBeNull();
    const two = [circle("A", 0, 0, 10), circle("B", 12, 0, 10)];
    const left = at(profileRegions(two)!, -5);
    const moved = profileRegions([circle("A", 500, 0, 10), circle("B", 512, 0, 10)])!;
    expect(moved).toHaveLength(3);
    expect(findRegion(moved, regionRef(left))).toBeNull();
  });

  it("saves the usual choice as 'all' and any other one region by region", () => {
    const all = [...regionsBySketch([...plate, { ...box("Q", 0, 0, 5, 5), sketch: "s2" } as Entity]).values()].flatMap((r) => r ?? []);
    const [outer, hole, other] = [all.find((r) => r.holes.length === 1)!, all.find((r) => r.loops[0][0].name === "C")!, all.find((r) => r.sketch === "s2")!];
    expect(regionsInput(all, [outer])).toBe("all");
    expect(regionsInput(all, [other])).toEqual({ sketch: "s2" });
    expect(regionsInput(all, [outer, other])).toHaveLength(2);
    expect(regionsInput(all, [hole])).toEqual([{ curves: ["C"], at: expect.anything() }]);
  });
});

describe("planPart", () => {
  it("gives the same key for the same part, and a new one from the changed feature on", () => {
    const { doc, bus } = drawing(plate, [extrude("a"), extrude("b"), extrude("c")]);
    const keys = (): (string | undefined)[] => plan(doc).map((p) => p.key);
    const first = keys();
    expect(new Set(first).size).toBe(3);
    bus.execute({ type: "add-entity", entity: { id: "T", type: "text", at: { x: 0, y: 50 }, text: "note", height: 3, rotation: 0 } as Entity });
    bus.execute({ type: "rename-table-record", table: "features", from: "Extrude a", to: "Base" });
    expect(keys()).toEqual(first);
    bus.execute({ type: "update-feature", name: "Extrude b", changes: { inputs: { depth: 11 } } });
    expect(keys().map((k, i) => k === first[i])).toEqual([true, false, false]);
    bus.undo();
    expect(keys()).toEqual(first);
    bus.execute({ type: "update-entity", entity: circle("C", 10, 10, 6) });
    expect(keys().some((k, i) => k === first[i])).toBe(false);
  });

  it("stops at the rollback bar, skips what is suppressed, and goes on after a failure", () => {
    const { doc } = drawing(plate, [extrude("a"), extrude("b", {}, { suppressed: true }), extrude("c", { depth: { expr: "gone" } }), extrude("d"), extrude("e")]);
    expect(plan(doc, "e").map((p) => p.status)).toEqual(["built", "suppressed", "failed", "built", "waiting"]);
    expect(plan(doc, "a").map((p) => p.status)).toEqual(Array(5).fill("waiting"));
  });

  it("builds nothing after a feature it does not know, or an extrude with an input it does not know", () => {
    for (const strange of [extrude("b", {}, { type: "fillet" }), extrude("b", { draft: 3 }), extrude("b", { result: "scoop" })]) {
      const { doc } = drawing(plate, [extrude("a"), strange, extrude("c")]);
      expect(plan(doc).map((p) => p.status)).toEqual(["built", "unsupported", "waiting"]);
    }
  });

  it("says why a feature cannot be built", () => {
    const error = (entities: Entity[], inputs: Record<string, FeatureValue>): string | undefined => plan(drawing(entities, [extrude("a", inputs)]).doc)[0].error;
    expect(error([], {})).toBe(FEATURE_MESSAGES.nothingClosed);
    expect(error(plate, { regions: [{ curves: ["gone"], at: { x: 1, y: 1 } }] })).toBe(FEATURE_MESSAGES.regionGone);
    expect(error(plate, { depth: { expr: "missing" } })).toMatch(/missing/);
  });

  it("does not choke on records from a damaged file", () => {
    const doc = new SketchDocument();
    for (const e of plate) doc._put(e);
    const bad: Record<string, unknown>[] = [
      { name: "1" },
      { name: "2", id: "x", type: "extrude", inputs: null },
      { name: "3", id: "y", type: "extrude", inputs: { regions: [null, { curves: 1 }], depth: 5 } },
      { name: "4", id: "z", type: "extrude", inputs: { regions: "all", depth: "5" } },
      { name: "5", id: "ok", type: "extrude", order: "no", inputs: { regions: "all", depth: 5 } },
      { name: "6", id: "ok", type: "extrude", inputs: { regions: "all", depth: 5 } },
    ];
    for (const r of bad) doc._putRecord("features", r as never);
    expect(plan(doc).map((p) => p.status)).toEqual(["failed", "failed", "failed", "failed", "built", "failed"]);
  });

  it("leaves out what is drawn on a sheet", () => {
    const { doc } = drawing([...plate, { ...box("S", 0, 0, 200, 200), space: "Sheet" } as Entity]);
    expect(sketchShapes(doc).map((e) => e.id)).toEqual(["P", "C"]);
  });
});

describe("sketches", () => {
  const second = (plane: SketchRecord["plane"] = { on: "xz" }, more: Partial<SketchRecord> = {}): SketchRecord => ({ name: "Sketch 2", id: "s2", order: 0, plane, ...more });
  const inSecond = (e: Entity): Entity => ({ ...e, sketch: "s2" }) as Entity;
  const order = (doc: SketchDocument): string[] => modelList(doc).map((i) => i.id);

  it("extrude square to their own plane, wherever it is", () => {
    const { doc, bus } = drawing([...plate, inSecond(box("Q", 0, 0, 5, 5))]);
    bus.execute({ type: "put-param", name: "gap", expression: "4" });
    bus.execute({ type: "add-sketch", sketch: second({ on: "xz", offset: { expr: "gap*2" } }) });
    bus.execute({ type: "add-feature", feature: extrude("a") });
    bus.execute({ type: "add-feature", feature: extrude("b", { regions: { sketch: "s2" } }) });
    const [a, b] = plan(doc);
    expect(pieces(a)[0].frame).toEqual(MAIN_FRAMES.xy);
    // In front of the XZ plane is -Y.
    expect(pieces(b)[0].frame).toEqual([0, -8, 0, 1, 0, 0, 0, -1, 0]);
    expect(pieces(b)[0].groups.flat(3).map((c) => c.name)).toEqual(["Q.0", "Q.1", "Q.2", "Q.3"]);
    bus.execute({ type: "rename-table-record", table: "params", from: "gap", to: "g" });
    expect(sketchList(doc)[1].plane!.offset).toEqual({ expr: "g*2" });
  });

  it("never stand below what is made from them", () => {
    const { doc, bus } = drawing([...plate, inSecond(box("Q", 0, 0, 5, 5))]);
    bus.execute({ type: "add-sketch", sketch: second() });
    bus.execute({ type: "add-feature", feature: extrude("b", { regions: { sketch: "s2" } }) });
    expect(order(doc)).toEqual(["s1", "s2", "b"]);
    bus.execute({ type: "reorder-features", ids: ["s1", "b", "s2"] });
    bus.execute({ type: "add-feature", feature: extrude("c", { regions: { sketch: "s2" } }), index: 1 });
    expect(order(doc)).toEqual(["s1", "s2", "b"]);
    bus.execute({ type: "reorder-features", ids: ["s2", "b", "s1"] });
    expect(order(doc)).toEqual(["s2", "b", "s1"]);
    // A sketch on a face of the part cannot go above the feature that made the face.
    bus.execute({ type: "update-sketch", name: "Sketch 1", changes: { plane: { on: { face: "b/end", at: [0, 0, 0] } } } });
    bus.execute({ type: "reorder-features", ids: ["s1"] });
    expect(order(doc)).toEqual(["s2", "b", "s1"]);
  });

  it("on a face follow the part, and say so when the face is gone", () => {
    const { doc, bus } = drawing([...plate, inSecond(box("Q", 0, 0, 5, 5))], [extrude("a")]);
    bus.execute({ type: "add-sketch", sketch: second({ on: { face: "a/end", at: [5, 5, 10] } }) });
    bus.execute({ type: "add-feature", feature: extrude("b", { regions: { sketch: "s2" } }) });
    const part = (...faces: PartTopology["faces"]): PartTopology => ({ faces, vertices: [], distance: (i, at) => Math.abs(at[0] - i * 30) });
    const on = (p: PartTopology | null) => planAll(inputOf(doc), null, undefined, p);
    expect((on(part({ names: ["a/end"], plane: [3, 4, 10, 0, 0, 1] }))[2] as SketchPlan).frame).toEqual([0, 0, 10, 1, 0, 0, 0, 0, 1]);
    const gone = on(part({ names: ["a/start"], plane: [0, 0, 0, 0, 0, -1] }));
    expect([gone[2].error, gone[3].error]).toEqual([PLANE_MESSAGES.faceGone, FEATURE_MESSAGES.sketchFailed]);
    // Split in two: the piece with the saved point on it, and none when both are as near.
    const top = (z: number) => ({ names: ["a/end"], plane: [0, 0, z, 0, 0, 1] });
    expect((on(part(top(1), top(2)))[2] as SketchPlan).frame![2]).toBe(1);
    expect(planAll(inputOf(doc), null, undefined, { ...part(top(1), top(2)), distance: () => 3 })[2].error).toBe(PLANE_MESSAGES.faceUnclear);
    expect(on(part({ names: ["a/end"], plane: null }))[2].error).toBe(PLANE_MESSAGES.faceCurved);
  });

  it("new shapes go into the open one, pasted and plugin-made ones too", () => {
    const { doc, bus } = drawing(plate);
    bus.execute({ type: "add-sketch", sketch: second() });
    setOpenSketch(doc, "s2");
    bus.execute({ type: "batch", commands: [{ type: "add-entity", entity: circle("N", 0, 0, 1) }] });
    bus.execute({ type: "add-entity", entity: { ...circle("S", 0, 0, 1), space: "Sheet" } as Entity });
    expect([sketchIdOf(doc.get("N")!), sketchIdOf(doc.get("S")!), sketchIdOf(doc.get("P")!)]).toEqual(["s2", "s1", "s1"]);
    expect(modelEntities(doc).map((e) => e.id)).toEqual(["N"]);
  });

  it("take shapes from one another, and what was built from them follows", () => {
    const { doc, bus } = drawing([...plate, circle("D", 100, 0, 4)], [extrude("a")]);
    bus.execute({ type: "add-sketch", sketch: second(), index: 1 });
    const before = doc.toJSON();
    bus.execute({ type: "move-to-sketch", ids: ["D"], sketch: "s2" });
    expect(sketchIdOf(doc.get("D")!)).toBe("s2");
    expect(pieces(plan(doc)[0]).map((p) => p.frame)).toEqual([MAIN_FRAMES.xy, MAIN_FRAMES.xz]);
    bus.undo();
    expect(doc.toJSON()).toEqual(before);
  });

  it("refuse shapes that a feature above them is made from", () => {
    const { doc, bus } = drawing(plate, [extrude("a")]);
    bus.execute({ type: "add-sketch", sketch: second() });
    bus.execute({ type: "move-to-sketch", ids: ["C"], sketch: "s2" });
    expect(sketchIdOf(doc.get("C")!)).toBe("s1");
  });

  it("list what a move would cut in two, take along what it would not, and undo in one step", () => {
    const { doc, bus } = drawing([...plate, circle("D", 100, 0, 4)]);
    bus.execute({ type: "add-constraint", constraint: { id: "k1", type: "equal", a: "C", b: "D" } });
    bus.execute({ type: "add-constraint", constraint: { id: "k2", type: "radius", entityId: "D", value: 4 } });
    bus.execute({ type: "group-entities", groupId: "g", ids: ["C", "D"] });
    bus.execute({ type: "add-entity", entity: { id: "dim", type: "dimension", kind: "radial", target: "D", defPoints: [{ x: 100, y: 0 }, { x: 104, y: 0 }], textPoint: { x: 110, y: 5 } } as unknown as Entity });
    bus.execute({ type: "add-sketch", sketch: second() });
    expect(splitLosses(doc, ["D", "dim"])).toEqual({ constraints: ["k1"], dimensions: [], groups: ["g"] });
    const before = doc.toJSON();
    bus.execute({ type: "move-to-sketch", ids: ["D"], sketch: "s2" });
    expect(doc.constraints().map((k) => k.id)).toEqual(["k2"]);
    expect(doc.groups()).toEqual([]);
    expect(sketchIdOf(doc.get("dim")!)).toBe("s2");
    bus.undo();
    const sorted = (j: ReturnType<SketchDocument["toJSON"]>) => ({ ...j, entities: [...j.entities].sort((a, b) => a.id.localeCompare(b.id)), constraints: [...(j.constraints ?? [])].sort((a, b) => a.id.localeCompare(b.id)) });
    expect(sorted(doc.toJSON())).toEqual(sorted(before));
  });

  it("merge only on one plane, and are deleted with what is in them", () => {
    const { doc, bus } = drawing([...plate, inSecond(circle("Q", 0, 0, 5))]);
    bus.execute({ type: "add-sketch", sketch: second() });
    bus.execute({ type: "merge-sketches", from: "Sketch 2", into: "Sketch 1" });
    expect(order(doc)).toEqual(["s1", "s2"]);
    bus.execute({ type: "update-sketch", name: "Sketch 2", changes: { plane: { on: "xy", offset: 0 } } });
    bus.execute({ type: "merge-sketches", from: "Sketch 2", into: "Sketch 1" });
    expect([order(doc), sketchIdOf(doc.get("Q")!)]).toEqual([["s1"], "s1"]);
    bus.undo();
    bus.execute({ type: "delete-sketch", name: "Sketch 2" });
    expect([order(doc), doc.get("Q")]).toEqual([["s1"], undefined]);
    bus.execute({ type: "delete-sketch", name: "Sketch 1" });
    expect(doc.all()).toHaveLength(2);
  });

  it("keep shapes of a sketch the file lost", () => {
    const { doc } = drawing([inSecond(circle("Q", 0, 0, 5))]);
    expect(sketchIdOf(SketchDocument.fromJSON(doc.toJSON()).get("Q")!)).toBe("s1");
  });
});

describe("planes", () => {
  it("take points there and back, and stand upright on walls", () => {
    const frame = frameOfPlane([0, 0, 7], [0, 1, 1]);
    const p = offPlane(frame, { x: 3, y: -2 }, 5);
    expect(ontoPlane(frame, p)).toEqual({ x: expect.closeTo(3), y: expect.closeTo(-2), height: expect.closeTo(5) });
    expect(frame.slice(3, 6)).toEqual([1, 0, 0]);
    for (const wall of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [1, 2, 0.5]] as [number, number, number][]) {
      const at = frameOfPlane([9, 1, 1], wall);
      expect(yOf(at)[2], `${wall}`).toBeGreaterThan(0.8);
      expect(xOf(at)[2], `${wall}`).toBeCloseTo(0);
    }
    // The same as the main planes where they agree.
    expect(frameOfPlane([9, 1, 1], [1, 0, 0])).toEqual([9, ...MAIN_FRAMES.yz.slice(1)]);
    expect(frameOfPlane([0, 0, 0], [0, -1, 0]).slice(3)).toEqual(MAIN_FRAMES.xz.slice(3));
  });

  it("tilt about their own axes, after the offset", () => {
    const { doc, bus } = drawing(plate);
    bus.execute({ type: "update-sketch", name: "Sketch 1", changes: { plane: { on: "xy", offset: 10, tiltX: 90 } } });
    const [sketch] = planAll(inputOf(doc)) as SketchPlan[];
    expect(sketch.frame).toEqual([0, 0, 10, 1, 0, 0, 0, -1, expect.closeTo(0)]);
  });
});

describe("lengthInput", () => {
  const env = new Map([["h", 4]]);
  it("keeps variables and units as typed, and turns a bare number into mm", () => {
    expect(lengthInput("2", env, 25.4)).toEqual({ ok: true, value: 50.8, mm: 50.8 });
    expect(lengthInput(" h*2 ", env, 25.4)).toEqual({ ok: true, value: { expr: "h*2" }, mm: 8 });
    expect(lengthInput("1 in", env)).toMatchObject({ value: { expr: "1 in" } });
    expect(lengthInput("nope", env).ok).toBe(false);
  });
});

describe("files", () => {
  const { doc } = drawing(plate, [extrude("a", { depth: { expr: "7 mm" } }), extrude("b", { regions: [regionRef(profileRegions(plate)![0])] })]);

  it("a .sketchor file brings the features back, and is version 4 only because of them", () => {
    const text = writeSketchorFile(doc);
    expect(JSON.parse(text).version).toBe(4);
    expect(JSON.parse(writeSketchorFile(drawing(plate).doc)).version).toBe(3);
    const read = readSketchorFile(text);
    if ("error" in read) throw new Error(read.error);
    expect(read.warnings).toEqual([]);
    expect(plan(read.doc)).toEqual(plan(doc));
  });

  it("a DXF keeps them in its Sketchor data", () => {
    const r = parseDxf(entitiesToDxf2018(doc.all(), { insUnits: 4, features: doc.records("features"), sketches: doc.records("sketches") }));
    const back = new SketchDocument();
    const bus = new CommandBus(back);
    bus.execute({ type: "batch", commands: importCommands(back, r.entities, true, r.blocks, r.textStyles, { features: r.features, sketches: r.sketches }).commands });
    expect(back.records("features")).toEqual(doc.records("features"));
    expect(plan(back).map((p) => p.status)).toEqual(["built", "built"]);
    // Opening another file in the same tab takes them away.
    bus.execute({ type: "batch", commands: importCommands(back, [], true).commands });
    expect(back.records("features")).toEqual([]);
  });

  it("a block being edited has no part of its own", () => {
    const copy = SketchDocument.fromJSON(doc.toJSON());
    copy._putRecord("blocks", { name: "B", basePoint: { x: 0, y: 0 }, entities: [], attributeDefs: [], explodable: true, scaleUniformly: false });
    expect(blockEditDocument(copy, "B")!.records("features")).toEqual([]);
  });
});
