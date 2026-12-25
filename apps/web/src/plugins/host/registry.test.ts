// @vitest-environment jsdom
/**
 * The marketplace's trust gate end to end: whatever a registry serves, a plugin
 * only starts after its signature checks out and the user said yes, and only
 * with permissions its manifest asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundleMessage, bytesToBase64, type PluginManifest, type SignedBundle } from "@sketchor/core";

const loadPlugin = vi.hoisted(() => vi.fn(async (_: { permissions: string[] }) => {}));
vi.mock("../index", () => ({ loadPlugin, stopPlugin: vi.fn() }));

import { HOST_API_VERSION } from "./engine";
import type { InstallPrompt } from "./install";
import { getInstalled } from "./pluginStore";
import { fetchRegistry, installFromRegistry, withStatus, type RegistryEntry } from "./registry";

const INDEX = "https://registry.example/v1/index.json";
const entry: RegistryEntry = { id: "com.example.x", name: "X", version: "1.0.0", bundle: "bundles/x.json" };
const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({
  id: "com.example.x", name: "X", version: "1.0.0", main: "plugin.js", engines: { sketchor: `^${HOST_API_VERSION}` }, permissions: ["read-document"], ...over,
});

async function sign(m: PluginManifest): Promise<SignedBundle> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const body = { manifest: JSON.stringify(m), code: "export default {}" };
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, bundleMessage(body)));
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { ...body, signature: bytesToBase64(signature), publicKey: bytesToBase64(publicKey) };
}

const serve = (body: unknown, status = 200) => {
  const f = vi.fn(async (_url: string) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", f);
  return f;
};
const yes: InstallPrompt = async (info) => ({ approve: true, grantedPermissions: info.permissions });

beforeEach(() => {
  localStorage.clear();
  loadPlugin.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("installFromRegistry", () => {
  it("installs a signed plugin the user approved, from beside the index", async () => {
    const f = serve(await sign(manifest()));
    expect(await installFromRegistry(entry, yes, INDEX)).toEqual({ ok: true, pluginId: "com.example.x" });
    expect(f.mock.calls[0][0]).toBe("https://registry.example/v1/bundles/x.json");
    expect(loadPlugin).toHaveBeenCalledOnce();
    expect(getInstalled("com.example.x")?.origin).toBe("registry");
  });

  it("never asks about or starts one that is tampered with, unsigned, signed by another key, too new or unreadable", async () => {
    const good = await sign(manifest());
    const other = await sign(manifest());
    const bad: unknown[] = [
      { ...good, code: "steal()" },
      { ...good, signature: "" },
      { ...good, publicKey: other.publicKey },
      await sign(manifest({ engines: { sketchor: "^99.0.0" } })),
      { ...good, manifest: "{" },
      "<html>not found</html>",
    ];
    const prompt = vi.fn(yes);
    for (const bundle of bad) {
      serve(bundle);
      expect(await installFromRegistry(entry, prompt, INDEX)).toMatchObject({ ok: false });
    }
    serve(good, 404);
    expect(await installFromRegistry(entry, prompt, INDEX)).toMatchObject({ ok: false });
    expect(prompt).not.toHaveBeenCalled();
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(getInstalled("com.example.x")).toBeUndefined();
  });

  it("stores nothing when the user says no", async () => {
    serve(await sign(manifest()));
    expect(await installFromRegistry(entry, async () => ({ approve: false, grantedPermissions: [] }), INDEX)).toMatchObject({ ok: false });
    expect(getInstalled("com.example.x")).toBeUndefined();
  });

  it("grants nothing the manifest did not ask for", async () => {
    serve(await sign(manifest()));
    await installFromRegistry(entry, async () => ({ approve: true, grantedPermissions: ["read-document", "network", "write-document"] }), INDEX);
    expect(loadPlugin.mock.calls[0][0].permissions).toEqual(["read-document"]);
  });
});

describe("the registry index", () => {
  it("skips unusable entries and refuses something that is not an index", async () => {
    serve({ plugins: [entry, null, { id: 5, bundle: "x" }, { id: "no-bundle" }] });
    expect(await fetchRegistry(INDEX)).toEqual([entry]);
    serve({ nope: true });
    await expect(fetchRegistry(INDEX)).rejects.toThrow();
    serve({}, 500);
    await expect(fetchRegistry(INDEX)).rejects.toThrow();
  });

  it("offers an update only for a newer version of something installed", async () => {
    serve(await sign(manifest({ version: "1.9.0" })));
    await installFromRegistry(entry, yes, INDEX);
    const status = (version: string, id = entry.id) => withStatus([{ ...entry, id, version }])[0];
    expect(status("1.10.0")).toMatchObject({ installedVersion: "1.9.0", updateAvailable: true });
    expect(status("1.9.0").updateAvailable).toBe(false);
    expect(status("1.0.0").updateAvailable).toBe(false);
    expect(status("9.0.0", "com.example.other")).toMatchObject({ installedVersion: undefined, updateAvailable: false });
  });
});
