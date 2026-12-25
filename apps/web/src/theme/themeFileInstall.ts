import { isThemeBundle, loadThemeBundle, themeBundleFor, themeBundleFromZip, validateTheme, type ThemeBundle } from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * TH-05: what a dropped or picked file means as a theme. A theme-only plugin
 * bundle (manifest + themes) is used as is; a bare theme file
 * (`.sketchor-theme.json`, what the editor exports) is wrapped in a generated
 * manifest. Either way `loadThemeBundle` is the gate — nothing is installed
 * from here, the caller confirms first.
 */
export type ThemeFileParse =
  | { ok: true; bundle: ThemeBundle; titles: string[] }
  | { ok: false; reason: string; notATheme: boolean };

export const isThemeFileName = (name: string): boolean => /\.sketchor-theme(\.json|\.zip)?$/i.test(name);

/** TH-04: a picked or dropped theme file of either form - the editor's `.sketchor-theme.zip` package or JSON text. */
export async function parseThemeFile(file: File): Promise<ThemeFileParse> {
  if (!/\.zip$/i.test(file.name)) return parseThemeFileText(await file.text());
  const z = await themeBundleFromZip(new Uint8Array(await file.arrayBuffer()));
  if ("error" in z) return { ok: false, reason: coreText(z.error), notATheme: false };
  const r = loadThemeBundle(z.bundle);
  if (!r.ok) return { ok: false, reason: r.errors.map(coreText).join("; "), notATheme: false };
  return { ok: true, bundle: z.bundle, titles: r.themes.map((t) => t.title) };
}

export function parseThemeFileText(text: string): ThemeFileParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: t("common.badJson"), notATheme: true };
  }
  let bundle: ThemeBundle;
  if (isThemeBundle(parsed)) {
    bundle = parsed;
  } else if (parsed && typeof parsed === "object" && "base" in parsed && "tokens" in parsed) {
    const v = validateTheme(parsed);
    if (!v.ok) return { ok: false, reason: v.issues.map((i) => coreText(`${i.path} ${i.message}`.trim())).join("; "), notATheme: false };
    bundle = themeBundleFor(v.theme);
  } else {
    return { ok: false, reason: t("theme.notATheme"), notATheme: true };
  }
  const r = loadThemeBundle(bundle);
  if (!r.ok) return { ok: false, reason: r.errors.map(coreText).join("; "), notATheme: false };
  return { ok: true, bundle, titles: r.themes.map((t) => t.title) };
}
