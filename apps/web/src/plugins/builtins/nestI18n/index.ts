import { EN, type NestStrings } from "./en";
import { ES } from "./es";
import { UK } from "./uk";

/**
 * The Sheet Nesting panel's languages (RN-52). The panel is a sandboxed iframe
 * with its own CSP, so it cannot import these: `sheetNestingPanel.ts` writes
 * the whole table into the panel's script. Adding a language = one file typed
 * as `NestStrings`, an entry in both records below.
 */
export const NEST_LOCALES: Record<string, NestStrings> = { en: EN, uk: UK, es: ES };

/** Each language in its own words, for the picker. */
export const NEST_LANGUAGE_NAMES: Record<string, string> = { en: "English", uk: "Українська", es: "Español" };

/** A stored or posted language choice: a known code, or "" for "follow the system". */
export function parseNestLanguage(v: unknown): string {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(NEST_LOCALES, v) ? v : "";
}

/** JSON that is safe inside a <script> element (no "</script>", no line separators older engines reject). */
export function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
