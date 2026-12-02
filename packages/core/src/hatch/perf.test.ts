/**
 * Why this matters: LibreCAD hangs on dense hatches. This pins the budget the
 * engine must keep on a fixed fixture (the plan's benchmark region: ANSI31 on
 * a 1 m x 1 m area at scale 1), with generous bounds so only a real regression
 * (an accidental quadratic, a lost density guard) trips it.
 */
import { afterEach, describe, expect, it } from "vitest";
import "../kinds/builtin";
import type { HatchEntity } from "../entities";
import { hatchFill, hatchFillEstimate, hatchFillForDisplay, MAX_SEGMENTS, onHatchFillReady, setHatchFillOffload, type HatchFill } from "./fillLines";
import "./library";
import { loopFromPoints } from "./loops";

const meter = loopFromPoints([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }]);
const ansi31 = (scale: number): HatchEntity => ({ id: "h", type: "hatch", loops: [meter], paint: { kind: "pattern", name: "ANSI31", scale, angle: 0 }, style: "normal" });

describe("hatch generation budget", () => {
  it("ANSI31 on 1 m2 at scale 1 makes a few hundred strokes, fast", () => {
    const t0 = performance.now();
    const f = hatchFill(ansi31(1));
    const ms = performance.now() - t0;
    expect(f.truncated).toBe(false);
    expect(f.segments.length / 4).toBeGreaterThan(300);
    expect(f.segments.length / 4).toBeLessThan(5000);
    expect(ms).toBeLessThan(500);
  });

  it("500 such hatches stay inside a few seconds of generation", () => {
    const t0 = performance.now();
    let strokes = 0;
    for (let i = 0; i < 500; i++) strokes += hatchFill(ansi31(1)).segments.length / 4;
    expect(performance.now() - t0).toBeLessThan(8000);
    expect(strokes).toBeGreaterThan(150_000);
  });

  it("a hopelessly dense scale is stopped by the density guard instead of hanging", () => {
    const t0 = performance.now();
    const f = hatchFill(ansi31(0.001));
    expect(f.truncated).toBe(true);
    expect(f.segments.length).toBe(0);
    expect(MAX_SEGMENTS).toBe(200_000);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

/**
 * H-02: a fill too big to generate between two frames goes to a worker. While it is out the canvas must still show
 * the hatch (as its tint), the worker must get a hatch it can fill without the pattern registry, the result must be
 * the same as generating here, and a worker that fails must not leave the hatch tinted forever.
 */
describe("off-thread generation", () => {
  afterEach(() => setHatchFillOffload(null));
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("the estimate is the density guard's own number", () => {
    const est = hatchFillEstimate(ansi31(1))!;
    expect(est.estimate).toBeGreaterThan(300);
    expect(hatchFillEstimate(ansi31(0.0001))!.estimate).toBeGreaterThan(MAX_SEGMENTS);
    expect(hatchFillEstimate({ ...ansi31(1), paint: { kind: "solid", color: "#fff" } })).toBeNull();
  });

  it("a big fill shows as a tint stand-in, the worker gets the pattern inline, and the result lands in the cache once", async () => {
    const sent: HatchEntity[] = [];
    setHatchFillOffload(async (h) => {
      sent.push(h);
      return hatchFill(h);
    }, 10);
    let ready = 0;
    const off = onHatchFillReady(() => ready++);
    const h = ansi31(1);
    const first = hatchFillForDisplay(h);
    expect(first.pending).toBe(true);
    expect(first.truncated).toBe(true);
    expect(first.inkPerArea).toBeGreaterThan(0);
    expect(hatchFillForDisplay(h).pending).toBe(true); // asked again while out: no second job
    await flush();
    expect(sent).toHaveLength(1);
    expect(sent[0].paint.kind === "pattern" && sent[0].paint.def?.length).toBeGreaterThan(0);
    expect(ready).toBe(1);
    const landed = hatchFillForDisplay(h);
    expect(landed.pending).toBeUndefined();
    expect(Array.from(landed.segments)).toEqual(Array.from(hatchFill(h).segments));
    off();
  });

  it("small fills and fills the guard stops anyway are made here, without a job", () => {
    let jobs = 0;
    setHatchFillOffload(async (h) => {
      jobs++;
      return hatchFill(h);
    }, 1e6);
    expect(hatchFillForDisplay(ansi31(1)).pending).toBeUndefined();
    setHatchFillOffload(async (h) => {
      jobs++;
      return hatchFill(h);
    }, 10);
    expect(hatchFillForDisplay(ansi31(0.0001)).truncated).toBe(true);
    expect(jobs).toBe(0);
  });

  it("a failing or garbled worker falls back to generating here", async () => {
    for (const run of [async (): Promise<HatchFill> => { throw new Error("boom"); }, async () => ({}) as HatchFill]) {
      setHatchFillOffload(run, 10);
      const h = ansi31(1);
      expect(hatchFillForDisplay(h).pending).toBe(true);
      await flush();
      await flush();
      const f = hatchFillForDisplay(h);
      expect(f.pending).toBeUndefined();
      expect(f.segments.length).toBeGreaterThan(0);
    }
  });
});
