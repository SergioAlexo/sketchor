// @vitest-environment jsdom
/**
 * View mode is a promise that looking at a file cannot change it. What breaks
 * if this regresses: hiding a layer to see better makes the app ask about
 * unsaved changes, real edits stop being tracked, or Back throws the app into
 * the background while a panel is open.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveSession, useApp } from "../state/store";
import { useViewMode } from "./viewMode";
import { viewerBack } from "./viewerBack";

afterEach(() => {
  useViewMode.setState({ enabled: false, panel: null });
  useApp.setState({ tool: "select", measurement: null });
  getActiveSession().dirty = false;
  delete (window as { SketchorAndroid?: unknown }).SketchorAndroid;
});

describe("view mode", () => {
  it("is where the Android app starts, and only that", async () => {
    expect(useViewMode.getState().enabled).toBe(false);
    Object.assign(window, { SketchorAndroid: {} });
    vi.resetModules();
    expect((await import("./viewMode")).useViewMode.getState().enabled).toBe(true);
  });

  it("hides a layer without marking the file unsaved; the editor still does", () => {
    const app = useApp.getState();
    app.addLayer();
    getActiveSession().dirty = false;
    const name = useApp.getState().activeLayer;
    const visible = () => useApp.getState().layers.find((l) => l.name === name)!.visible;
    useViewMode.getState().setEnabled(true);
    app.toggleLayer(name);
    expect([visible(), getActiveSession().dirty]).toEqual([false, false]);
    useViewMode.getState().setEnabled(false);
    app.toggleLayer(name);
    expect([visible(), getActiveSession().dirty]).toEqual([true, true]);
  });

  it("keeps edits made before viewing unsaved", () => {
    const app = useApp.getState();
    app.addLayer();
    useViewMode.getState().setEnabled(true);
    app.toggleLayer(useApp.getState().activeLayer);
    expect(getActiveSession().dirty).toBe(true);
  });
});

describe("Back", () => {
  it("closes the panel, clears the measurement, leaves measuring, then lets the app go", () => {
    useViewMode.setState({ enabled: true, panel: "layers" });
    useApp.setState({ tool: "measure", measurement: { kind: "distance", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } } });
    expect(viewerBack()).toBe(true);
    expect(useViewMode.getState().panel).toBeNull();
    expect(viewerBack()).toBe(true);
    expect(useApp.getState().measurement).toBeNull();
    expect(viewerBack()).toBe(true);
    expect(useApp.getState().tool).toBe("pan");
    expect(viewerBack()).toBe(false);
  });

  it("stays out of the way in the editor", () => {
    useApp.setState({ tool: "measure" });
    expect(viewerBack()).toBe(false);
    expect(useApp.getState().tool).toBe("measure");
  });
});
