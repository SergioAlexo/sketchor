import { describe, expect, it } from "vitest";
import { DRAW_SECONDS, easeInOut, floatPose, FLOAT_ROTATE, FLOAT_TRANSLATE, FLOAT_ZOOM, PARALLAX_SHIFT, parallaxPlanes, planeShift, tiltTransform, traceProgress, traceWindow } from "./motion2d";

describe("floatPose", () => {
  it("is exactly the fitted view at zero intensity", () => {
    for (const t of [0, 3.7, 120]) expect(floatPose(t, 0)).toEqual({ dx: 0, dy: 0, rot: 0, zoom: 1 });
  });
  it("stays inside the stated amplitudes and uses them", () => {
    let maxDx = 0, maxRot = 0, maxZoom = 0;
    for (let t = 0; t < 120; t += 0.05) {
      const p = floatPose(t, 1);
      maxDx = Math.max(maxDx, Math.abs(p.dx), Math.abs(p.dy));
      maxRot = Math.max(maxRot, Math.abs(p.rot));
      maxZoom = Math.max(maxZoom, Math.abs(p.zoom - 1));
    }
    expect(maxDx).toBeLessThanOrEqual(FLOAT_TRANSLATE + 1e-12);
    expect(maxDx).toBeGreaterThan(FLOAT_TRANSLATE * 0.95);
    expect(maxRot).toBeLessThanOrEqual(FLOAT_ROTATE + 1e-12);
    expect(maxZoom).toBeLessThanOrEqual(FLOAT_ZOOM + 1e-12);
  });
  it("clamps intensity and moves smoothly frame to frame", () => {
    expect(floatPose(5, 3)).toEqual(floatPose(5, 1));
    const a = floatPose(10, 1);
    const b = floatPose(10 + 1 / 60, 1);
    expect(Math.abs(a.dx - b.dx)).toBeLessThan(1e-4);
    expect(Math.abs(a.rot - b.rot)).toBeLessThan(1e-4);
  });
  it("does not repeat itself within a minute", () => {
    const a = floatPose(0, 1);
    for (let t = 5; t < 60; t += 0.25) {
      const b = floatPose(t, 1);
      const same = Math.abs(a.dx - b.dx) < 1e-4 && Math.abs(a.dy - b.dy) < 1e-4 && Math.abs(a.rot - b.rot) < 1e-5;
      expect(same).toBe(false);
    }
  });
});

describe("draw", () => {
  it("starts empty and ends with everything drawn, on time", () => {
    for (const n of [1, 2, 7, 1000]) {
      expect(traceWindow(0, n)).toEqual({ done: 0, started: 0 });
      expect(traceWindow(DRAW_SECONDS, n)).toEqual({ done: n, started: n });
      expect(traceWindow(99, n).done).toBe(n);
      // Nothing is over early either: the last line is still running just before the end.
      expect(traceWindow(DRAW_SECONDS * 0.97, n).done).toBeLessThan(n);
    }
  });
  it("each line runs on from where it was, and none overtakes an earlier one", () => {
    const last = new Array(37).fill(0);
    for (let t = 0; t <= DRAW_SECONDS + 0.1; t += 0.02) {
      let ahead = 1;
      for (let i = 0; i < 37; i++) {
        const f = traceProgress(t, i, 37);
        expect(f).toBeGreaterThanOrEqual(last[i]);
        expect(f).toBeLessThanOrEqual(ahead);
        last[i] = ahead = f;
      }
    }
    expect(last.every((f) => f === 1)).toBe(true);
  });
  it("a line takes many frames however many there are, so it is seen running rather than popping in", () => {
    for (const n of [1, 50, 20_000]) {
      const i = n >> 1;
      let frames = 0;
      for (let t = 0; t <= DRAW_SECONDS; t += 1 / 60) {
        const f = traceProgress(t, i, n);
        if (f > 0.01 && f < 0.99) frames++;
      }
      expect(frames).toBeGreaterThan(40);
    }
  });
  it("the window agrees with the per-item progress", () => {
    const w = traceWindow(1.1, 200);
    for (let i = 0; i < 200; i++) {
      const f = traceProgress(1.1, i, 200);
      expect(f >= 1).toBe(i < w.done);
      expect(f > 1e-9).toBe(i < w.started);
    }
    expect(w.done).toBeLessThan(w.started);
  });
  it("handles an empty drawing", () => {
    expect(traceWindow(0, 0)).toEqual({ done: 0, started: 0 });
    expect(traceProgress(0, 0, 0)).toBe(1);
  });
  it("eases in and out", () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBe(0.5);
    expect(easeInOut(-1)).toBe(0);
  });
});

