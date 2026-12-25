/**
 * A sheet drawn outside the app (E-02) must be the sheet the app shows and
 * plots: each window only its own part of the model, at its scale, without
 * the layers frozen in it, and nothing spilling from one space into another.
 * The traced drawing (E-05) must end as exactly the finished one, or lines
 * jump when the animation hands over.
 */
import { describe, expect, it } from "vitest";
import type { Entity, TextEntity, ViewportEntity } from "../entities";
import { withSpace } from "../layouts/types";
import { modelToPaper, newViewport } from "../layouts/viewport";
import { drawEntity, drawEntityTraced, drawPasses, partialRun, passView, sheetPasses, traceRuns, worldToScreen } from "./index";

/** Records path points and stroke colours; enough of a 2D context for the drawing code. */
function recorder() {
  const calls: { op: string; args: number[]; stroke: unknown; alpha: number }[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(state, {
    get(t, k: string) {
      if (k in t) return t[k];
      if (k === "getContext") return undefined;
      return (...args: number[]) => {
        calls.push({ op: k, args, stroke: t.strokeStyle, alpha: t.globalAlpha as number });
      };
    },
    set(t, k: string, v) {
      t[k] = v;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const points = () => calls.filter((c) => c.op === "moveTo" || c.op === "lineTo").map((c) => ({ x: c.args[0], y: c.args[1] }));
  return { ctx, calls, points };
}

const line = (id: string, x0: number, x1: number, extra: object = {}): Entity => ({ id, type: "line", a: { x: x0, y: 0 }, b: { x: x1, y: 0 }, ...extra }) as Entity;
const env = { ink: "#fff", bg: "#000" };
const view = { scale: 2, ox: 10, oy: 300 };

describe("sheetPasses", () => {
  const vp: ViewportEntity = { ...newViewport({ x: 20, y: 30, w: 100, h: 80 }, { center: { x: 500, y: 0 }, scale: 0.1 }, { id: "vp", space: "Plan" }), frozenLayers: ["HIDE"], layerOverrides: { WALLS: { color: "#ff0000" } } };
  const model = [line("in", 200, 400, { layer: "WALLS" }), line("frozen", 200, 400, { layer: "HIDE" }), line("outside", 5000, 6000), line("stray", 300, 310, { space: "Plan" })];
  const paper = [vp, withSpace(line("border", 0, 297), "Plan"), withSpace(line("other", 0, 10), "Detail")];

  it("a window shows its own part of the model, minus its frozen layers; the paper comes last", () => {
    const passes = sheetPasses("Plan", model, paper);
    expect(passes.map((p) => [p.viewport?.id ?? null, p.entities.map((e) => e.id)])).toEqual([["vp", ["in"]], [null, ["border"]]]);
    expect(sheetPasses("Detail", model, paper).map((p) => p.entities.map((e) => e.id))).toEqual([["other"]]);
    expect(sheetPasses("Nope", model, paper)).toEqual([]);
  });

  it("draws the model where the sheet has it, clipped, in the window's colour override", () => {
    const { ctx, calls, points } = recorder();
    drawPasses(ctx, sheetPasses("Plan", model, paper), view, { width: 800, height: 600, env });
    const at = (x: number) => worldToScreen(view, modelToPaper(vp, { x, y: 0 }));
    const drawn = points();
    for (const p of [at(200), at(400)]) expect(drawn.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9)).toBe(true);
    expect(calls.filter((c) => c.op === "clip")).toHaveLength(1);
    expect(calls.filter((c) => c.op === "stroke").map((c) => c.stroke)).toEqual(["#ff0000", "#fff"]);
    expect(calls.filter((c) => c.op === "save").length).toBe(calls.filter((c) => c.op === "restore").length);
  });

  it("annotative text takes the window's scale, and is left out of a window whose scale it lacks", () => {
    const text = (id: string, annoScales: string[]): TextEntity => ({ id, type: "text", at: { x: 500, y: 0 }, text: "A", height: 3, rotation: 0, annotative: true, annoScales });
    const [pass] = sheetPasses("Plan", [text("t", ["1:10"]), text("u", ["1:50"])], [vp]);
    expect(pass.entities.map((e) => [e.id, (e as TextEntity).height])).toEqual([["t", 30]]);
    // 3 mm of paper, whatever the window's scale.
    expect(30 * passView(pass, view).scale).toBeCloseTo(3 * view.scale, 9);
  });
});

describe("tracing", () => {
  it("a partial run is that share of the length, along the way, and grows", () => {
    const run = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }];
    const len = (r: { x: number; y: number }[]) => r.slice(1).reduce((l, p, i) => l + Math.hypot(p.x - r[i].x, p.y - r[i].y), 0);
    for (const f of [0.1, 0.25, 0.5, 0.99, 1]) expect(len(partialRun(run, f))).toBeCloseTo(40 * f, 9);
    expect(partialRun(run, 0.5)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
    expect(partialRun(run, 0)).toEqual([]);
    expect(partialRun([{ x: 1, y: 1 }], 0.5)).toEqual([]);
    expect(partialRun([{ x: 1, y: 1 }, { x: 1, y: 1 }], 0.5)).toHaveLength(2); // zero length, no NaN
  });

  it("a circle's pen runs round it; text, hatches and points have no stroke to run", () => {
    const circle: Entity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
    const half = partialRun(traceRuns(circle, 0.01)![0], 0.5);
    expect(half[half.length - 1].x).toBeCloseTo(-10, 1);
    expect(traceRuns({ id: "t", type: "text", at: { x: 0, y: 0 }, text: "x", height: 5, rotation: 0 }, 0.1)).toBeNull();
    expect(traceRuns({ id: "p", type: "point", p: { x: 0, y: 0 } }, 0.1)).toBeNull();
  });

  it("finished is exactly the ordinary drawing; not started draws nothing; text fades in", () => {
    const e = line("l", 0, 100, { linetype: "DASHED" });
    const a = recorder();
    const b = recorder();
    drawEntityTraced(a.ctx, view, e, "#fff", 1.5, env, 1);
    drawEntity(b.ctx, view, e, "#fff", 1.5, env);
    expect(a.calls).toEqual(b.calls);
    const none = recorder();
    drawEntityTraced(none.ctx, view, e, "#fff", 1.5, env, 0);
    expect(none.calls).toEqual([]);
    const t = recorder();
    drawEntityTraced(t.ctx, view, { id: "t", type: "text", at: { x: 0, y: 0 }, text: "x", height: 5, rotation: 0 }, "#fff", 1.5, env, 0.25);
    expect(t.calls.find((c) => c.op === "fillText")!.alpha).toBe(0.25);
    expect(t.ctx.globalAlpha).toBe(1);
  });

  it("AI-01: a preview's dash replaces every outline's own linetype and does not leak out", () => {
    const dashes = (e: Entity) => {
      const r = recorder();
      drawEntity(r.ctx, view, e, "#fff", 2, { ...env, dash: [7, 4] });
      return r.calls.filter((c) => c.op === "setLineDash").map((c) => c.args[0]);
    };
    expect(dashes(line("l", 0, 100, { linetype: "CENTER" }))).toEqual([[7, 4], []]);
    expect(dashes({ id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 10 })).toEqual([[7, 4], []]);
    const dim = { id: "d", type: "dimension", kind: "linear", defPoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }] } as unknown as Entity;
    expect(dashes(dim)).toEqual([[7, 4], []]);
  });

  it("keeps the dash pattern while the line runs", () => {
    const r = recorder();
    drawEntityTraced(r.ctx, view, line("l", 0, 100, { linetype: "DASHED" }), "#fff", 1.5, env, 0.5);
    const dash = r.calls.find((c) => c.op === "setLineDash")!.args[0] as unknown as number[];
    expect(dash.length).toBeGreaterThan(0);
    expect(r.points()[1].x).toBeCloseTo(worldToScreen(view, { x: 50, y: 0 }).x, 9);
  });
});
