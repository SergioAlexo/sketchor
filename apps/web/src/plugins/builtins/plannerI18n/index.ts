import { scriptJson } from "../nestI18n";
import { PANEL_MESSAGES_JS } from "../panelTranslate";
import { EN, type PlannerStrings } from "./en";
import { ES } from "./es";
import { UK } from "./uk";

export const PLANNER_LOCALES: Record<string, PlannerStrings> = { en: EN, uk: UK, es: ES };

/**
 * The language part of a planner panel's script (UX-01), to be written at the top of its `<script>`. The panel is in
 * the language Sketchor is set to and follows a change of it. It gives the panel:
 *
 * - `T.key` / `tr("key", vars)`: text of the current language, `vars.count` choosing the plural form; plain text,
 *   escape it before it goes into HTML;
 * - `tm(message)`: a finished English message from the plugin, translated;
 * - `nameOf(name)`: a seeded size name, translated; a name the user gave is returned as it is;
 * - `data-t`, `data-t-title`, `data-t-placeholder`, `data-t-label` attributes: the keys of an element's text,
 *   tooltip, placeholder and accessible name, filled in by `translatePage()`, also inside `<template>`s;
 * - `onLanguage(fn)`: called after a change, to repaint what the panel drew itself.
 */
export function plannerScript(panel: keyof PlannerStrings): string {
  const tables = Object.fromEntries(Object.entries(PLANNER_LOCALES).map(([code, strings]) => [code, strings[panel]]));
  return `
      const LOCALES = ${scriptJson(tables)};
      let lang = "en", T = LOCALES.en.t;
${PANEL_MESSAGES_JS}${PAGE_JS}`;
}

const PAGE_JS = String.raw`
      function tr(key, vars) {
        const text = T[key];
        return tf(typeof text === "string" ? text : text[new Intl.PluralRules(lang).select(vars.count)] || text.other, vars || {});
      }
      function nameOf(name) {
        const key = Object.keys(LOCALES.en.msg).find((k) => LOCALES.en.msg[k] === name);
        return key ? LOCALES[lang].msg[key] : name;
      }
      function translatePage() {
        for (const root of [document].concat(Array.from(document.querySelectorAll("template"), (x) => x.content))) {
          root.querySelectorAll("[data-t]").forEach((el) => (el.textContent = T[el.dataset.t]));
          for (const [attribute, target] of [["data-t-title", "title"], ["data-t-placeholder", "placeholder"], ["data-t-label", "aria-label"]])
            root.querySelectorAll("[" + attribute + "]").forEach((el) => el.setAttribute(target, T[el.getAttribute(attribute)]));
        }
      }
      function setLanguage() {
        lang = autoLang();
        T = LOCALES[lang].t;
        document.documentElement.lang = lang;
        translatePage();
      }
      function onLanguage(fn) {
        window.addEventListener("sketchorlocale", () => { setLanguage(); fn(); });
      }
      setLanguage();
`;
