import { beforeAll, describe, expect, it } from "vitest";
import { FEATURE_MESSAGES, FIRST_SKETCH, PLANE_MESSAGES, type Entity, type FeatureRecord, type PartInput, type SketchRecord } from "@sketchor/core";
import { PartBuilder, type Engine } from "./solids";
import { testEngine } from "./testEngine";

/**
 * The part is rebuilt after every edit, from solids kept inside the engine. A kept solid used for the wrong feature shows a part
 * that is not the one in the file; one never released fills the engine's memory until it stops.
 */

type Counting = Omit<Engine, "ModelDescribe"> & { ModelCount(): number; ModelDescribe(id: number): { valid: boolean; box: number[]; volume: number; error?: string } };
let engine: Counting;
beforeAll(async () => {
  engine = await testEngine<Counting>();
}, 60_000);

const box = (id: string, x: number, w: number, h: number): Entity => ({ id, type: "polyline", closed: true, points: [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: h }, { x, y: h }] });
const only = (curves: string[], x: number, y: number) => [{ curves, at: { x, y } }];
const PLATE = ["P.0", "P.1", "P.2", "P.3"];
const BOSS = ["Q.0", "Q.1", "Q.2", "Q.3"];
const feature = (id: string, inputs: FeatureRecord["inputs"], more: Partial<FeatureRecord> = {}): FeatureRecord => ({ name: id, id, order: 0, type: "extrude", inputs, ...more });
/** A 40 x 20 plate, 5 thick, and a 10 x 10 boss beside it that stands 15 high. */
const input = (bossDepth = 15, more: FeatureRecord[] = []): PartInput => ({
  entities: [box("P", 0, 40, 20), box("Q", 40, 10, 10)],
  features: [feature("a", { regions: only(PLATE, 5, 15), depth: 5 }), feature("b", { regions: only(BOSS, 45, 5), depth: bossDepth }), ...more],
  sketches: [FIRST_SKETCH],
  env: new Map(),
});
const volume = (id: number): number => engine.ModelDescribe(id).volume;

