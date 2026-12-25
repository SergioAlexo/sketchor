/**
 * Why this is worth testing: the plugin list in the app offers these files. On
 * 0.x a new API minor refuses every older range, so a bump silently made the
 * sample impossible to install. If this fails after a bump, update the range in
 * the sample's manifest, raise its version and sign it again (`tools/sign-plugin.mjs`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateManifest, verifyBundleSignature, type SignedBundle } from "@sketchor/core";
import { satisfiesHostApi } from "./engine";
import type { RegistryIndex } from "./registry";

const dir = new URL("../../../public/sample-plugins/", import.meta.url);
const read = <T>(name: string): T => JSON.parse(readFileSync(fileURLToPath(new URL(name, dir)), "utf8")) as T;
const bundles = readdirSync(fileURLToPath(dir)).filter((f) => f.endsWith(".sketchor-plugin.json"));

describe("the plugins offered in the app", () => {
  it.each(bundles)("%s is signed, valid and runs on this API version", async (file) => {
    const bundle = read<SignedBundle>(file);
    const manifest = validateManifest(JSON.parse(bundle.manifest));
    expect(manifest.ok && satisfiesHostApi(manifest.manifest.engines.sketchor)).toBe(true);
    expect(await verifyBundleSignature(bundle)).toBe(true);
    expect(await verifyBundleSignature({ ...bundle, code: `${bundle.code} ` })).toBe(false);
  });

  it("are described as they are in the list", () => {
    const { plugins } = read<RegistryIndex>("registry.json");
    expect(plugins.length).toBeGreaterThan(0);
    for (const entry of plugins) {
      expect(bundles).toContain(entry.bundle);
      const manifest = JSON.parse(read<SignedBundle>(entry.bundle).manifest);
      expect(manifest).toMatchObject({ id: entry.id, version: entry.version, permissions: entry.permissions });
    }
  });
});
