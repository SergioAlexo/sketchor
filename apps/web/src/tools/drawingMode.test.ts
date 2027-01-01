// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadDraftingPrefs, modeDefaults, saveDraftingPrefs } from "./drawingMode";

describe("K-03 modeDefaults", () => {
  it("sketch turns auto-constraints and driving dims on", () => {
    expect(modeDefaults("sketch")).toEqual({ autoConstrain: true, drivingDims: true });
  });
  it("drafting turns both off", () => {
    expect(modeDefaults("drafting")).toEqual({ autoConstrain: false, drivingDims: false });
  });
});

describe("what is remembered between launches (ST-01)", () => {
  const KEY = "sketchor.drafting.v1";
  beforeEach(() => localStorage.clear());

  it("starts as before for someone who never changed anything", () => {
    expect(loadDraftingPrefs()).toEqual({ drawingMode: "drafting", autoConstrain: false, commandLine: false });
  });

  it("keeps auto-constraints switched against the mode", () => {
    const prefs = { drawingMode: "sketch", autoConstrain: false, commandLine: true } as const;
    saveDraftingPrefs(prefs);
    expect(loadDraftingPrefs()).toEqual(prefs);
  });

  it("reads damaged or strange storage as the defaults", () => {
    for (const bad of ["", "{", "null", "7", '{"drawingMode":"x","autoConstrain":"yes","commandLine":1}']) {
      localStorage.setItem(KEY, bad);
      expect(loadDraftingPrefs()).toEqual({ drawingMode: "drafting", autoConstrain: false, commandLine: false });
    }
  });

  it("the app's own switches save, and the next launch reads them", async () => {
    vi.resetModules();
    const first = (await import("../state/store")).useApp.getState();
    first.setDrawingMode("sketch");
    first.toggleCommandLine();
    vi.resetModules();
    const next = (await import("../state/store")).useApp.getState();
    expect(next).toMatchObject({ drawingMode: "sketch", autoConstrain: true, commandLine: true, commandLineFocus: false });
  });
});
