// @vitest-environment jsdom
/** The one place a sandboxed plugin's words become actions: its storage is its own, and an unknown request is an error. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ bus: { locked: false, execute: vi.fn() } }));
vi.mock("../../state/store", () => ({
  bus: store.bus,
  doc: { revision: 3 },
  openNamedTab: vi.fn(),
  useApp: { getState: () => ({ syncLayersFromDoc: vi.fn(), pluginHighlights: {} }), subscribe: vi.fn() },
}));

import { dispatchCall, dispatchPost, dispatchSubscribe } from "./hostMethods";

const a = { pluginId: "com.a.tool" };
const b = { pluginId: "com.b.tool" };

beforeEach(() => {
  localStorage.clear();
  store.bus.locked = false;
  store.bus.execute.mockClear();
});

describe("storage", () => {
  it("gives back what was stored, and forgets what was deleted", async () => {
    const value = { rows: [1, 2], note: "ü" };
    await dispatchCall(a, "storage.set", ["k", value]);
    expect(await dispatchCall(a, "storage.get", ["k"])).toEqual(value);
    await dispatchCall(a, "storage.delete", ["k"]);
    expect(await dispatchCall(a, "storage.get", ["k"])).toBeUndefined();
  });

  it("keeps one plugin's keys from another, and the app's own settings from both", async () => {
    localStorage.setItem("sketchor.theme.v1", "dark");
    await dispatchCall(a, "storage.set", ["k", "a's"]);
    expect(await dispatchCall(b, "storage.get", ["k"])).toBeUndefined();
    await dispatchCall(b, "storage.delete", ["k"]);
    expect(await dispatchCall(a, "storage.get", ["k"])).toBe("a's");
    expect(await dispatchCall(a, "storage.keys", [])).toEqual(["k"]);
    expect(await dispatchCall(b, "storage.keys", [])).toEqual([]);
    expect(await dispatchCall(b, "storage.get", ["../../sketchor.theme.v1"])).toBeUndefined();
  });
});

describe("document.apply", () => {
  const add = { type: "add-entity", entity: { id: "p", type: "point", p: { x: 0, y: 0 } } };

  it("is one undo step whatever the number of commands", async () => {
    expect(await dispatchCall(a, "document.apply", [[add, { type: "delete-entities", ids: ["p"] }]])).toBe(3);
    expect(store.bus.execute).toHaveBeenCalledOnce();
  });

  it("changes nothing when one command is bad, or editing is locked", async () => {
    await expect(dispatchCall(a, "document.apply", [[add, { type: "nope" }]])).rejects.toThrow(/invalid command/);
    await expect(dispatchCall(a, "document.apply", ["add"])).rejects.toThrow(/array/);
    store.bus.locked = true;
    await expect(dispatchCall(a, "document.apply", [[add]])).rejects.toThrow(/Unlock/);
    expect(store.bus.execute).not.toHaveBeenCalled();
  });
});

it("refuses a method it doesn't know, and file access outside the desktop app", async () => {
  await expect(dispatchCall(a, "document.erase", [])).rejects.toThrow(/document\.erase/);
  await expect(dispatchCall(a, "__proto__", [])).rejects.toThrow();
  expect(() => dispatchSubscribe(a, "nope", [], () => {})).toThrow(/nope/);
  expect(() => dispatchPost(a, "nope", [])).toThrow(/nope/);
  await expect(dispatchCall(a, "filesystem.readFile", ["/etc/passwd"])).rejects.toThrow(/desktop/);
});
