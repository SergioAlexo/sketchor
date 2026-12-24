import { describe, expect, it } from "vitest";
import { DRAW_SECONDS, easeInOut, floatPose, FLOAT_ROTATE, FLOAT_TRANSLATE, FLOAT_ZOOM, tiltTransform, traceProgress, traceWindow } from "./motion2d";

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

describe("tiltTransform", () => {
  it("leans toward the pointer by at most 6°", () => {
    expect(tiltTransform(0, 0)).toBe("perspective(900px) rotateX(0.000deg) rotateY(0.000deg)");
    expect(tiltTransform(1, -1)).toBe("perspective(900px) rotateX(6.000deg) rotateY(6.000deg)");
  });
});
