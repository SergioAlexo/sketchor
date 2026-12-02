/**
 * QA-01: the one promise of crash recovery is that unsaved work comes back. These tests pin the ways that goes
 * wrong: a tab that stopped being dirty must not be offered, a second window must not claim the first one's live
 * tabs, and a fresh launch must not delete what it is about to offer.
 */
import { describe, expect, it } from "vitest";
import { createAutosaver, memoryRecoveryStore, orphaned, type RecoverableTab } from "./recovery";

const tab = (over: Partial<RecoverableTab> = {}): RecoverableTab => ({ id: "t1", name: "Part.dxf", dirty: true, revision: 1, entityCount: 3, toJSON: () => ({ v: 3, entities: [{ id: "a" }] }), ...over });

describe("autosaver", () => {
  it("writes a dirty tab once per revision and not again until it changes", async () => {
    const store = memoryRecoveryStore();
    const saver = createAutosaver({ store, owner: "w1", now: () => 1000 });
    expect((await saver.tick([tab()])).written).toEqual(["t1"]);
    expect((await saver.tick([tab()])).written).toEqual([]);
    expect((await saver.tick([tab({ revision: 2 })])).written).toEqual(["t1"]);
    expect(JSON.parse(store.snapshots.get("t1")!.json)).toEqual({ v: 3, entities: [{ id: "a" }] });
    expect(store.heartbeats.w1).toBe(1000);
  });

  it("removes the snapshot once the tab is saved or closed", async () => {
    const store = memoryRecoveryStore();
    const saver = createAutosaver({ store, owner: "w1" });
    await saver.tick([tab()]);
    expect((await saver.tick([tab({ dirty: false })])).removed).toEqual(["t1"]);
    expect(store.snapshots.size).toBe(0);
    await saver.tick([tab({ revision: 5 })]);
    expect((await saver.tick([])).removed).toEqual(["t1"]);
  });

  it("never deletes a snapshot another instance wrote", async () => {
    const store = memoryRecoveryStore();
    await createAutosaver({ store, owner: "old" }).tick([tab({ id: "crashed" })]);
    const fresh = createAutosaver({ store, owner: "new" });
    await fresh.tick([]);
    await fresh.tick([tab({ id: "other", dirty: false })]);
    expect([...store.snapshots.keys()]).toEqual(["crashed"]);
  });

  it("skips 3D tabs, clean tabs, huge drawings and over-large snapshots, and survives a failing store", async () => {
    const store = memoryRecoveryStore();
    const saver = createAutosaver({ store, owner: "w", maxEntities: 10, maxChars: 40 });
    const report = await saver.tick([tab({ id: "m", skip: true }), tab({ id: "c", dirty: false }), tab({ id: "big", entityCount: 11 }), tab({ id: "fat", toJSON: () => ({ pad: "x".repeat(100) }) })]);
    expect(report).toEqual({ written: [], removed: [], skipped: ["big", "fat"] });
    const broken = { ...store, put: async () => Promise.reject(new Error("quota")) };
    await expect(createAutosaver({ store: broken, owner: "w" }).tick([tab()])).resolves.toEqual({ written: [], removed: [], skipped: [] });
  });
});

describe("orphaned", () => {
  const snap = (id: string, owner: string, savedAt: number) => ({ id, owner, name: id, savedAt, json: "{}", revision: 1 });

  it("offers snapshots whose writer stopped beating, oldest first, never the caller's own", () => {
    const all = [snap("b", "dead", 20), snap("a", "dead", 10), snap("live", "alive", 5), snap("mine", "me", 1), snap("never", "ghost", 30)];
    const out = orphaned(all, { dead: 1_000, alive: 99_000 }, "me", 100_000);
    expect(out.map((s) => s.id)).toEqual(["a", "b", "never"]);
  });

  it("gives a writer that just beat the benefit of the doubt", () => {
    expect(orphaned([snap("x", "w", 1)], { w: 95_000 }, "me", 100_000)).toEqual([]);
    expect(orphaned([snap("x", "w", 1)], { w: 30_000 }, "me", 100_000)).toHaveLength(1);
  });
});
