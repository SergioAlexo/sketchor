// @vitest-environment jsdom
/**
 * Why this is worth testing: a mistake here either shows one plugin's saved
 * data to another, or loses the nest jobs and load plans people have saved.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateManifest } from "@sketchor/core";
import { deleteStorage, migratePluginStorage, readStorage, storageKeys, writeStorage } from "./pluginStorage";

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

const legacy = (rest: string, value: unknown) => localStorage.setItem(`sketchor.plugin.${rest}`, JSON.stringify(value));

describe("namespaces", () => {
  it("keeps com.a out of com.a.b's data, and the other way round", () => {
    writeStorage("com.a.b", "k", "secret");
    const keys = ["b.k", "b/k", ".b/k", "/com.a.b/k", "../com.a.b/k"];
    for (const key of keys) {
      expect(readStorage("com.a", key)).toBeUndefined();
      deleteStorage("com.a", key);
      writeStorage("com.a", key, "other");
    }
    expect(readStorage("com.a.b", "k")).toBe("secret");
    expect(storageKeys("com.a.b")).toEqual(["k"]);
    expect(storageKeys("com.a").sort()).toEqual([...keys].sort());
    expect(storageKeys("com")).toEqual([]);
  });

  it("relies on ids never containing the separator", () => {
    const check = (id: string) =>
      validateManifest({ id, version: "1.0.0", name: "X", engines: { sketchor: "^0.1.0" }, main: "x.js" }).ok;
    expect(check("com.a")).toBe(true);
    expect(check("com.a/b")).toBe(false);
  });
});

describe("moving data saved in the old layout", () => {
  it("gives each entry to its plugin, the longest id first, and leaves nothing behind", () => {
    legacy("com.a.k", 1);
    legacy("com.a.view.zoom", 2);
    legacy("com.a.b.k", { secret: true });
    migratePluginStorage(["com.a", "com.a.b"]);
    expect(readStorage("com.a", "k")).toBe(1);
    expect(readStorage("com.a", "view.zoom")).toBe(2);
    expect(readStorage("com.a.b", "k")).toEqual({ secret: true });
    expect(storageKeys("com.a").sort()).toEqual(["k", "view.zoom"]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith("sketchor.plugin."))).toEqual([]);
  });

  it("does not hand an unknown plugin's data to one installed later", () => {
    legacy("com.gone.k", "private");
    migratePluginStorage(["com.a"]);
    migratePluginStorage(["com.a", "com"]);
    expect(storageKeys("com")).toEqual([]);
    expect(localStorage.getItem("sketchor.plugin.com.gone.k")).toBe('"private"');
  });

  it("leaves the app's own settings and the list of installed plugins alone", () => {
    localStorage.setItem("sketchor.plugins.installed", "[]");
    localStorage.setItem("sketchor.theme.v1", "dark");
    migratePluginStorage(["com.a", "s"]);
    expect(localStorage.getItem("sketchor.plugins.installed")).toBe("[]");
    expect(localStorage.getItem("sketchor.theme.v1")).toBe("dark");
  });

  it("keeps newer data, and loses nothing when the store is full", () => {
    legacy("com.a.k", "old");
    const real = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      if (k.startsWith("sketchor.pluginData/")) throw new DOMException("full", "QuotaExceededError");
      real.call(this, k, v);
    });
    migratePluginStorage(["com.a"]);
    expect(localStorage.getItem("sketchor.plugin.com.a.k")).toBe('"old"');
    full.mockRestore();
    migratePluginStorage(["com.a"]);
    expect(readStorage("com.a", "k")).toBe("old");

    localStorage.clear();
    legacy("com.a.k", "old");
    writeStorage("com.a", "k", "new");
    migratePluginStorage(["com.a"]);
    expect(readStorage("com.a", "k")).toBe("new");
  });
});
