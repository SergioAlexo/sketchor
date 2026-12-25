// @vitest-environment jsdom
/**
 * Where the key is kept is a promise made in the panel: this session only, unless the box was ticked. If this
 * regresses, a key stays on a shared computer after its owner was told it would not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useApp } from "../state/store";
import { doc } from "../state/store";
import { forgetApiKey, keyGeneration, looksLikeKey, readApiKey, setApiKey, useKeyStatus } from "./apiKey";

const KEY = "test-key-not-real-0000";
const stored = () => JSON.stringify({ ...localStorage });

beforeEach(() => {
  forgetApiKey();
  localStorage.clear();
});

describe("the API key", () => {
  it("is kept for the session only by default", () => {
    expect(setApiKey(` ${KEY}\n`, false)).toBe(true);
    expect(readApiKey()).toBe(KEY);
    expect(useKeyStatus.getState().state).toBe("session");
    expect(stored()).not.toContain(KEY);
  });

  it("is on the device only when asked, and gone from both places when forgotten", () => {
    setApiKey(KEY, true);
    expect(useKeyStatus.getState().state).toBe("device");
    expect(stored()).toContain(KEY);
    const before = keyGeneration();
    forgetApiKey();
    expect([readApiKey(), useKeyStatus.getState().state, stored()]).toEqual([null, "none", "{}"]);
    expect(keyGeneration()).not.toBe(before);
  });

  it("leaves the device when it is replaced by one for the session", () => {
    setApiKey(KEY, true);
    setApiKey(`${KEY}-b`, false);
    expect(stored()).not.toContain(KEY);
  });

  it("says 'session' when the device would not store it", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    setApiKey(KEY, true);
    spy.mockRestore();
    expect(useKeyStatus.getState().state).toBe("session");
  });

  it("is in no store, no drawing and nothing on window", () => {
    setApiKey(KEY, false);
    const seen = new WeakSet();
    const text = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (typeof x === "object" && x !== null ? (seen.has(x) ? undefined : (seen.add(x), x)) : x));
    for (const v of [useApp.getState(), useKeyStatus.getState(), doc.toJSON(), (window as unknown as { sketchor?: object }).sketchor ?? {}]) expect(text(v)).not.toContain(KEY);
  });

  it("refuses what cannot be sent as a header", () => {
    for (const bad of ["", "short", "two words here", "ключ-ключ-ключ", "line\nbreak-inside"]) expect(looksLikeKey(bad), bad).toBe(false);
    expect(setApiKey("two words here", false)).toBe(false);
    expect(readApiKey()).toBeNull();
  });
});
