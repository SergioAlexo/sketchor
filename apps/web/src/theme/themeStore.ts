import { create } from "zustand";
import type { ThemeMode, ThemeTokens } from "@sketchor/core";
import { builtinTheme, contrastRatio, defaultTheme, parseColor, resolveTheme, toHex } from "@sketchor/core";
import { setCanvasTheme } from "../viewport/renderer";
import { getInstalledTheme } from "./installedThemes";

/**
 * Z-03: the one place a theme is chosen and pushed out to every surface —
 * `styles.css`'s `:root` variables (UI chrome), `viewport/renderer.ts`'s
 * canvas colours, and `model3d/modelScene.ts`'s stage/edge/highlight
 * colours. `localStorage` + manual load/save, same convention as
 * `keybindings.ts` (no zustand `persist` middleware in this codebase).
 */

/** A built-in mode, "system", a shipped theme `builtin:<id>` (TH-06), or an installed theme plugin's `custom:<pluginId>/<themeId>` (TH-02). */
export type ThemeSetting = ThemeMode | "system" | `builtin:${string}` | `custom:${string}`;

const isNamed = (v: unknown): v is `builtin:${string}` | `custom:${string}` =>
  typeof v === "string" && (v.startsWith("builtin:") || v.startsWith("custom:"));

/** The tokens and base mode a non-trivial setting names, or undefined when it's missing (an uninstalled theme). */
export function lookupTheme(setting: ThemeSetting): { tokens: ThemeTokens; base: ThemeMode } | undefined {
  if (setting.startsWith("builtin:")) {
    const file = builtinTheme(setting.slice(8));
    return file && { tokens: resolveTheme(file), base: file.base };
  }
  if (setting.startsWith("custom:")) {
    const t = getInstalledTheme(setting.slice(7));
    return t && { tokens: t.tokens, base: t.file.base };
  }
  return undefined;
}

const STORAGE_KEY = "sketchor.theme.v1";

function loadSetting(): ThemeSetting {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === "dark" || raw === "light" || raw === "system" || isNamed(raw) ? (raw as ThemeSetting) : "system";
  } catch {
    return "system";
  }
}

function saveSetting(setting: ThemeSetting): void {
  try {
    localStorage.setItem(STORAGE_KEY, setting);
  } catch {
    /* storage unavailable — the choice just won't survive a reload */
  }
}

/** Pure: a `ThemeSetting` plus whatever `prefers-color-scheme` says resolves to one real mode. Exported for testing without touching `matchMedia`. */
export function resolveMode(setting: ThemeSetting, systemPrefersDark: boolean): ThemeMode {
  if (isNamed(setting)) return lookupTheme(setting)?.base ?? (systemPrefersDark ? "dark" : "light");
  return setting === "system" ? (systemPrefersDark ? "dark" : "light") : (setting as ThemeMode);
}

function systemPrefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : true; // no media-query support (or SSR/tests): fall back to today's only theme
}

/** Writes `ui.*` (+ `danger`) as CSS custom properties on `:root`, and pushes `canvas.*`/`model3d.*` to the renderer/3D viewer. */
function applyTheme(tokens: ThemeTokens): void {
  setCanvasTheme(tokens.canvas);
  // model3d/modelScene.ts imports three.js, which the thumbnail worker and
  // every other non-3D code path would otherwise pull in — load it lazily so
  // picking a theme on a tab that never opens a model stays light.
  void import("../model3d/modelScene").then(({ setModel3dTheme }) => setModel3dTheme(tokens.model3d));
  if (typeof document === "undefined") return; // no DOM (a non-browser import) — CSS vars are skipped, canvas/3D theming above still applies
  const root = document.documentElement;
  // What the browser draws itself (scrollbars, dropdowns, checkboxes) follows the window colour, custom themes included.
  root.style.colorScheme = nativeScheme(tokens.ui.bg);
  root.style.setProperty("--bg", tokens.ui.bg);
  root.style.setProperty("--panel", tokens.ui.panel);
  root.style.setProperty("--border", tokens.ui.border);
  root.style.setProperty("--text", tokens.ui.text);
  root.style.setProperty("--text-dim", tokens.ui.textDim);
  root.style.setProperty("--accent", tokens.ui.accent);
  root.style.setProperty("--accent-soft", tokens.ui.accentSoft);
  root.style.setProperty("--danger", tokens.ui.danger);
  root.style.setProperty("--canvas-bg", tokens.canvas.bg);
  if (tokens.fonts?.mono) root.style.setProperty("--mono", tokens.fonts.mono);
}

/** The browser's own light or dark widgets, whichever stands on `bg`. */
export function nativeScheme(bg: string): ThemeMode {
  return (contrastRatio("#ffffff", bg) ?? 21) >= (contrastRatio("#000000", bg) ?? 0) ? "dark" : "light";
}

/** What "Follow system" switches between: one theme for each OS appearance (TH-03). Never itself "system". */
export interface SystemPair {
  dark: Exclude<ThemeSetting, "system">;
  light: Exclude<ThemeSetting, "system">;
}

const PAIR_KEY = "sketchor.theme.pair.v1";
const DEFAULT_PAIR: SystemPair = { dark: "dark", light: "light" };

