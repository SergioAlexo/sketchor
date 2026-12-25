import { create } from "zustand";
import en from "./locales/en.json";
import es from "./locales/es.json";
import uk from "./locales/uk.json";
import { FALLBACK_LOCALE, matchLocale, translate, type Catalogue, type MessageArgs } from "./messages";

/**
 * UX-01: `t(id, args)` and the language choice behind it.
 *
 * `locales/en.json` is the source of truth; an id is stable and never shown. Translations are whole sentences
 * with named arguments, so a language can put them in its own order. What is NOT translated: `data-testid`s,
 * metrics action ids, command-line words and anything written to a file.
 *
 * `App` subscribes to `useLocale`, so a switch repaints everything below it; the canvas pushes the tool prompt
 * again itself (`Viewport.tsx`). Don't call `t` at module level - it would freeze the start-up language.
 */

export type MessageId = keyof typeof en;

export const CATALOGUES: Readonly<Record<string, Catalogue>> = { en, uk, es };

export type LocaleSetting = "system" | "en" | "uk" | "es";

/** Languages by their own name. `reviewed: false` = machine translated, and the picker says so. */
export const LOCALES: { id: Exclude<LocaleSetting, "system">; name: string; reviewed: boolean }[] = [
  { id: "en", name: "English", reviewed: true },
  { id: "uk", name: "Українська", reviewed: false },
  { id: "es", name: "Español", reviewed: false },
];

const STORAGE_KEY = "sketchor.locale.v1";

function loadSetting(): LocaleSetting {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return LOCALES.find((l) => l.id === raw)?.id ?? "system";
  } catch {
    return "system";
  }
}

function saveSetting(setting: LocaleSetting): void {
  try {
    localStorage.setItem(STORAGE_KEY, setting);
  } catch {
    /* storage unavailable - the choice just won't survive a reload */
  }
}

function resolve(setting: LocaleSetting): string {
  if (setting !== "system") return setting;
  // Without a window (tests, workers) `navigator.languages` is the machine's, not a user's choice.
  if (typeof window === "undefined") return FALLBACK_LOCALE;
  return matchLocale(navigator.languages ?? [navigator.language], Object.keys(CATALOGUES));
}

/** Tells the browser what the page is written in (hyphenation, screen readers, "translate this page?"). */
function apply(locale: string): string {
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  return locale;
}

interface LocaleState {
  setting: LocaleSetting;
  /** The catalogue in use. */
  locale: string;
  setSetting: (setting: LocaleSetting) => void;
}

const initial = loadSetting();

export const useLocale = create<LocaleState>((set) => ({
  setting: initial,
  locale: apply(resolve(initial)),
  setSetting: (setting) => {
    saveSetting(setting);
    set({ setting, locale: apply(resolve(setting)) });
  },
}));

// Follow the browser's language list while "system" is chosen, without a reload.
if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (useLocale.getState().setting === "system") useLocale.setState({ locale: apply(resolve("system")) });
  });
}

/** The message for `id` in the current language. */
export function t(id: MessageId, args?: MessageArgs): string {
  return translate(CATALOGUES, useLocale.getState().locale, id, args) ?? id;
}

/** Like `t` for an id built from a constant defined elsewhere (a tool, a constraint kind): `fallback` is its English text there. */
export function tOr(id: string, fallback: string, args?: MessageArgs): string {
  return translate(CATALOGUES, useLocale.getState().locale, id, args) ?? fallback;
}
