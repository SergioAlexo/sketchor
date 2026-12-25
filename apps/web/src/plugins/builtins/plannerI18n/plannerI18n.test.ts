// @vitest-environment node
/**
 * UX-01. Both planner panels are pages in a sandboxed iframe, recognising the plugin's English messages by their
 * wording, so only a test notices a missing translation or a message reworded without its pattern. The second half
 * runs the real panels against the real plugins: switching the language must change what is shown and nothing that is
 * stored, drawn, filed or read back.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error jsdom ships no types and the repo has none installed
import { JSDOM } from "jsdom";
import { readPalletReport } from "@sketchor/plugin-pallet-planning";
import { messagesIn } from "../../../i18n/messageScan";
import palletPlugin, { PANEL_HTML as PALLET_HTML } from "../palletPlanningPlugin";
import truckPlugin, { PANEL_HTML as TRUCK_HTML } from "../truckNestingPlugin";
import { EN } from "./en";
import { PLANNER_LOCALES } from "./index";

const others = ["uk", "es"];
const panels = ["truck", "pallet"] as const;
const HTML = { truck: TRUCK_HTML, pallet: PALLET_HTML };
const flatten = (v: unknown, path = ""): [string, string][] =>
  typeof v === "string" ? [[path, v]] : Object.entries(v as object).flatMap(([k, x]) => flatten(x, path ? `${path}.${k}` : k));
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();

describe("string tables", () => {
  it.each(others)("%s has the keys and placeholders of English, its own plural forms, and no markup", (l) => {
    for (const panel of panels) for (const part of ["t", "msg"] as const) {
      const en: Record<string, unknown> = EN[panel][part], tr: Record<string, unknown> = PLANNER_LOCALES[l]![panel][part];
      expect(Object.keys(tr)).toEqual(Object.keys(en));
      for (const [key, text] of Object.entries(tr)) {
        const source = en[key] as string | { other: string };
        const forms = flatten(text).map(([, v]) => v);
        if (typeof source === "object") expect(Object.keys(text as object).sort(), key).toEqual(new Intl.PluralRules(l).resolvedOptions().pluralCategories.filter((c) => l !== "es" || c !== "many").sort());
        for (const v of forms) {
          expect(v.trim(), key).not.toBe("");
          expect(v, key).not.toMatch(/[<>]|\[s\]|&\w+;/);
          expect(placeholders(v), key).toBe(placeholders(typeof source === "string" ? source : source.other));
        }
      }
    }
  });

  it.each(panels)("the %s panel uses every text and only texts there are", (panel) => {
    const html = HTML[panel].replace(/const LOCALES = .*/, "");
    const attrs = [...html.matchAll(/data-t(?:-\w+)?="(\w+)"/g)].map((m) => m[1]!);
    expect(attrs.length).toBeGreaterThan(20);
    expect(attrs.filter((k) => !(k in EN[panel].t))).toEqual([]);
    expect([...html.matchAll(/\b(?:tr|te)\("(\w+)"|\bT\.(\w+)/g)].map((m) => m[1] ?? m[2]!).filter((k) => !(k in EN[panel].t))).toEqual([]);
    expect(Object.keys(EN[panel].t).filter((k) => !new RegExp(`"${k}"|\\bT\\.${k}\\b`).test(html))).toEqual([]);
  });
});

// ---------- the real panels against the real plugins ----------

