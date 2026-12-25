import { CATALOGUES, tOr, useLocale } from "./index";

/**
 * UX-01: text that comes ready-made in English from `@sketchor/core` (a finding's label, the reason a dimension
 * cannot drive, an import warning), shown in the interface language. The core knows no languages, so:
 *
 * - fixed text is a `core.*` message whose id is made from the English text itself;
 * - text with values in it is a `corev.*` message: its English is the pattern the finished sentence is recognised by.
 *   `{count}` and `{n}` match a number (`count` also picks the plural form), any other name matches any text, and a
 *   name with a capital (`{Reason}`) is itself translated.
 *
 * Text without a message - including anything the user typed - is returned as it is. This only ever changes what is
 * shown: never feed the result back into anything that compares or parses.
 */
export function coreText(english: string): string {
  if (useLocale.getState().locale === "en") return english;
  const known = translateKnown(english);
  if (known !== undefined) return known;
  // "<file, sketch or formula>: <a message we know>"
  for (let i = english.indexOf(": "); i >= 0; i = english.indexOf(": ", i + 1)) {
    const tail = translateKnown(english.slice(i + 2));
    if (tail !== undefined) return english.slice(0, i + 2) + tail;
  }
  return english;
}

function translateKnown(english: string): string | undefined {
  const id = coreId(english);
  if (Object.hasOwn(CATALOGUES.en, id) && CATALOGUES.en[id] === english) return tOr(id, english);
  for (const p of (patterns ??= buildPatterns())) {
    const hit = p.re.exec(english);
    if (!hit) continue;
    return tOr(p.id, english, Object.fromEntries(p.names.map((name, i) => [name, /^[A-Z]/.test(name) ? coreText(hit[i + 1]) : hit[i + 1]])));
  }
  return undefined;
}

interface Pattern {
  id: string;
  re: RegExp;
  names: string[];
  /** Length of the fixed text: the more of it matches, the surer the match, so longer patterns are tried first. */
  fixed: number;
}
let patterns: Pattern[] | undefined;

function buildPatterns(): Pattern[] {
  return Object.entries(CATALOGUES.en)
    .filter(([id]) => id.startsWith("corev."))
    .flatMap(([id, message]) => (typeof message === "string" ? [message] : Object.values(message)).map((form) => toPattern(id, form)))
    .sort((a, b) => b.fixed - a.fixed);
}

function toPattern(id: string, form: string): Pattern {
  const names: string[] = [];
  let fixed = 0;
  const source = form.split(/(\{\w+\})/).map((part) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    if (name) {
      names.push(name);
      return name === "count" || name === "n" ? "(\\d+)" : "([\\s\\S]+?)";
    }
    fixed += part.length;
    return part.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&");
  });
  return { id, names, fixed, re: new RegExp(`^${source.join("")}$`) };
}

/** `coreText` for a label that ends in a count, such as "Total area (3)". */
export function coreCounted(label: string): string {
  const m = /^(.*) (\(\d+\))$/.exec(label);
  return m ? `${coreText(m[1])} ${m[2]}` : coreText(label);
}

export function coreId(english: string): string {
  return `core.${english.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}