/** Pure: the sides the user picked, and for the others the plain theme - or High Contrast when the OS asks for more contrast (`prefers-contrast`). */
export function pairFor(picked: Partial<SystemPair>, systemPrefersContrast: boolean): SystemPair {
  const unpicked: SystemPair = systemPrefersContrast ? { dark: "builtin:high-contrast", light: "builtin:high-contrast" } : DEFAULT_PAIR;
  return { ...unpicked, ...picked };
}

function systemPrefersContrast(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-contrast: more)").matches;
}

const isPairSetting = (v: unknown): v is SystemPair["dark"] => v === "dark" || v === "light" || isNamed(v);

/** The sides the user picked. Older versions stored both as soon as one was picked; both then count as picked. */
function loadPair(): Partial<SystemPair> {
  try {
    const raw = JSON.parse(localStorage.getItem(PAIR_KEY) ?? "null") as Partial<SystemPair> | null;
    return { ...(isPairSetting(raw?.dark) ? { dark: raw.dark } : {}), ...(isPairSetting(raw?.light) ? { light: raw.light } : {}) };
  } catch {
    return {};
  }
}

function savePair(pair: Partial<SystemPair>): void {
  try {
    localStorage.setItem(PAIR_KEY, JSON.stringify(pair));
  } catch {
    /* storage unavailable — the pairing just won't survive a reload */
  }
}

/** Pure: "system" becomes the paired theme for the current OS appearance; anything else is itself. */
export function effectiveSetting(setting: ThemeSetting, pair: SystemPair, systemPrefersDark: boolean): Exclude<ThemeSetting, "system"> {
  return setting === "system" ? (systemPrefersDark ? pair.dark : pair.light) : setting;
}

interface ThemeState {
  setting: ThemeSetting;
  /** Dark/light themes "system" switches between: `picked` over what the OS contrast setting suggests. */
  pair: SystemPair;
  /** The sides of `pair` the user chose; the OS contrast setting never replaces these. */
  picked: Partial<SystemPair>;
  /** A theme being previewed on hover — applied to the app but never saved. */
  previewing: ThemeSetting | null;
  resolved: ThemeMode;
  tokens: ThemeTokens;
  setSetting: (setting: ThemeSetting) => void;
  setPair: (pair: Partial<SystemPair>) => void;
  /** Shows `setting` live without choosing it; `null` snaps back to the chosen theme. */
  preview: (setting: ThemeSetting | null) => void;
  /** Shows an unsaved token set live (the theme editor); `null` snaps back to the chosen theme. */
  previewTokens: (tokens: ThemeTokens | null) => void;
}

function computeAndApply(setting: ThemeSetting, pair: SystemPair): { resolved: ThemeMode; tokens: ThemeTokens } {
  const effective = effectiveSetting(setting, pair, systemPrefersDark());
  const resolved = resolveMode(effective, systemPrefersDark());
  // An uninstalled custom theme falls back to its base mode's defaults.
  const tokens = lookupTheme(effective)?.tokens ?? defaultTheme(resolved);
  applyTheme(tokens);
  return { resolved, tokens };
}

const initialSetting = loadSetting();
const initialPicked = loadPair();
const initialPair = pairFor(initialPicked, systemPrefersContrast());

export const useTheme = create<ThemeState>((set, get) => ({
  setting: initialSetting,
  pair: initialPair,
  picked: initialPicked,
  previewing: null,
  ...computeAndApply(initialSetting, initialPair),
  setSetting: (setting) => {
    saveSetting(setting);
    set({ setting, previewing: null, ...computeAndApply(setting, get().pair) });
  },
  setPair: (partial) => {
    const picked = { ...get().picked, ...partial };
    savePair(picked);
    const pair = pairFor(picked, systemPrefersContrast());
    const { setting } = get();
    set({ pair, picked, previewing: null, ...computeAndApply(setting, pair) });
  },
  preview: (setting) => {
    const { setting: chosen, pair } = get();
    set({ previewing: setting, ...computeAndApply(setting ?? chosen, pair) });
  },
  previewTokens: (tokens) => {
    if (!tokens) {
      const { setting, pair } = get();
      set({ previewing: null, ...computeAndApply(setting, pair) });
      return;
    }
    applyTheme(tokens);
    set({ tokens });
  },
}));

/** What geometry without a colour of its own is drawn in, as the `#rrggbb` a native colour input can show. */
export function automaticColour(tokens: ThemeTokens): string {
  return toHex(parseColor(tokens.canvas.entity) ?? parseColor(defaultTheme("dark").canvas.entity)!);
}

// Live-follow the OS appearance and contrast while "system" is selected (e.g. sunset/sunrise schedules), without a page reload.
if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
  for (const query of ["(prefers-color-scheme: dark)", "(prefers-contrast: more)"]) {
    window.matchMedia(query).addEventListener("change", () => {
      const { setting, picked, previewing } = useTheme.getState();
      const pair = pairFor(picked, systemPrefersContrast());
      useTheme.setState({ pair, ...(setting === "system" && previewing === null ? computeAndApply(setting, pair) : {}) });
    });
  }
}
