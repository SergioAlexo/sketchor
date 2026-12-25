/**
 * UX-01, the pure half of localisation: catalogue lookup, locale fallback, plurals and named arguments.
 * No DOM, no storage, no app state - `i18n/index.ts` owns those.
 */

/** A message: one sentence with `{named}` arguments, or one per plural category, chosen by the `count` argument. */
export type Message = string | (Partial<Record<Intl.LDMLPluralRule, string>> & { other: string });
export type Catalogue = Readonly<Record<string, Message>>;
export type MessageArgs = Readonly<Record<string, string | number>>;

export const FALLBACK_LOCALE = "en";

/** The locales to try for one tag, most specific first: `es-MX` gives `es-MX`, `es`, `en`. */
export function localeChain(tag: string): string[] {
  const parts = tag.split("-");
  const chain = parts.map((_, i) => parts.slice(0, parts.length - i).join("-"));
  return chain.includes(FALLBACK_LOCALE) ? chain : [...chain, FALLBACK_LOCALE];
}

/** The first of the user's languages that has a catalogue (itself, then its base language), else English. */
export function matchLocale(languages: readonly string[], available: readonly string[]): string {
  for (const language of languages) {
    for (const tag of localeChain(language)) {
      // English at the end of another language's chain is the last resort, not a match for that language.
      if (tag === FALLBACK_LOCALE && language.split("-")[0].toLowerCase() !== FALLBACK_LOCALE) continue;
      const hit = available.find((a) => a.toLowerCase() === tag.toLowerCase());
      if (hit) return hit;
    }
  }
  return FALLBACK_LOCALE;
}

const pluralRules = new Map<string, Intl.PluralRules>();

function pluralCategory(locale: string, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)));
  return rules.select(count);
}

/** Fills one message in. An argument that was not given stays visible as `{name}` instead of vanishing. */
export function formatMessage(message: Message, locale: string, args: MessageArgs = {}): string {
  const text = typeof message === "string" ? message : (message[pluralCategory(locale, Number(args.count))] ?? message.other);
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(args, name) ? String(args[name]) : whole));
}

/** The message for `id` in `locale`, its base language or English; undefined when no catalogue has it. */
export function translate(catalogues: Readonly<Record<string, Catalogue>>, locale: string, id: string, args?: MessageArgs): string | undefined {
  for (const tag of localeChain(locale)) {
    const catalogue = catalogues[tag];
    if (catalogue && Object.hasOwn(catalogue, id)) return formatMessage(catalogue[id], tag, args);
  }
  return undefined;
}

/** The argument names a message mentions, over all its plural forms, sorted. */
export function placeholders(message: Message): string[] {
  const texts = typeof message === "string" ? [message] : Object.values(message);
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1])))].sort();
}
