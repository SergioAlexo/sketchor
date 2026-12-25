import { create } from "zustand";

/**
 * The user's own Anthropic API key. It lives in this module's closure and, only if they ask for it, in localStorage
 * of this device. It is deliberately not in a store, not on `window.sketchor`, and not in IndexedDB: plugin workers
 * share this origin and could read IndexedDB, but a worker has no localStorage and a plugin panel runs in an
 * opaque-origin frame. Only `api.ts` reads it; nothing may log it, put it in an error, or save it with a drawing.
 */
const STORAGE_KEY = "sketchor.assistant.key.v1";

let key: string | null = null;
let generation = 0;

/** What the interface may know: that there is a key and where it is kept, never the key. */
export const useKeyStatus = create<{ state: "none" | "session" | "device" }>(() => ({ state: "none" }));

try {
  key = localStorage.getItem(STORAGE_KEY);
  if (key) useKeyStatus.setState({ state: "device" });
} catch {
  // No storage here: the key is kept for the session only.
}

/** Whether this can be a key at all: one run of printable ASCII (anything else could not be sent as a header). */
export const looksLikeKey = (text: string): boolean => /^[\x21-\x7e]{8,}$/.test(text.trim());

/** Keeps the key for this session, and on this device too when `remember` is set. False when it cannot be a key. */
export function setApiKey(text: string, remember: boolean): boolean {
  if (!looksLikeKey(text)) return false;
  key = text.trim();
  generation += 1;
  let stored = false;
  try {
    localStorage.removeItem(STORAGE_KEY);
    if (remember) {
      localStorage.setItem(STORAGE_KEY, key);
      stored = true;
    }
  } catch {
    // Storage is full or blocked: the status below says "session", which is the truth.
  }
  useKeyStatus.setState({ state: stored ? "device" : "session" });
  return true;
}

export function forgetApiKey(): void {
  key = null;
  generation += 1;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was stored.
  }
  useKeyStatus.setState({ state: "none" });
}

/** For `api.ts` only. */
export const readApiKey = (): string | null => key;

/** Changes whenever the key does: a conversation started with one account cannot carry its thinking to another. */
export const keyGeneration = (): number => generation;
