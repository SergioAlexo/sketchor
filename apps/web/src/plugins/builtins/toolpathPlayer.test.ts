/**
 * The playback runs inside the plugin iframe, where nothing type-checks it.
 * What matters to the person watching: the clock ends on the quoted time, the
 * head is where the machine would be, and someone who asked their system for
 * less motion does not get a dot racing across the panel.
 */
import { describe, expect, it } from "vitest";
import { TOOLPATH_PLAYER_JS } from "./toolpathPlayer";

type Step = [string, number, number, number[]];
type Tick = { t: number; total: number; playing: boolean; contour: number; kind: string };
const steps = (): Step[] => [
  ["load", 0, 60, [0, 0]],
  ["rapid", 0, 2, [0, 0, 10, 0]],
  ["pierce", 0, 1, [10, 0]],
  ["cut", 0, 4, [10, 0, 20, 0, 20, 10]],
  ["rapid", 1, 1, [20, 10, 0, 0]],
];
const play = (over = {}) => ({ w: 100, h: 50, steps: steps(), start: 60, ...over });

/** The script with a canvas that records strokes and a clock the test drives. */
function load() {
  const ctxOf = (log: string[]) => new Proxy({} as Record<string, unknown>, { get: (o, k: string) => (k in o ? o[k] : (...a: unknown[]) => void log.push(`${k} ${a.map((x) => (typeof x === "number" ? Math.round(x) : "")).join(",")}`)), set: (o, k: string, v) => ((o[k] = v), true) });
  const make = () => { const log: string[] = []; const c = ctxOf(log); return { width: 220, height: 120, log, getContext: () => c }; };
  const document = { createElement: make };
  const api = new Function("document", `${TOOLPATH_PLAYER_JS}; return { tpClock, tpAt, tpPrepare, toolpathPlayer };`)(document) as {
    tpClock(s: number): string;
    tpPrepare(p: object): object;
    tpAt(p: object, t: number): { step: number; part: number; x: number; y: number; contour: number };
    toolpathPlayer(o: object): { toggle(): void; seek(t: number): void; rate(n: number): void; close(): void };
  };
  const start = (p: object, reduced = false) => {
    let clock = 0;
    let next: (() => void) | null = null;
    const ticks: Tick[] = [];
    const canvas = make();
    const player = api.toolpathPlayer({ canvas, play: p, reduced, colors: {}, onTick: (t: Tick) => ticks.push(t), now: () => clock, frame: (f: () => void) => (next = f) });
    return { player, canvas, last: () => ticks[ticks.length - 1]!, run: (ms: number) => { clock += ms; const f = next; next = null; f?.(); }, waiting: () => next !== null };
  };
  return { ...api, start };
}

describe("toolpath player", () => {
  it("shows minutes and seconds, and hours when it needs them", () => {
    const { tpClock } = load();
    expect([0, 59.9, 60, 245, 3727].map(tpClock)).toEqual(["0:00", "0:59", "1:00", "4:05", "1:02:07"]);
  });

  it("puts the head where the machine is: along the path in proportion to the time", () => {
    const { tpAt, tpPrepare } = load();
    const p = tpPrepare(play());
    expect(tpAt(p, 61)).toMatchObject({ step: 1, x: 5, y: 0 });
    expect(tpAt(p, 62.5)).toMatchObject({ step: 2, x: 10, y: 0 });
    expect(tpAt(p, 64)).toMatchObject({ step: 3, x: 15, y: 0 });
    expect(tpAt(p, 66)).toMatchObject({ step: 3, x: 20, y: 5 });
    expect(tpAt(p, 999)).toMatchObject({ step: 4, x: 0, y: 0, contour: 1 });
  });

  it("shows the part of the sheet the program visits, home included, not a speck on a big sheet", () => {
    const p = load().tpPrepare(play({ w: 3000, h: 1500 })) as { box: { x: number; y: number; w: number; h: number } };
    expect(p.box.x).toBeLessThanOrEqual(0);
    expect(p.box.x + p.box.w).toBeGreaterThan(20);
    expect(p.box.w).toBeLessThan(25);
  });

  it("starts after the sheet is loaded, keeps real time at 1x, stops exactly at the end and plays again from the start", () => {
    const s = load().start(play());
    expect(s.last()).toMatchObject({ t: 60, total: 68, playing: false });
    s.player.toggle();
    s.run(1500);
    expect(s.last()).toMatchObject({ t: 61.5, playing: true, kind: "rapid" });
    s.player.rate(10);
    s.run(1000);
    expect(s.last()).toMatchObject({ t: 68, playing: false });
    expect(s.waiting()).toBe(false);
    s.player.toggle();
    expect(s.last()).toMatchObject({ t: 60, playing: true });
  });

  it("pauses, and scrubs either way without running on", () => {
    const s = load().start(play());
    s.player.toggle();
    s.run(1000);
    s.player.toggle();
    s.run(5000);
    expect(s.last()).toMatchObject({ t: 61, playing: false });
    s.player.seek(67.5);
    expect(s.last()).toMatchObject({ t: 67.5, contour: 1 });
    s.player.seek(-3);
    expect(s.last().t).toBe(0);
  });

  it("closed, it stops for good", () => {
    const s = load().start(play());
    s.player.toggle();
    s.player.close();
    s.run(1000);
    expect(s.last().t).toBe(60);
  });

  it("with reduced motion the head waits at the start of the contour until it is finished; the clock still runs", () => {
    const heads = (reduced: boolean) => {
      const s = load().start(play(), reduced);
      const at = [61, 64, 66].map((t) => { s.canvas.log.length = 0; s.player.seek(t); return s.canvas.log.find((l) => l.startsWith("arc"))!; });
      expect(s.last().t).toBe(66);
      return new Set(at).size;
    };
    expect(heads(false)).toBe(3);
    expect(heads(true)).toBe(1);
  });

  it("an empty program does not play", () => {
    const s = load().start(play({ steps: [], start: 0 }));
    s.player.toggle();
    expect(s.last()).toMatchObject({ t: 0, total: 0, playing: false });
  });
});