async function start(panel: (typeof panels)[number], locale: string, stored = new Map<string, unknown>()) {
  const handlers = new Map<string, (ctx: any) => unknown>(), sent: [string, any][] = [];
  const saved: { name: string; data: string }[] = [], printed: { html: string; options: any }[] = [], applied: any[] = [], posted: any[] = [];
  const noop = () => undefined;
  let toPlugin: (m: any) => unknown = noop, entities: any[] = [];
  const pending: Promise<unknown>[] = [];
  const parent = { postMessage: (m: any) => void pending.push(Promise.resolve().then(() => toPlugin(JSON.parse(JSON.stringify(m.pluginMessage))))) };
  const dom = new JSDOM(HTML[panel], {
    runScripts: "dangerously",
    beforeParse(w: any) {
      w.sketchorLocale = locale;
      Object.defineProperty(w, "parent", { value: parent });
      w.structuredClone ??= (v: unknown) => JSON.parse(JSON.stringify(v));
      w.CSS ??= { escape: (s: string) => s };
    },
  });
  const win = dom.window, doc = win.document;
  const deliver = (m: any) => {
    posted.push(m);
    const event = new win.MessageEvent("message", { data: { pluginMessage: JSON.parse(JSON.stringify(m)) } });
    Object.defineProperty(event, "source", { value: parent });
    win.dispatchEvent(event);
  };
  let nextId = 1;
  const apply = async (commands: any) => {
    const ids: string[] = [];
    const run = (c: any): void => {
      if (c.type === "batch") return c.commands.forEach(run);
      if (c.type === "add-entity") { const id = c.entity.id ?? `e${nextId++}`; ids.push(id); entities.push({ ...c.entity, id }); }
      if (c.type === "delete-entities") entities = entities.filter((e) => !c.ids.includes(e.id));
    };
    applied.push(commands);
    (Array.isArray(commands) ? commands : [commands]).forEach(run);
    return ids;
  };
  const api: Record<string, unknown> = {
    app: { displayUnit: async () => ({ unit: "mm", perMm: 1, label: "mm" }), onDisplayUnitChange: async () => noop, openDocumentTab: async () => undefined, fitDrawing: async () => undefined },
    storage: { get: async (k: string) => stored.get(k), set: async (k: string, v: unknown) => void stored.set(k, JSON.parse(JSON.stringify(v))) },
    ui: {
      show: async () => undefined, postMessage: async (m: unknown) => deliver(m), onMessage: (fn: any) => ((toPlugin = fn), noop), notify: noop, highlight: async () => undefined,
      saveFile: async (name: string, data: any) => (saved.push({ name, data: String(data) }), { saved: true, name }),
      print: async (html: string, options: unknown) => void printed.push({ html, options }),
      printFolder: async () => ({ supported: true, folder: "Loads", enabled: true }), pickPrintFolder: async () => null,
      reportFolder: async () => ({ supported: true, folder: "Reports" }), pickReportFolder: async () => ({ supported: true, folder: "Reports" }),
      saveReportFile: async (name: string, data: string) => (saved.push({ name, data }), { saved: true, name }), pickFolder: async () => null, readPickedFile: async () => "",
    },
    selection: { onChange: async () => noop, read: async () => [], set: async () => undefined },
    document: { read: async () => ({ entities, groups: [], constraints: [], revision: 1 }), onChange: async () => noop, apply },
    viewport: { fit: async () => undefined, zoomTo: async () => undefined },
    commands: { register: (id: string, fn: any) => void handlers.set(id, fn), run: async (id: string, input: unknown) => void sent.push([id, JSON.parse(JSON.stringify(input))]) },
    scene: new Proxy({}, { get: () => async () => undefined }),
  };
  await (panel === "truck" ? truckPlugin : palletPlugin).activate(api as never);
  const settle = async () => { for (let i = 0; i < 5; i++) { await Promise.all(pending.splice(0)); await new Promise((r) => setTimeout(r, 1)); } };
  if (panel === "truck") pending.push(Promise.resolve(toPlugin({ type: "ready" }))); // the pallet panel repeats its own
  await vi.waitFor(() => { if (!posted.length) throw new Error("the panel never started"); }, { timeout: 5000 });
  await settle();
  const send = async (m: object) => { await toPlugin(panel === "pallet" ? { panelId: posted.find((p) => p.panelId)?.panelId, ...m } : m); await settle(); };
  const switchTo = (l: string) => { win.sketchorLocale = l; win.dispatchEvent(new win.Event("sketchorlocale")); };
  const click = async (q: string) => { doc.querySelector(q).dispatchEvent(new win.MouseEvent("click", { bubbles: true })); await settle(); };
  const type = (q: string | { value: string; dispatchEvent(e: unknown): void }, v: string) => {
    const e = typeof q === "string" ? doc.querySelector(q) : q;
    e.value = v;
    for (const kind of ["input", "change"]) e.dispatchEvent(new win.Event(kind, { bubbles: true }));
  };
  const text = () => { const body = doc.body.cloneNode(true); body.querySelectorAll("script,style,template").forEach((e: any) => e.remove()); return body.textContent as string; };
  const attributes = () => [...doc.querySelectorAll("body *")].flatMap((e: any) => ["title", "placeholder", "aria-label"].map((a) => e.getAttribute(a)).filter(Boolean)) as string[];
  const controls = () => [...doc.querySelectorAll("body *")].map((e: any) => `${e.tagName}#${e.id}.${e.className}${e.type ?? ""}`);
  return { win, doc, type, send, deliver, click, settle, switchTo, text, attributes, controls, saved, printed, applied, posted, stored, handlers, sent, entities: () => entities };
}
type Panel = Awaited<ReturnType<typeof start>>;

