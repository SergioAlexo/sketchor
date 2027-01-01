// @vitest-environment jsdom
/**
 * ST-01: the panel is a second handle on switches that live elsewhere. What can go wrong silently is a row wired to
 * the wrong store, a choice that is gone after a restart, or keys typed in the panel reaching the drawing behind it.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useViewPrefs3d } from "../model3d/viewPrefs3d";
import { useApp } from "../state/store";
import { useTheme } from "../theme/themeStore";
import { useTracking } from "../tools/tracking";
import { useTouchMode } from "../touchMode";
import { useGpuDrawing } from "../viewport/gpu/gpuDrawing";
import { useLocale } from "../i18n";
import { SettingsPanel } from "./SettingsPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const onClose = vi.fn();
const onShortcuts = vi.fn();
const el = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)!;
const click = (id: string) => act(() => el(id).click());
const choose = (id: string, value: string) =>
  act(() => {
    const select = el<HTMLSelectElement>(id);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  document.body.innerHTML = "<div id=root></div>";
  root = createRoot(document.getElementById("root")!);
  act(() => root.render(createElement(SettingsPanel, { open: true, onClose, onShortcuts })));
});
afterEach(() => act(() => root.unmount()));

describe("the settings panel", () => {
  it.each<[string, () => boolean]>([
    ["settings-touch", () => useTouchMode.getState().enabled],
    ["settings-autocon", () => useApp.getState().autoConstrain],
    ["settings-ortho", () => useTracking.getState().ortho],
    ["settings-polar", () => useTracking.getState().polar],
    ["settings-otrack", () => useTracking.getState().otrack],
    ["settings-command-line", () => useApp.getState().commandLine],
    ["settings-perspective", () => useViewPrefs3d.getState().perspective],
    ["settings-keep-up", () => useViewPrefs3d.getState().keepUp],
    ["gpu-drawing", () => useGpuDrawing.getState().enabled],
  ])("%s flips its own switch there and back, and shows it", (id, read) => {
    const before = read();
    expect(el<HTMLInputElement>(id).checked).toBe(before);
    click(id);
    expect(read()).toBe(!before);
    expect(el<HTMLInputElement>(id).checked).toBe(!before);
    click(id);
    expect(read()).toBe(before);
  });

  it("the lists set language, theme, unit, polar step and drawing mode", () => {
    choose("settings-unit", "in");
    expect(useApp.getState().displayUnit).toBe("in");
    choose("settings-polar-increment", "22.5");
    expect(useTracking.getState().polarIncrement).toBe(22.5);
    choose("settings-theme", "light");
    expect(useTheme.getState().setting).toBe("light");
    choose("settings-mode", "sketch");
    expect(useApp.getState()).toMatchObject({ drawingMode: "sketch", autoConstrain: true });
    expect(el<HTMLInputElement>("settings-autocon").checked).toBe(true);
    choose("settings-mode", "drafting");
    choose("settings-language", "es");
    expect(useLocale.getState().setting).toBe("es");
    act(() => useLocale.getState().setSetting("en"));
  });

  it("follows a change made elsewhere while it is open", () => {
    const before = useViewPrefs3d.getState().perspective;
    act(() => useViewPrefs3d.getState().toggle("perspective"));
    expect(el<HTMLInputElement>("settings-perspective").checked).toBe(!before);
    act(() => useViewPrefs3d.getState().toggle("perspective"));
  });

  it("keeps its keys from the drawing behind, and Esc closes it", () => {
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
    press("l");
    expect(onClose).not.toHaveBeenCalled();
    press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(behind).not.toHaveBeenCalled();
    window.removeEventListener("keydown", behind);
  });

  it("opening the command line from here leaves the keyboard here", () => {
    click("settings-command-line");
    expect(useApp.getState().commandLineFocus).toBe(false);
    click("settings-command-line");
  });
});
