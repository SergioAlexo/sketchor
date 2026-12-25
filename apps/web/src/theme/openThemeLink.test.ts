// @vitest-environment jsdom
/** Why: the rules are tested in themeLink.test.ts; this is the real app behind them, from the link to the applied theme. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { openThemeLink } from "./openThemeLink";
import { useTheme } from "./themeStore";

const FILE = "https://x.example/ocean.sketchor-theme.json";
const link = `sketchor://theme?theme=${encodeURIComponent(FILE)}`;
const ocean = { id: "ocean", name: "Ocean", version: "1.0.0", base: "dark", tokens: { ui: { accent: "#00aaff" } } };

const confirm = vi.fn((_: string) => true);
const fetchFn = vi.fn(async () => new Response(JSON.stringify(ocean)));

beforeEach(() => {
  confirm.mockReset().mockReturnValue(true);
  fetchFn.mockClear();
  vi.stubGlobal("fetch", fetchFn);
  vi.spyOn(window, "confirm").mockImplementation((m) => confirm(m ?? ""));
  useTheme.getState().setSetting("light");
});
afterEach(() => vi.unstubAllGlobals());

it("asks before the download and again, by name, before the install", async () => {
  await openThemeLink(link);
  expect(confirm.mock.calls.map(([m]) => m.split("\n")[0])).toEqual([
    "Download the theme file ocean.sketchor-theme.json from x.example?",
    "Install the unsigned theme Ocean and switch to it?",
  ]);
  expect(useTheme.getState().setting).toMatch(/^custom:.*ocean$/);
});

it("changes nothing after a no to either question", async () => {
  confirm.mockReturnValueOnce(false);
  await openThemeLink(link);
  expect(fetchFn).not.toHaveBeenCalled();
  confirm.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await openThemeLink(link);
  expect(useTheme.getState().setting).toBe("light");
});

it("says so when it won't follow a link, and ignores a second one while the first is open", async () => {
  await openThemeLink("sketchor://open?file=a.dxf");
  expect(confirm).not.toHaveBeenCalled();
  expect(useApp.getState().saveNotice?.kind).toBe("error");
  await Promise.all([openThemeLink(link), openThemeLink(link)]);
  expect(fetchFn).toHaveBeenCalledOnce();
});
