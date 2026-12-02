import { unzip } from "../mesh/parse2";
import { writeZip } from "../mesh/zipWrite";
import type { ThemeBundle } from "./themeBundle";

/**
 * TH-04: a theme-only plugin bundle as a `.zip` - `manifest.json` at the root plus every theme file at the path the
 * manifest names - the form a theme is shared or attached in. Reading is the inverse; `loadThemeBundle` stays the
 * gate for what it contains. Neither direction throws.
 */

const MAX_FILES = 64;
const MAX_TEXT = 1_000_000;

/** The bundle as zip bytes. */
export async function themeBundleToZip(bundle: ThemeBundle): Promise<Uint8Array> {
  const files: Record<string, string> = { "manifest.json": bundle.manifest };
  for (const [path, text] of Object.entries(bundle.themes)) if (path !== "manifest.json") files[path] = text;
  return writeZip(files);
}

/** A zip -> theme bundle: `manifest.json` (root, or a single top folder as some zip tools add) and its `.json` theme files. */
export async function themeBundleFromZip(bytes: Uint8Array): Promise<{ bundle: ThemeBundle } | { error: string }> {
  let entries: Map<string, Uint8Array>;
  try {
    entries = await unzip(bytes);
  } catch {
    return { error: "That file isn't a readable zip." };
  }
  const names = [...entries.keys()].filter((n) => !n.endsWith("/"));
  const manifestPath = names.find((n) => n === "manifest.json") ?? names.find((n) => /^[^/]+\/manifest\.json$/.test(n));
  if (!manifestPath) return { error: "The zip has no manifest.json." };
  const prefix = manifestPath.slice(0, manifestPath.length - "manifest.json".length);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const text = (b: Uint8Array) => decoder.decode(b.length > MAX_TEXT ? b.subarray(0, MAX_TEXT) : b);
  const themes: Record<string, string> = {};
  let count = 0;
  for (const n of names) {
    if (n === manifestPath || !n.startsWith(prefix) || !/\.json$/i.test(n)) continue;
    if (++count > MAX_FILES) return { error: `The zip holds more than ${MAX_FILES} theme files.` };
    themes[n.slice(prefix.length)] = text(entries.get(n)!);
  }
  return { bundle: { manifest: text(entries.get(manifestPath)!), themes } };
}
