import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { CONSTRAINT_HINTS, CONSTRAINT_LABELS, type ConstraintKind } from "@sketchor/core";
import { constraintHint } from "../constraints/constraintText";
import { CircleTool, LineTool, RectangleTool } from "../tools/drawTools";
import type { ToolContext } from "../tools/tool";
import { SNAP_KIND_LABELS } from "../tools/snapSettings";
import { DXF_UNIT_NAMES } from "../units";
import { coreId, coreText } from "./coreText";
import { CATALOGUES, LOCALES, t, useLocale } from "./index";
import { formatMessage, localeChain, matchLocale, placeholders, translate, type Message } from "./messages";

/**
 * UX-01. A wrong id shows a raw key where the user expects an instruction, and a translation that dropped
 * `{radius}` silently hides the value a tool is about to use - neither is visible to someone working in English.
 */

const SRC = fileURLToPath(new URL("..", import.meta.url));
const en = CATALOGUES.en;
const ids = Object.keys(en);

/** Every non-test source file except this folder's own plumbing. */
const sources = (readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts") && f !== "i18n/index.ts" && f !== "i18n/messages.ts")
  .map((file) => ({ file, text: readFileSync(join(SRC, file), "utf8") }));

/** The first argument of every `t(` / `tOr(` call: quoted ids, and template ids as patterns. */
function idsIn(text: string): { literal: string[]; patterns: RegExp[] } {
  const literal: string[] = [];
  const patterns: RegExp[] = [];
  for (const call of text.matchAll(/\bt(?:Or)?\(\s*(?=["'`\w])/g)) {
    // Up to the arguments object / fallback; `t(cond ? "a" : "b", …)` names both ids.
    const rest = text.slice(call.index + call[0].length, call.index + call[0].length + 300);
    const template = /^`([^`]+)`/.exec(rest);
    if (template) {
      patterns.push(new RegExp(`^${template[1].replace(/\./g, "\\.").replace(/\$\{[^}]*\}/g, ".+")}$`));
      continue;
    }
    const first = /^[^,()]*/.exec(rest)![0];
    // A quoted string that is compared against (`x === "arc"`) is not an id.
    for (const q of first.matchAll(/(===\s*)?"([^"]+)"/g)) if (!q[1]) literal.push(q[2]);
  }
  return { literal, patterns };
}

const used = sources.map((s) => ({ file: s.file, ...idsIn(s.text) }));

afterEach(() => useLocale.setState({ locale: "en" }));

describe("catalogues", () => {
  it("the scan really finds the calls", () => {
    expect(used.flatMap((u) => u.literal).length).toBeGreaterThan(300);
    expect(used.flatMap((u) => u.patterns).length).toBeGreaterThan(5);
  });

  it("every id used in the code exists in en.json", () => {
    const missing = used.flatMap((u) => [
      ...u.literal.filter((id) => !Object.hasOwn(en, id)).map((id) => `${u.file}: ${id}`),
      ...u.patterns.filter((p) => !ids.some((id) => p.test(id))).map((p) => `${u.file}: ${p.source}`),
    ]);
    expect(missing).toEqual([]);
  });

  it("en.json has no message the code no longer uses", () => {
    const literal = new Set(used.flatMap((u) => u.literal));
    const patterns = used.flatMap((u) => u.patterns);
    // `core.*` is looked up by its English text; the next test accounts for those, and coreText.test.ts for `corev.*`.
    expect(ids.filter((id) => !/^corev?\./.test(id) && !literal.has(id) && !patterns.some((p) => p.test(id)))).toEqual([]);
  });

  it("every core.* message is text the core (or a constant here) really produces, under the id made from it", () => {
    const code = ["core/src", "embed/src/three"]
      .map((dir) => fileURLToPath(new URL(`../../../../packages/${dir}`, import.meta.url)))
      .flatMap((dir) => (readdirSync(dir, { recursive: true }) as string[]).map((f) => join(dir, f)))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => readFileSync(f, "utf8"))
      .concat(sources.map((s) => s.text))
      .join("\n");
    const core = ids.filter((id) => id.startsWith("core."));
    expect(core.length).toBeGreaterThan(100);
    expect(core.filter((id) => coreId(en[id] as string) !== id || !(code.includes(JSON.stringify(en[id])) || code.includes(`\`${en[id]} (`)))).toEqual([]);
  });

  it("covers the constants defined elsewhere, with the same English text", () => {
    const constants: [string, string][] = [
      ...Object.entries(CONSTRAINT_LABELS).map(([k, v]): [string, string] => [`constraint.${k}`, v]),
      ...Object.entries(CONSTRAINT_HINTS).map(([k, v]): [string, string] => [`constraint.${k}.hint`, v]),
      ...Object.entries(DXF_UNIT_NAMES).map(([code, name]): [string, string] => [`unitname.${code}`, name]),
      ...SNAP_KIND_LABELS.flatMap((k): [string, string][] => [[`snap.${k.id}`, k.label], [`snap.${k.id}.hint`, k.hint]]),
      // The rail's table is private to App.tsx, so it is read from the source.
      ...[...sources.find((s) => s.file === "App.tsx")!.text.matchAll(/^ {4}id: "(\w+)",\r?\n {4}label: "([^"]+)"/gm)].map((m): [string, string] => [`toolrail.${m[1]}`, m[2]]),
    ];
    expect(constants.filter(([id]) => id.startsWith("toolrail.")).length).toBeGreaterThan(30);
    expect(constants.filter(([id, text]) => en[id] !== text)).toEqual([]);
  });

  for (const { id: locale } of LOCALES.filter((l) => l.id !== "en")) {
    describe(locale, () => {
      const catalogue = CATALOGUES[locale];

      it("has exactly the ids of en.json", () => {
        expect(Object.keys(catalogue).filter((id) => !Object.hasOwn(en, id))).toEqual([]);
        expect(ids.filter((id) => !Object.hasOwn(catalogue, id))).toEqual([]);
      });

      it("names the same arguments as English in every plural form", () => {
        const wrong = Object.entries(catalogue).filter(([id, message]) => {
          const want = placeholders(en[id]).join();
          const forms: Message[] = typeof message === "string" ? [message] : Object.values(message);
          return forms.some((form) => placeholders(form).join() !== want);
        });
        expect(wrong.map(([id]) => id)).toEqual([]);
      });

      it("has a form for every plural category a whole number can need", () => {
        const rules = new Intl.PluralRules(locale);
        const needed = new Set(Array.from({ length: 200 }, (_, n) => rules.select(n)));
        const short = Object.entries(catalogue).filter(([, m]) => typeof m !== "string" && [...needed].some((c) => !m[c]));
        expect(short.map(([id]) => id)).toEqual([]);
      });
    });
  }
});

