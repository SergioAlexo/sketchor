/**
 * RN-52. The panel is a string of JavaScript that runs in a sandboxed iframe,
 * so nothing but a test notices a missing translation, a placeholder lost in
 * one language ("{n}" on a shop screen), or an apostrophe that ends a
 * value='...' attribute and breaks the panel in one language only. Messages
 * from the plugin are recognised by their English wording, so rewording one
 * without updating its pattern would silently bring English back: the source
 * check below catches that.
 *
 * The last block runs the real panel in jsdom against the real plugin.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error jsdom ships no types and the repo has none installed
import { JSDOM } from "jsdom";
import { entitiesToDxf } from "@sketchor/core";
import { polyline } from "@sketchor/plugin-sdk";
import plugin from "../sheetNestingPlugin";
import { SHEET_NESTING_PANEL_HTML } from "../sheetNestingPanel";
import { NEST_LANGUAGE_NAMES, NEST_LOCALES, parseNestLanguage, scriptJson } from "./index";
import { EN } from "./en";

const flatten = (v: unknown, path = ""): [string, string][] =>
  typeof v === "string" ? [[path, v]] : Object.entries(v as object).flatMap(([k, x]) => flatten(x, path ? `${path}.${k}` : k));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const en = new Map(flatten(EN));
const others = Object.keys(NEST_LOCALES).filter((l) => l !== "en");

describe("string tables", () => {
  it("offers English, Ukrainian and Spanish, each with a name for the picker", () => {
    expect(Object.keys(NEST_LOCALES).sort()).toEqual(["en", "es", "uk"]);
    expect(Object.keys(NEST_LANGUAGE_NAMES).sort()).toEqual(["en", "es", "uk"]);
  });

  it.each(others)("%s has the same keys and placeholders as English, and no empty string", (l) => {
    const t = new Map(flatten(NEST_LOCALES[l]));
    expect([...t.keys()].sort()).toEqual([...en.keys()].sort());
    const wrong = [...t].filter(([k, v]) => !v.trim() || placeholders(v).join() !== placeholders(en.get(k)!).join()).map(([k]) => k);
    expect(wrong).toEqual([]);
  });

  it.each(others)("%s has nothing that could break out of a value='...' attribute or a tag, or an optional-letter mark", (l) => {
    const bad = flatten(NEST_LOCALES[l]).filter(([, v]) => /['<>]|\[s\]|&(?!\w+;)/.test(v)).map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it("embeds as JSON that cannot close the script element", () => {
    const raw = { a: "</script>\u2028" };
    expect(scriptJson(raw)).not.toMatch(/<|\u2028/);
    expect(JSON.parse(scriptJson(raw))).toEqual(raw);
  });

  it("accepts only known language codes from storage", () => {
    expect([parseNestLanguage("uk"), parseNestLanguage("xx"), parseNestLanguage("toString"), parseNestLanguage(null)]).toEqual(["uk", "", "", ""]);
  });
});

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8").replace(/\\"/g, '"').replace(/\\u2013/g, "\u2013");
const pluginSource = read("../sheetNestingPlugin.ts");

describe("message patterns follow the English sources", () => {
  const sources = [pluginSource, read("../nestManual.ts"), ...["sheetNesting", "sheetGroups", "calculators", "nestEngine", "raster/rasterNest"].map((f) => read(`../../../../../../packages/plugin-nest/src/${f}.ts`))].join("\n");

  it("every fixed piece of every pattern still occurs in the code that writes the message", () => {
    const stale = Object.entries(EN.msg).flatMap(([k, v]) =>
      v.split(/\{\w+\}|\[s\]| - |, /).map((x) => x.replace(/^[\s():;,#"/.-]+|[\s():;,"/.-]+$/g, "")).filter((x) => x.length >= 6 && !sources.includes(x)).map((x) => `${k}: ${x}`),
    );
    expect(stale).toEqual([]);
  });

  it("every fixed error the plugin posts has a pattern", () => {
    const known = new Set<string>(Object.values(EN.msg));
    const literals = [...pluginSource.matchAll(/fail\("(.*?)"\)/g)].map((m) => m[1]!);
    expect(literals.length).toBeGreaterThan(10);
    expect(literals.filter((x) => !known.has(x))).toEqual([]);
  });
});

// ---------- the real panel against the real plugin ----------

const rect = (w: number, h: number) => polyline([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], true);

async function start(systemLanguages: string[], store = new Map<string, unknown>()) {
  const saved: { name: string; data: string | Uint8Array }[] = [];
  const tabs: unknown[] = [];
  const noop = () => undefined;
  let toPlugin: ((m: unknown) => Promise<void> | void) | null = null;
  const pending: Promise<unknown>[] = [];
  const dom = new JSDOM(SHEET_NESTING_PANEL_HTML, {
    runScripts: "dangerously",
    beforeParse(w: any) {
      Object.defineProperty(w.navigator, "languages", { value: systemLanguages });
      w.scrollTo = noop;
      Object.defineProperty(w, "parent", { value: { postMessage: (m: any) => void pending.push(Promise.resolve().then(() => toPlugin?.(m.pluginMessage))) } });
    },
  });
  const win = dom.window;
  const toPanel = (m: unknown) => win.dispatchEvent(new win.MessageEvent("message", { data: { pluginMessage: JSON.parse(JSON.stringify(m)) } }));
  await plugin.activate({
    app: { displayUnit: async () => ({ unit: "mm", perMm: 1, label: "mm" }), onDisplayUnitChange: async () => noop, openDocumentTab: async (title: string) => void tabs.push(title) },
    storage: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => void store.set(k, JSON.parse(JSON.stringify(v))) },
    ui: {
      show: async () => undefined, postMessage: async (m: unknown) => void toPanel(m), onMessage: (fn: typeof toPlugin) => ((toPlugin = fn), noop), notify: noop, highlight: async () => undefined,
      saveFile: async (name: string, data: string | Uint8Array) => (saved.push({ name, data }), { saved: true, name }),
      pickFolder: async () => null, readPickedFile: async () => "", print: noop, printFolder: async () => null, pickPrintFolder: async () => null,
    },
    selection: { onChange: async () => noop, read: async () => [] },
    document: { read: async () => ({ entities: [], groups: [], constraints: [], revision: 1 }), onChange: async () => noop, apply: async () => undefined },
    commands: { register: noop },
  } as never);
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  const send = async (m: Record<string, unknown>) => { await toPlugin!(m); await settle(); };
  await send({ type: "ready" });
  const $ = (q: string) => win.document.querySelector(q);
  const click = async (q: string) => { $(q).dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await settle(); };
  const pick = async (q: string, value: string) => { const el = $(q); el.value = value; el.dispatchEvent(new win.Event("change", { bubbles: true })); await settle(); };
  return { send, saved, store, $, click, pick, lang: () => win.document.documentElement.lang as string, text: () => $("#app").textContent as string, html: () => $("#app").innerHTML as string };
}
type Panel = Awaited<ReturnType<typeof start>>;

const hooks = (p: Panel) => [...p.html().matchAll(/ data-(?:act|id|set|v|pset|len)="([^"]*)"/g)].map((m) => m[0].replace(/file\w+#/, "file#")); // file keys are minted per run

async function nestPlates(p: Panel) {
  await p.send({ type: "job-set", patch: { timeMs: 0, outputUnit: "mm", thickness: { v: "3", u: "mm" } } });
  await p.send({ type: "add-files", files: [{ name: "plate.dxf", text: entitiesToDxf([rect(200, 100)], 4, 1) }] });
  await p.send({ type: "nest" });
}

describe("the running panel", () => {
  it("follows the system language, and an English system (or an unsupported one) gets English", async () => {
    expect((await start(["uk-UA", "en"])).lang()).toBe("uk");
    expect((await start(["es-MX"])).lang()).toBe("es");
    expect((await start(["en-GB", "uk"])).lang()).toBe("en");
    expect((await start(["ja"])).lang()).toBe("en");
  });

  it("the picker switches at once, is remembered, and Automatic goes back to the system", async () => {
    const p = await start(["en-US"]);
    expect(p.text()).toContain("Cutting parameters");
    await p.pick("[data-lang]", "uk");
    expect(p.text()).toContain("Параметри різання");
    expect(p.store.get("language")).toBe("uk");
    const again = await start(["en-US"], p.store);
    expect(again.lang()).toBe("uk");
    await again.pick("[data-lang]", "");
    expect(again.lang()).toBe("en");
  });

  it("SK-03 / NF-03: says where a drawing is open, and closes it once the join tolerance allows", async () => {
    const at = (x: number, y: number) => ({ x: x * 25.4, y: y * 25.4 });
    const open = [polyline([at(0, 0), at(10, 0), at(10, 5), at(0, 5), at(0, 0.01)], false)];
    const halves = [polyline([at(0, 0), at(10, 0), at(10, 5)], false), polyline([at(10, 5), at(0, 5), at(0, 0.01)], false)];
    const p = await start(["uk"]);
    await p.send({ type: "job-set", patch: { timeMs: 0, outputUnit: "indec", thickness: { v: "3", u: "mm" } } });
    await p.send({ type: "add-files", files: [{ name: "half.dxf", text: entitiesToDxf(halves, 1, 1 / 25.4) }] });
    expect(p.text()).toMatch(/half\.dxf: Замкненого контуру немає, незамкнених фігур: 1\. Розрив 0\.01 in у точці \(0, 0(\.01)?\)/);
    await p.send({ type: "add-files", files: [{ name: "lid.dxf", text: entitiesToDxf([rect(200, 100), ...open], 1, 1 / 25.4) }] });
    expect(p.$("[data-drop=parts]").textContent).toContain("Незамкнених фігур, які пропущено: 1");
    await p.pick("[data-id=joinGap]", "0.3");
    await vi.waitFor(() => expect((p.store.get("job") as { joinTolerance?: number }).joinTolerance).toBe(0.3));
    await p.send({ type: "add-files", files: [{ name: "half.dxf", text: entitiesToDxf(halves, 1, 1 / 25.4) }] });
    expect(p.$("[data-drop=parts]").textContent).toContain("half.dxf");
  });

  it.each(others)("%s: every tab and a finished nest render with the same controls as in English and no leftover placeholder", async (l) => {
    const a = await start(["en"]), b = await start([l]);
    for (const p of [a, b]) await nestPlates(p);
    expect(b.text()).toContain(NEST_LOCALES[l]!.t.results);
    const enTexts = [EN.t.calculate, EN.s.manualTitle, EN.t.stockUsage, EN.msg.rasterBlurb, "Sheet 1"];
    for (const x of enTexts) { expect(a.text()).toContain(x); expect(b.text()).not.toContain(x); }
    for (const tab of ["sheets", "tubes", "bars", "offcuts", "machines"]) {
      for (const p of [a, b]) await p.click(`[data-act=tab][data-v=${tab}]`);
      for (const p of [a, b]) if (p.$("[data-act=calc]")) await p.click("[data-act=calc]");
      expect(hooks(b)).toEqual(hooks(a));
      expect(b.html()).not.toMatch(/undefined|\{\w+\}/);
    }
  });

  it("translates messages the plugin composes, keeping names and numbers", async () => {
    const p = await start(["uk"]);
    await p.send({ type: "lib-add", w: "", h: "" });
    expect(p.text()).toContain(NEST_LOCALES.uk!.msg.offcutSize);
    await p.send({ type: "add-files", files: [{ name: "a: b.dxf", text: "garbage" }, { name: "c.svg", text: "<svg/>" }] });
    expect(p.text()).toContain(`a: b.dxf: ${NEST_LOCALES.uk!.msg.noClosed}`);
    expect(p.text()).toContain(`c.svg: ${NEST_LOCALES.uk!.msg.noSvg}`);
    await p.send({ type: "add-files", files: [{ name: "two.dxf", text: entitiesToDxf([rect(20, 10), { ...rect(5, 5), points: [{ x: 50, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 9 }] }], 4, 1) }] });
    expect(p.text()).toContain("окремих частин: 2");
  });

  it("exports the same G-code and DXF whatever the panel's language", async () => {
    const out = [];
    for (const l of ["en", "uk"]) {
      const p = await start([l]);
      await nestPlates(p);
      await p.send({ type: "export-gcode", sheetIndex: 0 });
      await p.send({ type: "export-dxf", sheetIndex: 0 });
      expect(p.saved).toHaveLength(2);
      out.push(p.saved.map((f) => [f.name, String(f.data).replace(/\d{4}-\d\d-\d\d[^\n]*/g, "")]));
    }
    expect(out[1]).toEqual(out[0]);
  });

  it("N-43: Play cut shows the playback, its clock ends on the sheet's cutting time, and it survives a re-render", async () => {
    const p = await start(["en"]);
    await nestPlates(p);
    await p.click("[data-act=tp-open]");
    const clock = () => p.$("[data-tp=clock]").textContent as string;
    const [, m, s] = /^0:00 \/ (\d+):(\d\d)$/.exec(clock())!;
    const quoted = /<b>(\d+) s<\/b><span>Cut time/.exec(p.html());
    expect(quoted, "the time tile reads whole seconds for a plate this small").not.toBeNull();
    expect(Math.abs(Number(m) * 60 + Number(s) - Number(quoted![1]))).toBeLessThanOrEqual(1);
    const seek = p.$("[data-tp=seek]");
    seek.value = "1000";
    seek.dispatchEvent(new (seek.ownerDocument.defaultView.Event)("input", { bubbles: true }));
    const end = clock();
    expect(end).toBe(`${m}:${s} / ${m}:${s}`);
    await p.pick("[data-lang]", "en");
    expect(clock()).toBe(end);
    await p.click("[data-act=tp-close]");
    expect(p.$("[data-tp=clock]")).toBeNull();
  });
});
