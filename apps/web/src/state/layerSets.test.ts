/**
 * These sets decide what a click may grab. A locked background that can still
 * be selected gets dragged by accident; an overlay that reuses a layer name
 * mixes its geometry into the drawing it was meant to be compared with.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_LAYER, type Entity } from "@sketchor/core";
import { freeUntitledName, hiddenLayers, isPickable, lockedLayers, sameLayers, uniqueLayerName, type Layer } from "./layerSets";

const layers: Layer[] = [
  { name: DEFAULT_LAYER, visible: true },
  { name: "Hidden", visible: false },
  { name: "Trace", visible: true, locked: true },
  { name: "Cut", visible: true, locked: false },
];

describe("hidden and locked layers", () => {
  it("lists each by its own flag", () => {
    expect([...hiddenLayers(layers)]).toEqual(["Hidden"]);
    expect([...lockedLayers(layers)]).toEqual(["Trace"]);
  });

  it("lets a click take only what is visible and unlocked; no layer means the default one", () => {
    const on = (layer?: string): Entity => ({ id: "e", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 }, ...(layer ? { layer } : {}) });
    const ok = (e: Entity) => isPickable(e, hiddenLayers(layers), lockedLayers(layers));
    expect([ok(on()), ok(on("Cut")), ok(on("Hidden")), ok(on("Trace"))]).toEqual([true, true, false, false]);
    expect(isPickable(on(), new Set([DEFAULT_LAYER]), new Set())).toBe(false);
  });
});

describe("sameLayers", () => {
  it("treats an absent lock as unlocked, and sees every other change", () => {
    const copy = layers.map((l) => ({ ...l, locked: !!l.locked }));
    expect(sameLayers(layers, copy)).toBe(true);
    expect(sameLayers(layers, copy.slice(1))).toBe(false);
    expect(sameLayers(layers, [...copy].reverse())).toBe(false);
    for (const change of [{ name: "x" }, { visible: false }, { locked: true }]) expect(sameLayers(layers, [{ ...copy[0]!, ...change }, ...copy.slice(1)])).toBe(false);
  });
});

describe("free names", () => {
  it("numbers an overlay layer from (2) and fills gaps", () => {
    expect(uniqueLayerName("rev B", ["0"])).toBe("rev B");
    expect(uniqueLayerName("rev B", ["rev B"])).toBe("rev B (2)");
    expect(uniqueLayerName("rev B", ["rev B", "rev B (2)", "rev B (4)"])).toBe("rev B (3)");
  });

  it("gives a new tab the lowest free number", () => {
    expect(freeUntitledName([])).toBe("Untitled-1");
    expect(freeUntitledName(["Untitled-1", "Untitled-3"])).toBe("Untitled-2");
  });
});