describe("lookup", () => {
  it("falls back from region to base language to English", () => {
    expect(localeChain("es-MX")).toEqual(["es-MX", "es", "en"]);
    expect(localeChain("en-GB")).toEqual(["en-GB", "en"]);
    const catalogues = { en: { a: "A", b: "B", c: "C" }, es: { a: "a-es", b: "b-es" }, "es-MX": { a: "a-mx" } };
    expect(["a", "b", "c", "d"].map((id) => translate(catalogues, "es-MX", id))).toEqual(["a-mx", "b-es", "C", undefined]);
  });

  it("system takes the user's first language that has a catalogue", () => {
    const available = ["en", "uk", "es"];
    expect(matchLocale(["en-US", "uk"], available)).toBe("en");
    expect(matchLocale(["uk-UA", "en"], available)).toBe("uk");
    expect(matchLocale(["fr-FR", "es-419", "en"], available)).toBe("es");
    expect(matchLocale(["ES-mx"], available)).toBe("es");
    expect(matchLocale(["fr"], available)).toBe("en");
    expect(matchLocale([], available)).toBe("en");
  });

  it("fills arguments in any order, keeps an unknown one visible and does not expand values again", () => {
    expect(formatMessage("{b} before {a}, {missing}", "en", { a: "{b}", b: 2 })).toBe("2 before {b}, {missing}");
    expect(formatMessage("{constructor}", "en", {})).toBe("{constructor}");
  });

  it("picks the plural form by the rules of the language", () => {
    useLocale.setState({ locale: "uk" });
    expect([1, 2, 5, 11, 21].map((count) => t("status.entities", { count }))).toEqual(["1 об'єкт", "2 об'єкти", "5 об'єктів", "11 об'єктів", "21 об'єкт"]);
  });
});

describe("in the app", () => {
  const ctx = { selection: () => [] as string[] } as unknown as ToolContext;

  it("is English without a window, whatever the machine's language is", () => {
    expect(useLocale.getState().locale).toBe("en");
    expect(new LineTool().prompt()).toBe("Specify first point (Tab for an infinite construction line)");
    expect(new RectangleTool().prompt()).toBe("Rectangle: specify first corner (Tab: corners / center / 3-point / rounded / frame)");
    expect(new CircleTool().prompt(ctx)).toBe("Circle: specify center (Tab: center-radius / center-diameter / 2-point / 3-point / tangent-tangent-radius)");
  });

  it("a tool answers in the new language at once", () => {
    const line = new LineTool();
    useLocale.setState({ locale: "es" });
    expect(line.prompt()).toMatch(/^Indique el primer punto/);
    useLocale.setState({ locale: "uk" });
    expect(line.prompt()).toMatch(/^Вкажіть першу точку/);
  });

  it("translates finished English text from the core, and leaves anything it does not know alone", () => {
    expect(coreText("Dangling end")).toBe("Dangling end");
    useLocale.setState({ locale: "es" });
    expect(coreText("Dangling end")).toBe("Extremo suelto");
    // Same id as "Dangling end", but it is somebody's layer name.
    expect(coreText("Dangling-end")).toBe("Dangling-end");
  });

  it("translates the core's constraint hints, including the refusals", () => {
    useLocale.setState({ locale: "es" });
    const kinds = Object.keys(CONSTRAINT_HINTS) as ConstraintKind[];
    for (const kind of kinds) expect(constraintHint({ kind, hint: CONSTRAINT_HINTS[kind] }), kind).not.toBe(CONSTRAINT_HINTS[kind]);
    expect(constraintHint({ kind: "coincident", hint: "These have no points to join" })).toMatch(/^Estos/);
    expect(constraintHint({ kind: "coincident", hint: "something new" })).toBe("something new");
  });
});