/**
 * Splitting a drawing into sliding planes must not change the drawing: a
 * hatch that covers a line in the file still covers it, and at rest the
 * planes lie exactly on each other.
 */
describe("parallax", () => {
  const seq = (text: string) => [...text].map((c) => ({ layer: c.toLowerCase(), opaque: c !== c.toLowerCase() }));
  const planes = (text: string, max?: number) => Object.fromEntries(parallaxPlanes(seq(text), max));

  it("one layer, or none, is one depth", () => {
    expect(planes("aaa")).toEqual({ a: 0 });
    expect(planes("")).toEqual({});
  });
  it("later layers are nearer, and plain lines part even when their layers take turns", () => {
    expect(planes("aabbcc")).toEqual({ a: 0, b: 1, c: 2 });
    expect(planes("abab")).toEqual({ a: 0, b: 1 });
  });
  it("layers that take turns stay together when one covers the other, also through a third", () => {
    expect(planes("aBa")).toEqual({ a: 0, b: 0 });
    expect(planes("aaBB")).toEqual({ a: 0, b: 1 });
    expect(planes("aBcab")).toEqual({ a: 0, b: 0, c: 0 });
  });
  it("keeps every cover in place: painted plane by plane, nothing passes over or under an opaque entity", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
      const items = Array.from({ length: 1 + rnd(14) }, () => ({ layer: "abcdefg"[rnd(7)], opaque: rnd(4) === 0 }));
      const plane = parallaxPlanes(items);
      expect(Math.max(...plane.values())).toBeLessThan(4);
      for (let i = 0; i < items.length; i++)
        for (let j = i + 1; j < items.length; j++)
          if (items[i].opaque || items[j].opaque) expect(plane.get(items[i].layer)!).toBeLessThanOrEqual(plane.get(items[j].layer)!);
    }
  });
  it("the back stays, the front slides furthest, never past the stated amount, and nothing moves at rest", () => {
    const rest = floatPose(0, 0);
    for (const i of [0, 1, 2]) expect(planeShift(i, 3, rest, { x: 0, y: 0 }, 1)).toEqual({ x: 0, y: 0 });
    for (let t = 0; t < 60; t += 0.5) {
      const p = floatPose(t, 1);
      expect(planeShift(0, 3, p, { x: 1, y: 1 }, 1)).toEqual({ x: 0, y: 0 });
      const s = planeShift(2, 3, p, { x: 1, y: -1 }, 1);
      expect(Math.max(Math.abs(s.x), Math.abs(s.y))).toBeLessThanOrEqual(PARALLAX_SHIFT + 1e-12);
      expect(planeShift(1, 3, p, { x: 1, y: -1 }, 1).x).toBeCloseTo(s.x / 2, 12);
    }
    expect(planeShift(2, 3, floatPose(9, 1), { x: 1, y: 1 }, 0)).toEqual({ x: 0, y: 0 });
  });
});

describe("tiltTransform", () => {
  it("leans toward the pointer by at most 6°", () => {
    expect(tiltTransform(0, 0)).toBe("perspective(900px) rotateX(0.000deg) rotateY(0.000deg)");
    expect(tiltTransform(1, -1)).toBe("perspective(900px) rotateX(6.000deg) rotateY(6.000deg)");
  });
});
