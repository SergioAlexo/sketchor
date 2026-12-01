/**
 * TH-04 theme zip packages. A theme shared as a zip that will not install, or
 * one that installs half its files, wastes the author's work; a hostile or
 * broken zip must give a reason, never an exception.
 */
import { describe, expect, it } from "vitest";
import { writeZip } from "../mesh/zipWrite";
import { themeBundleFor } from "../themeAuthoring";
import { loadThemeBundle } from "./themeBundle";
import { themeBundleFromZip, themeBundleToZip } from "./themeZip";

const theme = { id: "ocean", name: "Ocean", base: "dark" as const, tokens: { ui: { accent: "#3399ff" } } };

describe("theme zip", () => {
  it("round-trips a bundle and the result still installs", async () => {
    const bundle = themeBundleFor(theme as never);
    const back = await themeBundleFromZip(await themeBundleToZip(bundle));
    expect("bundle" in back && back.bundle).toEqual(bundle);
    const loaded = "bundle" in back ? loadThemeBundle(back.bundle) : null;
    expect(loaded?.ok).toBe(true);
  });

  it("accepts a zip whose files sit in one top folder, as zip tools often make them", async () => {
    const bundle = themeBundleFor(theme as never);
    const files: Record<string, string> = { "ocean-theme/manifest.json": bundle.manifest };
    for (const [p, t] of Object.entries(bundle.themes)) files[`ocean-theme/${p}`] = t;
    const back = await themeBundleFromZip(await writeZip(files));
    expect("bundle" in back && back.bundle.themes).toEqual(bundle.themes);
  });

  it("gives a reason for a broken zip or one without a manifest", async () => {
    expect(await themeBundleFromZip(new Uint8Array([1, 2, 3]))).toHaveProperty("error");
    expect(await themeBundleFromZip(new Uint8Array(0))).toHaveProperty("error");
    expect(await themeBundleFromZip(await writeZip({ "themes/x.json": "{}" }))).toEqual({ error: "The zip has no manifest.json." });
  });
});
