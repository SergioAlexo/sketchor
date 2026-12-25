import { CATALOGUES, tOr } from "./index";

/**
 * UX-01: text that comes ready-made in English from `@sketchor/core` (a finding's label, the reason a dimension
 * cannot drive, a style field's label), shown in the interface language. The core knows no languages, so the id is
 * made from the English text itself; text without a message - including anything the user typed - is returned as it is.
 */
export function coreText(english: string): string {
  const id = coreId(english);
  return CATALOGUES.en[id] === english ? tOr(id, english) : english;
}

/** `coreText` for a label that ends in a count, such as "Total area (3)". */
export function coreCounted(label: string): string {
  const m = /^(.*) (\(\d+\))$/.exec(label);
  return m ? `${coreText(m[1])} ${m[2]}` : coreText(label);
}

export function coreId(english: string): string {
  return `core.${english.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}