/** English texts long enough to be recognised that a translated panel must not show. */
const leftovers = (p: Panel, panel: (typeof panels)[number], l: string) => {
  const shown = p.text() + "\n" + p.attributes().join("\n");
  return Object.entries(EN[panel].t).filter(([k, v]) => typeof v === "string" && v.length > 8 && !v.includes("{") && (PLANNER_LOCALES[l]![panel].t as Record<string, unknown>)[k] !== v && shown.includes(v)).map(([k]) => k);
};

const pkg = (name: string) => fileURLToPath(new URL(`../../../../../../packages/plugin-${name}/src/`, import.meta.url));
const plugin = (name: string) => fileURLToPath(new URL(`../${name}.ts`, import.meta.url));
const SOURCES = {
  truck: [plugin("truckNestingPlugin"), ...["nest", "validate"].map((f) => `${pkg("truck-nesting")}${f}.ts`)],
  pallet: [plugin("palletPlanningPlugin"), ...["edit", "layout", "pack", "scene", "stage", "report", "validate"].map((f) => `${pkg("pallet-planning")}${f}.ts`)],
};
const code = (panel: (typeof panels)[number]) => SOURCES[panel].map((f) => readFileSync(f, "utf8")).join("\n").replace(/\\"/g, '"');

describe("messages", () => {
  it.each(panels)("every message of the %s planner's code is translated", async (panel) => {
    const p = await start(panel, "uk");
    const all = SOURCES[panel].flatMap((f) => messagesIn(f, ["fail", "say", "persist", "commit", "sync"])).filter((m) => / /.test(m));
    // Why a pallet stayed behind is a clause of the sentence around it.
    const clauses = panel === "truck" ? messagesIn(`${pkg("truck-nesting")}nest.ts`, []) : [];
    const messages = all.filter((m) => !clauses.includes(m) && !m.startsWith("7 pallets for")).concat(clauses.map((c) => `2 pallets for drop 3 ${c} — not placed.`));
    expect(messages.length).toBeGreaterThan(panel === "truck" ? 4 : 60);
    expect(messages.filter((m) => p.win.eval(`tm(${JSON.stringify(m)})`) === m)).toEqual([]);
  });

  it.each(panels)("no pattern of the %s planner is stale", (panel) => {
    const source = code(panel);
    const stale = Object.entries(EN[panel].msg).flatMap(([k, v]) => (v as string).split(/\{\w+\}|\[s\]|1,000,000|(?:non-negative|positive) number| — not placed/).map((x) => x.replace(/^[^\p{L}\d]+|[^\p{L}\d)]+$/gu, "")).filter((x) => x.length > 5 && !source.includes(x)).map((x) => `${k}: ${x}`));
    expect(stale).toEqual([]);
  });

  it("every label a pallet validation message starts with is translated", async () => {
    const p = await start("pallet", "uk");
    const source = readFileSync(`${pkg("pallet-planning")}validate.ts`, "utf8");
    const labels = [...source.matchAll(/, "([A-Z][^"]+)"/g)].map((m) => m[1]!).concat([...source.matchAll(/`\$\{label\}( [a-z][^`$]*)`/g)].map((m) => m[1]!).filter((x) => !/[.:]$/.test(x)).map((x) => `Product row 3${x}`));
    expect(labels.length).toBeGreaterThan(40);
    expect([...new Set(labels)].filter((x) => { const m = `${x} is missing or invalid.`; return p.win.eval(`tm(${JSON.stringify(m)})`).includes(x); })).toEqual([]);
  });
});

