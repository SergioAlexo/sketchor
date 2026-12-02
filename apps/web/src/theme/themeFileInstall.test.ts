import { describe, expect, it } from "vitest";
import { DEFAULT_DARK, themeBundleFor, themeFromTokens } from "@sketchor/core";
import { isThemeFileName, parseThemeFile, parseThemeFileText } from "./themeFileInstall";

const file = themeFromTokens({ ...DEFAULT_DARK, ui: { ...DEFAULT_DARK.ui, accent: "#ff8800" } }, "dark", { name: "Orange" });

describe("theme file install", () => {
  it("accepts a bare theme file (what the editor exports)", () => {
    const r = parseThemeFileText(JSON.stringify(file));
    expect(r.ok && r.titles).toEqual(["Orange"]);
  });
  it("accepts a theme-only bundle", () => {
    const r = parseThemeFileText(JSON.stringify(themeBundleFor(file)));
    expect(r.ok && r.titles).toEqual(["Orange"]);
  });
  it("explains an invalid theme, and says unrelated JSON is not a theme", () => {
    const bad = parseThemeFileText(JSON.stringify({ ...file, tokens: { ui: { bg: "url(x)" } } }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.notATheme).toBe(false);
    const other = parseThemeFileText('{"hello":1}');
    expect(!other.ok && other.notATheme).toBe(true);
    expect(parseThemeFileText("nope").ok).toBe(false);
  });
  it("recognises theme file names", () => {
    expect(isThemeFileName("nord.sketchor-theme.json")).toBe(true);
    expect(isThemeFileName("drawing.dxf")).toBe(false);
  });
});

// TH-04: the editor's zip package installs by drop like the JSON forms do; other zips are not taken for themes.
describe("theme zip files", () => {
  it("recognises the package name and parses a dropped package", async () => {
    expect(isThemeFileName("ocean.sketchor-theme.zip")).toBe(true);
    expect(isThemeFileName("parts.zip")).toBe(false);
    const { themeBundleFor, themeBundleToZip } = await import("@sketchor/core");
    const bytes = await themeBundleToZip(themeBundleFor({ id: "ocean", name: "Ocean", base: "dark", tokens: {} } as never));
    const file = { name: "ocean.sketchor-theme.zip", arrayBuffer: async () => bytes.slice().buffer, text: async () => "" } as unknown as File;
    const r = await parseThemeFile(file);
    expect(r.ok && r.titles).toEqual(["Ocean"]);
    const bad = await parseThemeFile({ name: "x.sketchor-theme.zip", arrayBuffer: async () => new Uint8Array([1, 2]).buffer } as unknown as File);
    expect(bad.ok).toBe(false);
  });
});