describe("PartBuilder", () => {
  it("joins the features into one part, and builds only from the changed one on", async () => {
    const builder = new PartBuilder(engine);
    const built: string[] = [];
    const starting = (key: string): void => void built.push(key);
    const first = (await builder.build(input(), null, { starting }))!;
    expect(first.states).toEqual([{ id: "s1", status: "built" }, { id: "a", status: "built" }, { id: "b", status: "built" }]);
    expect(volume(first.solid!.id)).toBeCloseTo(4000 + 1500, 3);
    expect(built).toHaveLength(2);

    const taller = (await builder.build(input(20), null, { starting }))!;
    expect(volume(taller.solid!.id)).toBeCloseTo(4000 + 2000, 3);
    expect(built).toHaveLength(3);
    // Undo, and a look back with the rollback bar, build nothing.
    expect((await builder.build(input(), null, { starting }))!.solid).toEqual(first.solid);
    const rolledBack = (await builder.build(input(), "b", { starting }))!;
    expect(volume(rolledBack.solid!.id)).toBeCloseTo(4000, 3);
    expect(rolledBack.states[2].status).toBe("waiting");
    expect(built).toHaveLength(3);
  });

  it("goes on without a feature the engine refuses or that stopped it before", async () => {
    const refusing: Engine = { ...engineOf(), ModelExtrude: (spec) => (spec.name === "b" ? { id: 0, error: "no" } : engine.ModelExtrude(spec)) };
    const part = (await new PartBuilder(refusing).build(input(), null))!;
    expect(part.states[2]).toEqual({ id: "b", status: "failed", error: "The shape could not be built (no)." });
    expect(volume(part.solid!.id)).toBeCloseTo(4000, 3);

    const builder = new PartBuilder(engine);
    const keys: string[] = [];
    await builder.build(input(), null, { starting: (k) => keys.push(k) });
    const again = (await new PartBuilder(engine).build(input(), null, { broken: [keys[1]] }))!;
    expect(again.states[2].error).toBe(FEATURE_MESSAGES.engineStopped);
    expect(volume(again.solid!.id)).toBeCloseTo(4000, 3);
  });

  it("lets a crash through, so that the worker is started again", async () => {
    const crashing: Engine = {
      ...engineOf(),
      ModelCombine: () => {
        throw new WebAssembly.RuntimeError("unreachable");
      },
    };
    await expect(new PartBuilder(crashing).build(input(), null)).rejects.toThrow("unreachable");
  });

  it("stops between two features when a newer request waits, and keeps what it has", async () => {
    const builder = new PartBuilder(engine);
    let asked = 0;
    expect(await builder.build(input(), null, { overtaken: async () => ++asked === 2 })).toBeNull();
    expect(builder.count).toBe(1);
  });

  it("does not fill the engine with old solids", async () => {
    const builder = new PartBuilder(engine);
    const before = engine.ModelCount();
    for (let i = 1; i <= 60; i++) await builder.build(input(i), null);
    expect(builder.count).toBeLessThan(45);
    expect(engine.ModelCount() - before).toBe(builder.count);
  }, 30_000);

  it("builds on a face of the part, and follows the face when the part changes", async () => {
    const on = (x: number, face: string): SketchRecord => ({ name: "Sketch 2", id: "s2", order: 1, plane: { on: { face, at: [x, 5, 10] } } });
    const peg = { ...box("R", 2, 4, 4), sketch: "s2" } as Entity;
    const stacked = (depth: number, face = "a/end"): PartInput => ({
      entities: [box("P", 0, 40, 20), peg],
      sketches: [FIRST_SKETCH, on(5, face)],
      features: [feature("a", { regions: "all", depth }), feature("b", { regions: { sketch: "s2" }, depth: 3 }, { order: 2 })],
      env: new Map(),
    });
    const builder = new PartBuilder(engine);
    for (const depth of [5, 9]) {
      const part = (await builder.build(stacked(depth), null))!;
      expect(part.frames.s2).toEqual([0, 0, depth, 1, 0, 0, 0, 0, 1]);
      expect(part.solid!.box[5]).toBeCloseTo(depth + 3, 4);
      expect(volume(part.solid!.id)).toBeCloseTo(800 * depth + 48, 3);
    }
    // The plate stands on XZ's -Y side: a peg on its side face sticks out sideways.
    const side = (await builder.build(stacked(10, "a/side/P.1"), null))!;
    expect(side.solid!.box[3]).toBeCloseTo(43, 4);
    const gone = (await builder.build(stacked(5, "a/side/X"), null))!;
    expect(gone.states[2]).toEqual({ id: "s2", status: "failed", error: PLANE_MESSAGES.faceGone });
    expect(gone.states[3].error).toBe(FEATURE_MESSAGES.sketchFailed);
    expect(volume(gone.solid!.id)).toBeCloseTo(4000, 3);
  });

  /** A 40 x 20 x 10 plate with a 10 x 20 wall standing 30 high at its right end; then a 4 x 4 shape on sketch 2, x from `x`. */
  const shelf = (inputs: FeatureRecord["inputs"], x = 5, plane: SketchRecord["plane"] = { on: "xy", offset: 25 }): PartInput => ({
    entities: [box("P", 0, 40, 20), box("Q", 30, 10, 20), { ...box("R", x, 4, 4), sketch: "s2" } as Entity],
    sketches: [FIRST_SKETCH, { name: "Sketch 2", id: "s2", order: 1, plane }],
    features: [
      feature("a", { regions: only(["P.0", "P.1", "P.2", "P.3", "Q.0", "Q.2", "Q.3"], 5, 15), depth: 10 }),
      feature("w", { regions: only(["P.0", "P.1", "P.2", "Q.0", "Q.1", "Q.2", "Q.3"], 35, 15), depth: 30 }),
      feature("t", { regions: { sketch: "s2" }, ...inputs }, { order: 2 }),
    ],
    env: new Map(),
  });
  const BASE = 30 * 20 * 10 + 10 * 20 * 30;
  const made = async (i: PartInput): Promise<{ change: number; error?: string; solids: number; names: string[] }> => {
    const part = (await new PartBuilder(engine).build(i, null))!;
    const { volume: v, solids } = engine.ModelDescribe(part.solid!.id) as unknown as { volume: number; solids: number };
    return { change: Math.round((v - BASE) * 1e3) / 1e3, error: part.states.at(-1)!.error, solids, names: engine.ModelTopology(part.solid!.id).faces.flatMap((f) => f.names) };
  };

  it("removes, intersects and keeps apart", async () => {
    const top = { on: "xy", offset: 10 } as const;
    expect(await made(shelf({ result: "remove", depth: 6, flip: true }, 5, top))).toMatchObject({ change: -96, solids: 1, error: undefined });
    expect(await made(shelf({ result: "intersect", depth: 6, flip: true }, 5, top))).toMatchObject({ change: 96 - BASE, solids: 1 });
    expect(await made(shelf({ result: "new", depth: 6 }, 5, top))).toMatchObject({ change: 96, solids: 2 });
    expect(await made(shelf({ result: "add", depth: 6 }, 5, top))).toMatchObject({ change: 96, solids: 1 });
    expect((await made(shelf({ result: "intersect", depth: 2 }, 5, { on: "xy", offset: 100 }))).error).toBe(FEATURE_MESSAGES.nothingLeft);
    const first = shelf({ result: "remove", depth: 6 });
    const none = (await new PartBuilder(engine).build({ ...first, features: first.features.slice(2) }, null))!;
    expect(none.states.at(-1)!.error).toBe(FEATURE_MESSAGES.noPart);
  });

  it("goes through all, one way or both", async () => {
    const drill = { result: "remove", end: "all" };
    expect((await made(shelf({ ...drill, flip: true }))).change).toBe(-160);
    expect((await made(shelf(drill, 5, { on: "xy", offset: 35 }))).error).toMatch(/no part in that direction/);
    // From inside the plate: 6 above the plane and 4 below it.
    const inside = { on: "xy", offset: 4 } as const;
    expect((await made(shelf(drill, 5, inside))).change).toBe(-96);
    expect((await made(shelf({ ...drill, symmetric: true }, 5, inside))).change).toBe(-160);
  });

  it("goes up to what is next, a face, a part or a corner", async () => {
    // Down from 25 onto the plate at 10.
    const down = { flip: true };
    const post = await made(shelf({ ...down, end: "next" }));
    expect(post).toMatchObject({ change: 16 * 15, solids: 1 });
    // Half over the edge of the plate: part of it meets nothing.
    expect((await made(shelf({ ...down, end: "next" }, -2))).error).toBe(FEATURE_MESSAGES.nothingStops);
    expect((await made(shelf({ end: "next" }))).error).toBe(FEATURE_MESSAGES.nothingStops);
    // Up to the plate's own underside, through the plate: a face, not what comes first.
    const face = (name: string, x: number, y: number, z: number) => ({ face: name, at: [x, y, z] as [number, number, number] });
    const under = await made(shelf({ end: "face", result: "remove", face: face("w/start", 35, 10, 0), ...down }));
    expect(under.change).toBe(-160);
    // The top of the wall, from beside it: the face is taken larger than it is.
    expect((await made(shelf({ end: "face", face: face("w/end", 35, 10, 30) }, 5, { on: "xy", offset: 10 }))).change).toBe(16 * 20);
    expect((await made(shelf({ ...down, end: "part", face: face("a/end", 5, 5, 10) }))).change).toBe(16 * 15);
    expect((await made(shelf({ ...down, end: "part", face: face("gone/end", 5, 5, 10) }))).error).toBe(PLANE_MESSAGES.faceGone);
    const corner = { vertex: ["a/end", "a/side/P.0", "a/side/P.3"], at: [0, 0, 10] as [number, number, number] };
    expect((await made(shelf({ end: "corner", corner }))).change).toBe(16 * 15);
    expect((await made(shelf({ end: "corner", corner }, 5, { on: "xy", offset: 10 }))).error).toMatch(/plane of the sketch/);
  });

  it("cuts a pocket up to the far side of the wall it starts on, and releases what it used", async () => {
    const before = engine.ModelCount();
    // On the wall's inner side (x = 30), looking at -X; the cut goes into the wall, to where its material ends.
    const wall = shelf({ end: "next", result: "remove", flip: true }, 5, { on: { face: "w/side/Q.3", at: [30, 10, 20] } });
    // y of a wall's sketch points up, and x to the right as seen from outside: -Y here.
    (wall.entities[2] as unknown as { points: { x: number; y: number }[] }).points.forEach((p) => ((p.y += 20), (p.x -= 15)));
    const out = await made(wall);
    expect(out.error).toBeUndefined();
    expect(out.change).toBe(-160);
    expect(engine.ModelCount()).toBe(before + 3);
  });

  it("has no part when nothing can be built", async () => {
    const part = (await new PartBuilder(engine).build({ ...input(), entities: [] }, null))!;
    expect(part.solid).toBeNull();
    expect(part.states.map((s) => s.status)).toEqual(["built", "failed", "failed"]);
  });
});

/** The engine's functions alone, to replace one of them. */
function engineOf(): Engine {
  return {
    ModelExtrude: (s) => engine.ModelExtrude(s),
    ModelCombine: (o, a, b) => engine.ModelCombine(o, a, b),
    ModelUpTo: (a, b, stop) => engine.ModelUpTo(a, b, stop),
    ModelReach: (id, f) => engine.ModelReach(id, f),
    ModelTopology: (id) => engine.ModelTopology(id),
    ModelFaceDistance: (id, f, x, y, z) => engine.ModelFaceDistance(id, f, x, y, z),
    ModelDescribe: (id) => engine.ModelDescribe(id),
    ModelMesh: (id, l, a) => engine.ModelMesh(id, l, a),
    ModelStep: (id) => engine.ModelStep(id),
    ModelRelease: (id) => engine.ModelRelease(id),
  };
}
