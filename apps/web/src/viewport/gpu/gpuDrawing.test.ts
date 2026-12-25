import { SketchDocument, buildStrokeBuffers, displayListOf, HATCH_PART_PAINT, loopFromPoints, packHexColor, type Entity } from "@sketchor/core";
import { beforeEach, describe, expect, it } from "vitest";
import { setLayerFactory, startGpuDrawing, useGpuDrawing } from "./gpuDrawing";
import { canvasStages, packColor, strokeColors, tintedOnGpu, type ColorInputs } from "./strokeColors";
import type { StrokeLayer } from "./strokeLayer";

/**
 * The GPU layer is an experiment on top of a renderer that works, so what has to hold is that it never leaves the
 * user without a drawing: no WebGPU, a lost device or a late answer all end in "the canvas draws". And the colours it
 * is given must be the canvas's, or the picture changes when the switch is flipped.
 */

const tick = () => new Promise((r) => setTimeout(r));

describe("the GPU drawing setting", () => {
  let made: { destroyed: boolean; lose: (why: string) => void }[];
  beforeEach(() => {
    made = [];
    setLayerFactory(async (onLost) => {
      const l = { destroyed: false, lose: onLost, destroy() { this.destroyed = true; } };
      made.push(l);
      return l as unknown as StrokeLayer;
    });
    useGpuDrawing.setState({ enabled: false, layer: null, failed: null });
  });

  it("does nothing until it is turned on", async () => {
    expect(useGpuDrawing.getState().enabled).toBe(false);
    startGpuDrawing();
    await tick();
    expect(made).toHaveLength(0);
    expect(useGpuDrawing.getState().layer).toBeNull();
  });

  it("has a layer once on, and destroys it when turned off, even one that arrives late", async () => {
    useGpuDrawing.getState().setEnabled(true);
    await tick();
    expect(useGpuDrawing.getState().layer).toBe(made[0]);
    useGpuDrawing.getState().setEnabled(false);
    expect(made[0].destroyed).toBe(true);
    useGpuDrawing.getState().setEnabled(true);
    useGpuDrawing.getState().setEnabled(false);
    await tick();
    expect(made[1].destroyed).toBe(true);
    expect(useGpuDrawing.getState().layer).toBeNull();
  });

  it("goes back to the canvas, and says why, when WebGPU is missing or the device is lost", async () => {
    useGpuDrawing.getState().setEnabled(true);
    await tick();
    made[0].lose("driver reset");
    expect(useGpuDrawing.getState()).toMatchObject({ layer: null, failed: "driver reset", enabled: true });
    setLayerFactory(async () => {
      throw new Error("WebGPU is not available");
    });
    useGpuDrawing.getState().setEnabled(true);
    await tick();
    expect(useGpuDrawing.getState()).toMatchObject({ layer: null, failed: "WebGPU is not available" });
  });

  it("ignores a lost device that is no longer the one in use", async () => {
    useGpuDrawing.getState().setEnabled(true);
    await tick();
    useGpuDrawing.getState().setEnabled(true);
    await tick();
    made[0].lose("old one");
    expect(useGpuDrawing.getState()).toMatchObject({ layer: made[1], failed: null });
  });
});

