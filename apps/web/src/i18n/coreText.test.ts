/**
 * UX-01. The core writes its warnings and errors in English, some with values in them; the interface recognises such a
 * sentence by its English wording. Rewording one in the core without updating its message silently brings English
 * back in every other language, so the core's sources are read here and each message is looked up.
 */
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateExpr, parseLin } from "@sketchor/core";
import { coreText } from "./coreText";
import { CATALOGUES, useLocale } from "./index";
import { messagesIn } from "./messageScan";
import { BUILTIN_MANIFESTS } from "../plugins/builtins/manifests";

const core = (file: string) => fileURLToPath(new URL(`../../../../packages/core/src/${file}`, import.meta.url));
const MESSAGES: [file: string, ...sinks: string[]][] = [
  ["equationCurve.ts"],
  ["expr.ts", "return"],
  ["linetypes.ts", "issues.push"],
  ["dxf.ts", "warnings.push", "ctx.warnings.push"],
  ["eps/index.ts", "warnings.push"],
  ["pdf/index.ts", "warnings.push"],
  ["svg.ts", "warnings.push"],
  ["fcstd/index.ts", "out.warnings.push"],
  ["kicad/index.ts", "out.warnings.push"],
  ["layouts/fromModel.ts", "warnings.push"],
];

afterEach(() => useLocale.setState({ locale: "en" }));

describe("core messages with values", () => {
  it.each(["uk", "es"])("every message of the import and formula code is translated to %s", (locale) => {
    useLocale.setState({ locale });
    const missing = MESSAGES.flatMap(([file, ...sinks]) => {
      const found = messagesIn(core(file), sinks);
      expect(found.length, file).toBeGreaterThan(0);
      return found.filter((s) => coreText(s) === s).map((s) => `${file}: ${s}`);
    });
    expect(missing).toEqual([]);
  });

  it("has no pattern whose English the sources no longer contain", () => {
    const said = MESSAGES.flatMap(([file, ...sinks]) => messagesIn(core(file), sinks)).concat(BUILTIN_MANIFESTS.flatMap((m) => m.contributes?.commands?.map((c) => c.title) ?? []));
    const stale = Object.entries(CATALOGUES.en).filter(([id]) => id.startsWith("corev.")).filter(([, m]) => {
      const form = typeof m === "string" ? m : m.other!;
      const re = new RegExp(`^${form.split(/\{\w+\}/).map((x) => x.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&")).join("[^]+?")}$`);
      return !said.some((s) => re.test(s));
    }).map(([id]) => id);
    expect(stale).toEqual([]);
  });

  it("keeps the values, picks the plural form and translates a reason inside", () => {
    useLocale.setState({ locale: "uk" });
    expect(coreText("3 shapes on hidden layers skipped")).toBe("пропущено 3 фігури на прихованих шарах");
    expect(coreText("1 shape on hidden layers skipped")).toBe("пропущено 1 фігуру на прихованих шарах");
    expect(coreText('cos(q) at t = 0.5: Unknown parameter "q"')).toBe('cos(q) при t = 0.5: Невідомий параметр "q"');
    expect(coreText("Sketch: Division by zero")).toBe("Sketch: Ділення на нуль");
  });

  it("leaves unknown text and English alone", () => {
    useLocale.setState({ locale: "es" });
    for (const s of ["", "My layer", "a: b", "constructor", "Top: 3 shapes"]) expect(coreText(s)).toBe(s);
    useLocale.setState({ locale: "en" });
    for (const m of Object.values(CATALOGUES.en)) if (typeof m === "string") expect(coreText(m)).toBe(m);
  });

  it("recognises what the core really says", () => {
    useLocale.setState({ locale: "es" });
    const bad = evaluateExpr("sin(1, 2)");
    expect(bad.ok ? "" : coreText(bad.error)).toBe("sin() admite 1 argumento");
    expect(parseLin("*DASH\n*X\nA,1,-1").issues.map(coreText)).toEqual(["línea 1: DASH no tiene patrón"]);
  });
});
