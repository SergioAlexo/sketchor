import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Bindings are the user's own data, kept between launches. A key taken from the wrong action is noticed only when a
 * familiar shortcut stops working, so sharing and stealing of keys is pinned here.
 */
const store = new Map<string, string>();
const load = async () => {
  vi.resetModules();
  return import("./keybindings");
};

beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

describe("shortcuts shared between tabs", () => {
  it("has no default key used twice where both actions work", async () => {
    const { ACTIONS, DEFAULT_BINDINGS, scopeOf } = await load();
    const clashes = ACTIONS.flatMap((a, i) =>
      ACTIONS.slice(i + 1)
        .filter((b) => DEFAULT_BINDINGS[a.id] && DEFAULT_BINDINGS[a.id] === DEFAULT_BINDINGS[b.id])
        .filter((b) => scopeOf(a.id) === scopeOf(b.id) || [scopeOf(a.id), scopeOf(b.id)].includes("everywhere"))
        .map((b) => `${a.id} / ${b.id}`),
    );
    expect(clashes).toEqual([]);
  });

  it("lets a 3D and a 2D action hold one key, but not two of the same kind", async () => {
    const { useKeybindings } = await load();
    useKeybindings.getState().setBinding("model.isoFocus", "l");
    expect(useKeybindings.getState().bindings["tool.line"]).toBe("l");
    useKeybindings.getState().setBinding("model.unhideLast", "l");
    expect(useKeybindings.getState().bindings["model.isoFocus"]).toBe("");
    useKeybindings.getState().setBinding("app.shortcuts", "l");
    expect(useKeybindings.getState().bindings["tool.line"]).toBe("");
    expect(useKeybindings.getState().bindings["model.unhideLast"]).toBe("");
  });

  it("does not give a new action a key the user had already assigned", async () => {
    store.set("sketchor.keybindings.v1", JSON.stringify({ "app.shortcuts": "y", "tool.block": "b" }));
    const { useKeybindings } = await load();
    const { bindings } = useKeybindings.getState();
    expect(bindings["app.shortcuts"]).toBe("y");
    expect(bindings["model.hideUnderCursor"]).toBe("");
    expect(bindings["model.isoFocus"]).toBe("b");
  });
});
