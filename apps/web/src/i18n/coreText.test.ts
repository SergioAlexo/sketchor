/**
 * UX-01. The core writes its warnings and errors in English, some with values in them; the interface recognises such a
 * sentence by its English wording. Rewording one in the core without updating its message silently brings English
 * back in every other language, so the core's sources are read here and each message is looked up.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateExpr, EXTRUDE_MESSAGES, FEATURE_MESSAGES, parseCode, parseLin, PLANE_MESSAGES } from "@sketchor/core";
import { coreText } from "./coreText";
import { CATALOGUES, useLocale } from "./index";
import { parseThemeFileText } from "../theme/themeFileInstall";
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
  ["sketchtext.ts", "return"],
  ["sketchParams.ts"],
  ["modelling/features.ts"],
  ["blocks/insertCode.ts", "return"],
  ["hatch/hatchCode.ts", "return"],
  ["hatch/pat.ts"],
  ["hatch/tile.ts", "issues.push"],
  ["themeFile.ts", "bad#1"],
  ["plugin/themeBundle.ts", "errors.push"],
  ["plugin/themeZip.ts"],
  ["plugin/patternBundle.ts", "errors.push", "warnings.push"],
  ["plugin/blockBundle.ts", "errors.push", "warnings.push"],
  ["plugin/layoutTemplateBundle.ts", "errors.push", "warnings.push"],
  ["plugin/manifest.ts", "errors.push"],
  ["mesh/parse.ts", "warnings.push"],
  ["mesh/parse2.ts", "warnings.push"],
  ["../../../apps/web/src/model3d/rhino3dm.ts", "warnings.push"],
  ["../../../apps/web/src/model3d/iamModel.ts", "return"],
  ["../../../apps/web/src/model3d/occt.worker.ts", "model.importNotes.push"],
];

/** Sketch code itself: what `toCode` writes, and a usage line shown as the whole error. The same in every language. */
const SYNTAX = /^(spline|hatch|dimension) (7|NAME) |^7 (boundary|loops) 7$/;

afterEach(() => useLocale.setState({ locale: "en" }));

describe("core messages with values", () => {
  it.each(["uk", "es"])("every message of the import and formula code is translated to %s", (locale) => {
    useLocale.setState({ locale });
    const missing = MESSAGES.flatMap(([file, ...sinks]) => {
      const found = messagesIn(core(file), sinks);
      expect(found.length, file).toBeGreaterThan(0);
      return found.filter((s) => !SYNTAX.test(s) && coreText(s) === s).map((s) => `${file}: ${s}`);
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

  it("translates everything a feature can say, its script's own words included", () => {
    const library = readFileSync(fileURLToPath(new URL("../../../../packages/core/src/modelling/library.ts", import.meta.url)), "utf8");
    const said = [...library.matchAll(/fail "([^"]+)"/g)].map((m) => m[1]);
    expect(said.length).toBeGreaterThan(2);
    for (const locale of ["uk", "es"] as const) {
      useLocale.setState({ locale });
      const all = [...said, ...[EXTRUDE_MESSAGES, FEATURE_MESSAGES, PLANE_MESSAGES].flatMap((m) => Object.values(m).filter((v) => typeof v === "string"))];
      expect(all.filter((m) => coreText(m) === m), locale).toEqual([]);
    }
  });

  it("leaves unknown text and English alone", () => {
    useLocale.setState({ locale: "es" });
    for (const s of ["", "My layer", "a: b", "constructor", "Top: 3 shapes"]) expect(coreText(s)).toBe(s);
    useLocale.setState({ locale: "en" });
    for (const m of Object.values(CATALOGUES.en)) if (typeof m === "string") expect(coreText(m)).toBe(m);
  });

  it("translates a theme file's, a mesh's and sketch code's problems, keeping paths and numbers", () => {
    useLocale.setState({ locale: "es" });
    const theme = parseThemeFileText(JSON.stringify({ id: "x", name: "X", base: "blue", tokens: { ui: { bg: "url(a)" } } }));
    expect(theme.ok ? "" : theme.reason).toBe('base: debe ser "dark" o "light"; tokens.ui.bg: debe ser un color simple (hex, rgb(), hsl() o el nombre de un color)');
    expect(coreText("STL header says 1,234 triangles but the file holds 1,200; all of them were read")).toBe("el encabezado STL indica 1,234 triángulos, pero el archivo contiene 1,200; se leyeron todos");
    expect(parseCode("circle C1 at (0, 0) r 0\nline L1 to\nfoo").errors.map((e) => coreText(e.message))).toEqual([
      "el radio del círculo debe ser positivo",
      "no se pudo leer line; se esperaba: line NAME from (x, y) to (x, y)",
      "instrucción desconocida «foo»",
    ]);
  });

  it("recognises what the core really says", () => {
    useLocale.setState({ locale: "es" });
    const bad = evaluateExpr("sin(1, 2)");
    expect(bad.ok ? "" : coreText(bad.error)).toBe("sin() admite 1 argumento");
    expect(parseLin("*DASH\n*X\nA,1,-1").issues.map(coreText)).toEqual(["línea 1: DASH no tiene patrón"]);
  });
});