const near = (o: any): any => JSON.parse(JSON.stringify(o));
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 4, 6, 7, 8) })); // file names and sheets carry the time
afterEach(() => void vi.useRealTimers());

describe("the truck load planner", () => {
  async function load(l: string, stored?: Map<string, unknown>) {
    const p = await start("truck", l, stored);
    await p.click("#order-add"); await p.click("#presets-toggle"); await p.click("#nest");
    return p;
  }

  it.each(others)("%s: the same controls as in English, no English left, no unfilled placeholder", async (l) => {
    const a = await load("en"), b = await load(l);
    expect(a.text()).toContain(EN.truck.t.sequence);
    expect(b.controls()).toEqual(a.controls());
    expect(leftovers(b, "truck", l)).toEqual([]);
    expect(b.text()).not.toMatch(/undefined|\{\w+\}/);
    expect(b.text()).toContain(PLANNER_LOCALES[l]!.truck.msg.noIssues);
  });

  it("switches language while open, keeping the plan and what was typed", async () => {
    const p = await load("en"), english = p.text();
    p.type("#load-name", "Load 42");
    p.switchTo("uk");
    expect(leftovers(p, "truck", "uk")).toEqual([]);
    expect(p.text()).toContain("Порядок завантаження");
    expect(p.doc.querySelector("#load-name").value).toBe("Load 42");
    p.switchTo("en");
    expect(p.text()).toBe(english);
  });

  it("stores, draws and prints the same whatever the language", async () => {
    const out = [];
    for (const l of ["en", "uk", "es"]) {
      const p = await load(l);
      await p.click("#print-load");
      await vi.waitFor(() => expect(p.stored.size).toBe(1)); // saving is debounced
      expect(p.printed).toHaveLength(1);
      out.push(near([[...p.stored], p.applied, p.printed[0]!.html, p.printed[0]!.options?.fileName]));
    }
    const plain = (o: unknown) => JSON.stringify(o).replace(/"(?:id|groupId)":"[^"]*"/g, "").replace(/"ids":\[[^\]]*\]/g, "");
    expect(plain(out[1])).toBe(plain(out[0]));
    expect(plain(out[2])).toBe(plain(out[0]));
  });

  it("translates the names it ships and leaves the user's own", async () => {
    const p = await start("truck", "uk");
    expect(p.win.eval(`[nameOf("EUR pallet"), nameOf("My EUR pallet"), nameOf("constructor")]`)).toEqual(["Європалета (EUR)", "My EUR pallet", "constructor"]);
  });
});

