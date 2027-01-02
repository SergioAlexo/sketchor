import { beforeAll, describe, expect, it } from "vitest";
import { FEATURE_MESSAGES, type Entity, type FeatureRecord, type PartInput } from "@sketchor/core";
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
  env: new Map(),
});
const volume = (id: number): number => engine.ModelDescribe(id).volume;

describe("PartBuilder", () => {
  it("joins the features into one part, and builds only from the changed one on", async () => {
    const builder = new PartBuilder(engine);
    const built: string[] = [];
    const starting = (key: string): void => void built.push(key);
    const first = (await builder.build(input(), null, { starting }))!;
    expect(first.states).toEqual([{ id: "a", status: "built" }, { id: "b", status: "built" }]);
    expect(volume(first.solid!.id)).toBeCloseTo(4000 + 1500, 3);
    expect(built).toHaveLength(2);

    const taller = (await builder.build(input(20), null, { starting }))!;
    expect(volume(taller.solid!.id)).toBeCloseTo(4000 + 2000, 3);
    expect(built).toHaveLength(3);
    // Undo, and a look back with the rollback bar, build nothing.
    expect((await builder.build(input(), null, { starting }))!.solid).toEqual(first.solid);
    const rolledBack = (await builder.build(input(), "b", { starting }))!;
    expect(volume(rolledBack.solid!.id)).toBeCloseTo(4000, 3);
    expect(rolledBack.states[1].status).toBe("waiting");
    expect(built).toHaveLength(3);
  });

  it("goes on without a feature the engine refuses or that stopped it before", async () => {
    const refusing: Engine = { ...engineOf(), ModelExtrude: (spec) => (spec.name === "b" ? { id: 0, error: "no" } : engine.ModelExtrude(spec)) };
    const part = (await new PartBuilder(refusing).build(input(), null))!;
    expect(part.states[1]).toEqual({ id: "b", status: "failed", error: "The shape could not be built (no)." });
    expect(volume(part.solid!.id)).toBeCloseTo(4000, 3);

    const builder = new PartBuilder(engine);
    const keys: string[] = [];
    await builder.build(input(), null, { starting: (k) => keys.push(k) });
    const again = (await new PartBuilder(engine).build(input(), null, { broken: [keys[1]] }))!;
    expect(again.states[1].error).toBe(FEATURE_MESSAGES.engineStopped);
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

  it("has no part when nothing can be built", async () => {
    const part = (await new PartBuilder(engine).build({ ...input(), entities: [] }, null))!;
    expect(part.solid).toBeNull();
    expect(part.states.map((s) => s.status)).toEqual(["failed", "failed"]);
  });
});

/** The engine's functions alone, to replace one of them. */
function engineOf(): Engine {
  return {
    ModelExtrude: (s) => engine.ModelExtrude(s),
    ModelCombine: (o, a, b) => engine.ModelCombine(o, a, b),
    ModelDescribe: (id) => engine.ModelDescribe(id),
    ModelMesh: (id, l, a) => engine.ModelMesh(id, l, a),
    ModelStep: (id) => engine.ModelStep(id),
    ModelRelease: (id) => engine.ModelRelease(id),
  };
}
