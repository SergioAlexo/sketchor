/**
 * The worker pool behind every 3D open and thumbnail (S-08). If it regresses,
 * an open waits behind a folder of previews, one file is parsed twice, or a
 * crashed worker leaves the file unopenable until the app restarts. The
 * workers are fakes, so this checks the queue and not the parsing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParseRequest, ParseResponse } from "./occt.worker";
import type { Model3D } from "./types";

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: ParseResponse }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  jobs: ParseRequest[] = [];
  terminated = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(req: ParseRequest): void {
    this.jobs.push(req);
  }
  terminate(): void {
    this.terminated = true;
  }
  finish(model = {} as Model3D): void {
    this.onmessage?.({ data: { id: this.jobs[this.jobs.length - 1].id, ok: true, model } as ParseResponse });
  }
}

const buf = (bytes = 8) => new ArrayBuffer(bytes);
/** Lets the hash promise and the job hand-over run. */
const tick = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const started = () => FakeWorker.all.flatMap((w) => w.jobs.map((j) => j.name));
const workerOn = (name: string) => FakeWorker.all.find((w) => w.jobs[w.jobs.length - 1]?.name === name)!;

let pool: typeof import("./stepImport");

beforeEach(async () => {
  FakeWorker.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 8, language: "en" });
  vi.resetModules();
  pool = await import("./stepImport");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the import worker pool", () => {
  it("runs at most three workers, and an open goes before waiting thumbnails", async () => {
    for (let i = 0; i < 5; i++) void pool.loadModel(`t${i}.step`, buf(), "thumbnail", `t${i}`);
    void pool.loadModel("open.step", buf(), "open", "open");
    await tick();
    expect(FakeWorker.all).toHaveLength(3);
    expect(started()).toEqual(["t0.step", "t1.step", "t2.step"]);
    workerOn("t1.step").finish();
    expect(started()).toContain("open.step");
    expect(started()).not.toContain("t3.step");
  });

  it("parses identical bytes once and gives everyone the same model", async () => {
    const a = pool.loadModel("a.step", buf(), "thumbnail", "same");
    const b = pool.loadModel("copy of a.step", buf(), "open", "same");
    await tick();
    expect(started()).toEqual(["a.step"]);
    const model = {} as Model3D;
    FakeWorker.all[0].finish(model);
    expect(await a).toBe(model);
    expect(await b).toBe(model);
    await tick();
    expect(pool.useModelLoads.getState().loads).toEqual([]);
  });

  it("opening a file whose thumbnail is still waiting moves it to the front", async () => {
    for (let i = 0; i < 6; i++) void pool.loadModel(`t${i}.step`, buf(), "thumbnail", `t${i}`);
    void pool.loadModel("t5.step", buf(), "open", "t5");
    await tick();
    workerOn("t0.step").finish();
    expect(started()).toContain("t5.step");
    expect(started()).not.toContain("t3.step");
  });

  it("holds thumbnails back while a very large file opens", async () => {
    void pool.loadModel("big.step", buf(pool.THUMBNAIL_MAX_BYTES + 1), "open", "big");
    void pool.loadModel("t.step", buf(), "thumbnail", "t");
    await tick();
    expect(started()).toEqual(["big.step"]);
    FakeWorker.all[0].finish();
    expect(started()).toEqual(["big.step", "t.step"]);
  });

  it("a crashed worker is replaced, its progress cleared, and the file can be opened again", async () => {
    const first = pool.loadModel("a.step", buf(), "open", "a");
    const failed = expect(first).rejects.toThrow();
    await tick();
    FakeWorker.all[0].onerror?.({ message: "boom" });
    await failed;
    expect(FakeWorker.all[0].terminated).toBe(true);
    expect(pool.useModelLoads.getState().loads).toEqual([]);

    const again = pool.loadModel("a.step", buf(), "open", "a");
    await tick();
    expect(FakeWorker.all).toHaveLength(2);
    FakeWorker.all[1].finish();
    await expect(again).resolves.toBeDefined();
  });

  it("lets an idle worker go, but not one that got new work", async () => {
    void pool.loadModel("a.step", buf(), "open", "a");
    await tick();
    FakeWorker.all[0].finish();
    vi.advanceTimersByTime(60_000);
    void pool.loadModel("b.step", buf(), "open", "b");
    await tick();
    vi.advanceTimersByTime(120_000);
    expect(FakeWorker.all[0].terminated).toBe(false);
    FakeWorker.all[0].finish();
    vi.advanceTimersByTime(120_000);
    expect(FakeWorker.all[0].terminated).toBe(true);
  });
});