describe("the pallet planner", () => {
  /** Types one product into the panel, shows it in 2D, forms pallets and saves the report. */
  async function plan(l: string) {
    const p = await start("pallet", l);
    for (const [name, value] of [["jobId", "J-1"], ["productId", "Panel"], ["quantity", "2"], ["lengthMm", "30"], ["widthMm", "20"]]) p.type(`#jobs [name=${name}]`, value!);
    const step = async (q: string) => { const n = p.posted.length; await p.click(q); await vi.waitFor(() => expect(p.posted.length).toBeGreaterThan(n)); await p.settle(); };
    await step("#generate-form [data-apply]");
    await step("#group-scene");
    await step("#save-report");
    return p;
  }

  it.each(others)("%s: a planned job has the same controls as in English and no English left", async (l) => {
    const a = await plan("en"), b = await plan(l);
    expect(a.doc.querySelector("#pallet-list").children.length).toBeGreaterThan(0);
    expect(b.controls()).toEqual(a.controls());
    expect(a.text()).toContain(EN.pallet.t.regroup);
    expect(leftovers(b, "pallet", l)).toEqual([]);
    expect(b.text()).not.toMatch(/undefined|\{\w+\}/);
    expect(a.doc.querySelector("#status").textContent).toMatch(/^HTML saved as/);
    expect(b.doc.querySelector("#status").textContent).toMatch(l === "uk" ? /^HTML збережено як .*PDF збережено як / : /^HTML guardado como .*PDF guardado como /);
  });

  it("writes the same drawing and report whatever the language, and opens it in another", async () => {
    const ids = (o: unknown) => JSON.stringify(o).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID").replace(/row-\w+-\d+/g, "ROW").replace(/pallet-plan-entity:\w+/g, "ENTITY").replace(/07-08-\d\d-\d+/g, "TIME");
    const en = await plan("en"), uk = await plan("uk");
    expect(en.saved).toHaveLength(2);
    expect(ids(uk.saved[0])).toBe(ids(en.saved[0]));
    expect(ids(uk.saved[1]!.name)).toBe(ids(en.saved[1]!.name));
    expect(ids([...uk.stored])).toBe(ids([...en.stored]));
    expect(ids(uk.applied)).toBe(ids(en.applied));

    const es = await start("pallet", "es");
    await es.send({ type: "open-report", data: uk.saved[0]!.data });
    expect(es.doc.querySelector("#status").textContent).toBe(PLANNER_LOCALES.es!.pallet.msg.opened);
    expect(es.doc.querySelector("#jobs [name=productId]").value).toBe("Panel");
    expect(readPalletReport(uk.saved[0]!.data).pallets).toHaveLength(uk.doc.querySelector("#pallet-list").children.length);
  });

  it("sends a confirmed plan to the load planner, which adds a drop per job and says so in its own language", async () => {
    const p = await plan("en");
    expect(p.doc.querySelector("#send-to-load").disabled).toBe(true);
    await p.click("#confirm");
    await vi.waitFor(() => expect(p.doc.querySelector("#send-to-load").disabled).toBe(false));
    await p.click("#send-to-load");
    await vi.waitFor(() => expect(p.sent).toHaveLength(1));
    const [id, input] = p.sent[0]!;
    const n = input.pallets.length;
    const truck = await start("truck", "uk");
    await truck.handlers.get(id)!({ input });
    await truck.settle();
    const jobs = () => [...truck.doc.querySelectorAll("#orders .job")].map((e: any) => e.value);
    expect(jobs()).toEqual(["J-1"]);
    expect(truck.doc.querySelectorAll("#orders .pallet")).toHaveLength(n);
    expect(truck.doc.querySelector("#results").textContent).toContain(`палет ${n}, нових точок 1`);
    expect(truck.doc.querySelector("#results").textContent).toContain("«Розкласти»");
    expect((truck.stored.get("state") as any).orders).toHaveLength(1);
    await truck.click("#nest");
    expect(truck.posted.filter((m) => m.type === "error")).toEqual([]);
    expect(truck.posted.find((m) => m.type === "result").result.placed).toHaveLength(n);
    await expect(truck.handlers.get(id)!({ input: { orders: [] } })).rejects.toThrow();
    expect(jobs()).toEqual(["J-1"]);
  });

  it("shows a validation message with its label and value translated, and follows a language change", async () => {
    const p = await start("pallet", "uk");
    const status = () => p.doc.querySelector("#status").textContent;
    const id = p.posted.find((m) => m.panelId)?.panelId;
    p.deliver({ panelId: id, type: "error", message: "Product row 3 length must be a finite positive number up to 1,000,000." });
    expect(status()).toBe("Рядок виробу 3, довжина: потрібне додатне число до 1 000 000.");
    p.switchTo("es");
    expect(status()).toBe("Fila de producto 3, longitud: debe ser un número positivo hasta 1 000 000.");
    p.switchTo("en");
    expect(status()).toBe("Product row 3 length must be a finite positive number up to 1,000,000.");
  });
});