describe("stroke colours", () => {
  const ctx = { fillStyle: "" } as Pick<CanvasRenderingContext2D, "fillStyle">;
  const line = (id: string, more: object = {}): Entity => ({ id, type: "line", a: { x: 0, y: 0 }, b: { x: 9, y: 9 }, ...more }) as Entity;
  const doc = new SketchDocument();
  for (const e of [line("own", { color: "#112233" }), line("byLayer", { layer: "L" }), line("plain"), line("hidden", { layer: "H" }), line("locked", { layer: "K" }), line("picked"), line("under")]) doc._put(e);
  doc._putRecord("layers", { name: "L", visible: true, color: "#445566" });
  const list = displayListOf(doc, null, null);
  const buffers = buildStrokeBuffers(list, { minEntities: 1 })!;
  const [block] = buffers.blocks;
  const inputs: ColorInputs = { ink: "#eeeeee", hidden: new Set(["H"]), locked: new Set(["K"]), special: ["picked", null], tint: (id) => (id === "under" ? "#0000ff" : null), tinted: new Map([["under", "under"]]) };

  it("follow the canvas's rules, and are transparent for what it draws itself or hides", () => {
    const out = new Uint32Array(buffers.count);
    strokeColors(ctx, list, inputs).fill(out, block);
    const of = (id: string) => out[[...block.geo.entity].findIndex((i) => list.shown[i].id === id)];
    expect(of("own")).toBe(packHexColor("#112233"));
    expect(of("byLayer")).toBe(packHexColor("#445566"));
    expect(of("plain")).toBe(packHexColor("#eeeeee"));
    expect(of("locked")).toBe(packHexColor("#eeeeee", 0.45));
    expect(of("under")).toBe(packHexColor("#0000ff"));
    expect([of("hidden"), of("picked")]).toEqual([0, 0]);
  });

  it("have a new key exactly when a colour can have changed", () => {
    const key = (over: Partial<ColorInputs>) => strokeColors(ctx, list, { ...inputs, ...over }).key(block);
    expect(key({})).toBe(key({ hidden: new Set(["H"]) }));
    for (const over of [{ ink: "#000000" }, { hidden: new Set<string>() }, { locked: new Set<string>() }, { special: [] }, { tinted: undefined }]) expect(key(over)).not.toBe(key({}));
  });

  it("read any CSS colour the canvas understands, and leave the canvas's fill as it was", () => {
    let style = "#abcdef";
    const names: Record<string, string> = { red: "#ff0000", "hsla(0, 0%, 0%, 0.5)": "rgba(0, 0, 0, 0.5)" };
    const fake = {
      get fillStyle() { return style; },
      set fillStyle(v: string) { style = names[v] ?? (v.startsWith("#") || v.startsWith("rgba") ? v : style); },
    };
    expect(packColor(fake, "red", 1)).toBe(packHexColor("#ff0000"));
    expect(packColor(fake, "hsla(0, 0%, 0%, 0.5)", 1)).toBe(packHexColor("#000000", 0.5));
    expect(packColor(fake, "nonsense", 1)).toBe(packHexColor("#000000"));
    expect(style).toBe("#abcdef");
  });

  it("leave the selection to the canvas in its own stage, in paint order", () => {
    expect(canvasStages(list, buffers, ["under", "own", "gone", null])).toEqual([[0, 6]]);
    expect(canvasStages(list, buffers, [])).toEqual([[]]);
  });

  it("change only where the selection does", () => {
    const many = new SketchDocument();
    for (let k = 0; k < 2000; k++) many._put(line(`l${k}`));
    const all = displayListOf(many, null, null);
    const { blocks } = buildStrokeBuffers(all, { minEntities: 1 })!;
    const keys = (special: string[]) => blocks.map(strokeColors(ctx, all, { ...inputs, special }).key);
    const none = keys([]), one = keys(["l600"]);
    expect(blocks.filter((_, k) => none[k] !== one[k])).toEqual([blocks.find((b) => b.start <= 600 && b.end > 600)]);
    expect(keys(["l601"])).not.toEqual(one);
  });

  it("give a hatch's lines its entity colour, its fill and background their own, all as see-through as the hatch", () => {
    const loops = [loopFromPoints([{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 90 }])];
    const hatch = (id: string, paint: object, more: object = {}) => ({ id, type: "hatch", style: "normal", loops, color: "#112233", paint, ...more }) as unknown as Entity;
    const d = new SketchDocument();
    d._put(hatch("solid", { kind: "solid", color: "#ff0000" }, { transparency: 0.5 }));
    d._put(hatch("lines", { kind: "pattern", name: "ANSI31", scale: 1, angle: 0 }, { backgroundColor: "#00ff00" }));
    const l = displayListOf(d, null, null);
    const b = buildStrokeBuffers(l, { minEntities: 1 })!;
    const out = new Uint32Array(b.count);
    strokeColors(ctx, l, { ...inputs, special: [] }).fill(out, b.blocks[0]);
    const { entity, part } = b.blocks[0].geo;
    const seen = (i: number, p: number) => [...new Set(out.filter((_, k) => entity[k] === i && part[k] === p))];
    expect(seen(0, HATCH_PART_PAINT)).toEqual([packHexColor("#ff0000", 0.5)]);
    expect(seen(1, HATCH_PART_PAINT)).toEqual([packHexColor("#00ff00")]);
    expect(seen(1, 0)).toEqual([packHexColor("#112233")]);
    // Zoomed out the lines are a tint, which the status bar tells the user.
    const all = { minX: -1e9, minY: -1e9, maxX: 1e9, maxY: 1e9 };
    expect(tintedOnGpu(l, b, 0.1, new Set(), all)).toBe(true);
    expect(tintedOnGpu(l, b, 0.1, new Set([l.layer[1]]), all)).toBe(false);
    expect(tintedOnGpu(l, b, 10, new Set(), all)).toBe(false);
  });
});
