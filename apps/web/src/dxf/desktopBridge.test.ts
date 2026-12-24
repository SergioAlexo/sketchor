// @vitest-environment jsdom
/**
 * TH-05: a theme file double-clicked in Explorer reaches the app as an
 * `open-theme` event. Files arrive from anywhere, so nothing may change until
 * the user says yes, and a broken file has to say why instead of doing nothing.
 */
import { DEFAULT_DARK } from "@sketchor/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { useTheme } from "../theme/themeStore";
import { initDesktopFileOpen } from "./desktopBridge";

const theme = { id: "night", name: "Night", base: "dark", tokens: { ui: { bg: DEFAULT_DARK.ui.bg } } };
const listeners = new Map<string, (e: { payload: unknown }) => void>();
let file = "";
const read = vi.fn(async () => new TextEncoder().encode(file).buffer);
const open = async (name: string) => {
  listeners.get("open-theme")!({ payload: { name, path: `C:\\x\\${name}` } });
  await vi.waitFor(() => expect(read).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
};

describe("opening a theme file from the desktop", () => {
  beforeEach(() => {
    localStorage.clear();
    read.mockClear();
    useApp.getState().setSaveNotice(null);
    useTheme.getState().setSetting("dark");
    (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
      core: { invoke: read },
      event: { listen: async (name: string, fn: (e: { payload: unknown }) => void) => listeners.set(name, fn) },
    };
    initDesktopFileOpen();
    file = JSON.stringify(theme);
  });

  it("asks first, and does nothing on no", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await open("night.sketchor-theme");
    expect(confirm.mock.calls[0][0]).toContain("Night");
    expect(useTheme.getState().setting).toBe("dark");
    expect(JSON.stringify({ ...localStorage })).not.toContain("night");
  });

  it("installs and switches on yes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await open("night.sketchor-theme.json");
    expect(useTheme.getState().setting).toMatch(/^custom:.*night$/);
  });

  it("reports a file that is not a theme without asking", async () => {
    const confirm = vi.spyOn(window, "confirm").mockClear();
    file = "not json";
    await open("bad.sketchor-theme");
    expect(confirm).not.toHaveBeenCalled();
    expect(useApp.getState().saveNotice?.kind).toBe("error");
    expect(useTheme.getState().setting).toBe("dark");
  });
});
