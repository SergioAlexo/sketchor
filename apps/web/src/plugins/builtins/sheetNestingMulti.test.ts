import { describe, expect, it } from "vitest";
import { entitiesToDxf, translated, type Entity, type HighlightMark } from "@sketchor/core";
import { polyline, type Command } from "@sketchor/plugin-sdk";
import plugin from "./sheetNestingPlugin";

/**
 * Multi-material nesting end to end, through the plugin's own message
 * handlers: drawings added for a list, a CSV with two thicknesses of mild
 * steel and one of stainless, an Amada machine file, Calculate, then the
 * exports. What this guards: every thickness must come out on sheets of its
 * own (a 3 mm part on a 10 mm sheet is scrap), each group must be spaced and
 * cut with *its* kerf (the machine file's row for that thickness, or the
 * group's own), and the exports must say which group a sheet belongs to.
 * The panel cannot run here, so a fake host stands in for the app.
 */

const rect = (w: number, h: number) => polyline([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }], true);

interface Saved {
  name: string;
  data: string | Uint8Array;
}

async function startPlugin() {
  const store = new Map<string, unknown>();
  const posted: Record<string, unknown>[] = [];
  const notes: { message: string; error: boolean }[] = [];
  const tabs: { title: string; commands: Command[] }[] = [];
  const saved: Saved[] = [];
  const printed: string[] = [];
  /** The active tab, as the host would report it. */
  const canvas = { entities: [] as Entity[], selection: [] as string[], marks: [] as HighlightMark[] };
  let onDoc: ((m: { entities: Entity[] }) => void) | null = null;
  let onMessage: ((m: unknown) => Promise<void> | void) | null = null;
  const noop = () => undefined;
  const sketchor = {
    app: {
      displayUnit: async () => ({ unit: "mm", perMm: 1, label: "mm" }),
      onDisplayUnitChange: async () => noop,
      openDocumentTab: async (title: string, commands: Command[]) => {
        tabs.push({ title, commands });
      },
    },
    storage: {
      get: async (k: string) => store.get(k),
      set: async (k: string, v: unknown) => void store.set(k, JSON.parse(JSON.stringify(v))),
    },
    ui: {
      show: async () => undefined,
      postMessage: async (m: Record<string, unknown>) => void posted.push(m),
      onMessage: (fn: (m: unknown) => Promise<void> | void) => {
        onMessage = fn;
        return noop;
      },
      notify: (message: string, o?: { error?: boolean }) => void notes.push({ message, error: !!o?.error }),
      highlight: async (m: HighlightMark[] | null) => void (canvas.marks = m ?? []),
      saveFile: async (name: string, data: string | Uint8Array) => {
        saved.push({ name, data });
        return { saved: true, name };
      },
      pickFolder: async () => null,
      readPickedFile: async () => "",
      print: (html: string) => void printed.push(html),
      printFolder: async () => null,
      pickPrintFolder: async () => null,
    },
    selection: { onChange: async () => noop, read: async () => canvas.selection },
    document: {
      read: async () => ({ entities: canvas.entities, constraints: [] }),
      onChange: async (fn: typeof onDoc) => {
        onDoc = fn;
        return noop;
      }, apply: async () => undefined,
    },
    commands: { register: noop },
  };
  await plugin.activate(sketchor as never);
  const send = async (m: Record<string, unknown>) => {
    posted.length = 0;
    await onMessage!(m);
  };
  const lastView = () => [...posted].reverse().find((m) => m.type === "view") as Record<string, any> | undefined;
  /** Shows a tab with these entities (an edit, or a switch); `settle` waits out the plugin's debounce. */
  const show = async (entities: Entity[], settle = true) => {
    canvas.entities = entities;
    onDoc!({ entities });
    if (settle) await new Promise((res) => setTimeout(res, 200));
  };
  return { canvas, printed, show, send, posted, notes, tabs, saved, lastView };
}

const CSV = ["Part,Qty,Material,Thickness (mm)", "plate-a,3,S235,3", "plate-b,2,S235,10", "plate-a,2,AISI 304,2", "plate-b,1,S235,3"].join("\n");

describe("multi-material nesting from a CSV", () => {
  it("nests each material + thickness on its own sheets with its own kerf, and tags the exports", async () => {
    const h = await startPlugin();
    await h.send({ type: "job-set", patch: { mode: "groups", timeMs: 0, outputUnit: "mm" } });
    await h.send({
      type: "add-files",
      forGroups: true,
      files: [
        { name: "plate-a.dxf", text: entitiesToDxf([rect(200, 100)], 4, 1) },
        { name: "plate-b.dxf", text: entitiesToDxf([rect(300, 150)], 4, 1) },
      ],
    });
    // Drawings for a list are not manual parts.
    expect(h.lastView()!.job.parts).toEqual([]);
    expect(h.lastView()!.addedDrawings).toBe(2);

    // An Amada machine file supplies the kerf per thickness.
    await h.send({ type: "profile-new", preset: "amada-ensis-3015aj-6kw" });
    const view = h.lastView()!;
    const prof = view.profiles.find((p: { name: string }) => /ENSIS-3015 AJ 6 kW/.test(p.name));
    expect(prof).toBeDefined();
    await h.send({ type: "job-set", patch: { profileId: prof.id } });

    await h.send({ type: "make-groups", text: CSV });
    const groups = h.lastView()!.groups as { id: string; label: string; kerfAuto: string; kerfFrom: string; items: { num: string; qty: number; state: string }[] }[];
    expect(groups.map((g) => g.label)).toEqual(["Carbon steel 3 mm", "Carbon steel 10 mm", "Stainless 2 mm"]);
    expect(groups.map((g) => g.items.map((i) => `${i.num}x${i.qty}`).join(" "))).toEqual(["plate-ax3 plate-bx1", "plate-bx2", "plate-ax2"]);
    expect(groups.every((g) => g.items.every((i) => i.state === "ok"))).toBe(true);
    // The ENSIS 6 kW table: mild steel 3 mm 0.15, 10 mm 0.4, stainless 2 mm 0.12.
    expect(groups.map((g) => [g.kerfAuto, g.kerfFrom])).toEqual([
      ["0.15 mm", "machine"],
      ["0.4 mm", "machine"],
      ["0.12 mm", "machine"],
    ]);

    // The stainless group gets its own kerf typed in; it wins over the machine file.
    await h.send({ type: "group-set", id: groups[2]!.id, patch: { kerf: "0.2" } });
    expect(h.lastView()!.groups[2]).toMatchObject({ kerfAuto: "0.2 mm", kerfFrom: "group" });

    await h.send({ type: "nest" });
    const result = h.posted.find((m) => m.type === "result") as Record<string, any>;
    expect(result, JSON.stringify(h.notes)).toBeDefined();
    expect(result.unplaced).toEqual([]);
    expect(result.kpis.placed).toBe(3 + 1 + 2 + 2);
    // Each sheet belongs to exactly one group, and every group has a sheet.
    const sheetGroups = new Set((result.cards as { group: string }[]).map((c) => c.group));
    expect([...sheetGroups].sort()).toEqual(["Carbon steel 10 mm", "Carbon steel 3 mm", "Stainless 2 mm"]);
    expect((result.sheetLabels as string[]).every((l) => /Carbon steel 3 mm|Carbon steel 10 mm|Stainless 2 mm/.test(l))).toBe(true);
    expect(h.tabs).toHaveLength(1);

    // ZIP: one folder per group.
    await h.send({ type: "export-dxf", sheetIndex: -1, preset: "laser" });
    const zip = h.saved.find((f) => f.name === "nest-sheets.zip")!;
    const names = new TextDecoder().decode(zip.data as Uint8Array);
    expect(names).toContain("Carbon-steel-3mm/nest-sheet-01.dxf");
    expect(names).toMatch(/Carbon-steel-10mm\/nest-sheet-0\d\.dxf/);
    expect(names).toMatch(/Stainless-2mm\/nest-sheet-0\d\.dxf/);

    // G-code: the path is offset by the sheet's own kerf. Same 300 x 150 part on a 3 mm and a 10 mm sheet:
    // the cut outline grows by the kerf, so the two programs' outlines differ by 0.4 - 0.15 mm.
    const labels = result.sheetLabels as string[];
    const sheetOf = (g: string) => labels.findIndex((l) => l.includes(g));
    const gcodeFor = async (i: number) => {
      await h.send({ type: "export-gcode", sheetIndex: i });
      return h.saved[h.saved.length - 1]!;
    };
    const thin = await gcodeFor(sheetOf("Carbon steel 3 mm"));
    const thick = await gcodeFor(sheetOf("Carbon steel 10 mm"));
    expect(thin.name).toMatch(/^Carbon-steel-3mm_nest-sheet-\d+\.nc$/);
    expect(thick.name).toMatch(/^Carbon-steel-10mm_nest-sheet-\d+\.nc$/);
    expect(String(thick.data)).toContain("Carbon steel 10 mm");
    const widestCut = (text: string): number => {
      // Group the G1 moves of each contour and return the largest contour's X extent.
      let best = 0, xs: number[] = [];
      for (const ln of text.split("\n")) {
        const x = /^G1\b.*X(-?[\d.]+)/.exec(ln);
        if (x) xs.push(Number(x[1]));
        else if (/^G0\b/.test(ln) && xs.length) {
          best = Math.max(best, Math.max(...xs) - Math.min(...xs));
          xs = [];
        }
      }
      if (xs.length) best = Math.max(best, Math.max(...xs) - Math.min(...xs));
      return best;
    };
    expect(widestCut(String(thick.data)) - widestCut(String(thin.data))).toBeCloseTo(0.4 - 0.15, 2);
  }, 60_000);

  it("a pasted CAD BOM with SHEET materials keeps its old reading", async () => {
    const h = await startPlugin();
    await h.send({ type: "make-groups", text: "Part Number,Qty,Material\nPN-1,2,\"SHEET, AL 5052 .125\"\nPN-2,1,TUBE 1x1\n" });
    const groups = h.lastView()!.groups as { label: string; thicknessUnit: string; items: unknown[] }[];
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ label: 'AL 5052 0.125"', thicknessUnit: "in" });
    expect(h.notes.some((n) => /non-sheet row/.test(n.message))).toBe(true);
  });

  it("a sheet size from the list is offered (and selected) even when it is not in the catalog", async () => {
    const h = await startPlugin();
    await h.send({ type: "make-groups", text: "Part,Qty,Material,Thickness,Sheet\nA,1,S235,3 mm,3000x1500 mm\n" });
    const g = h.lastView()!.groups[0] as { sheet: { w: number; h: number }; sheetOptions: { w: number; h: number; label: string }[] };
    expect(g.sheetOptions[0]!.label).toMatch(/from the list/);
    expect(g.sheetOptions[0]!.w).toBeCloseTo(g.sheet.w, 9);
    expect(g.sheet.w * 25.4).toBeCloseTo(1500, 2);
  });

  it("an unreadable list is an error message, not a throw", async () => {
    const h = await startPlugin();
    await h.send({ type: "make-groups", text: "\n\n;;;\n" });
    expect(h.posted.some((m) => m.type === "error")).toBe(true);
  });
});

/**
 * NF-08: the report, the sheet DXFs and the G-code must describe the drawing
 * the user is looking at. Whatever is edited on the layout tab after Calculate
 * has to reach the paper the shop cuts from, or be called out.
 */
describe("the report follows the layout tab", () => {
  const drawn = (cmds: Command[]) => cmds.flatMap((c) => (c.type === "add-entity" ? [c.entity as Entity] : []));
  const nested = async () => {
    const h = await startPlugin();
    const plate = { ...rect(200, 100), id: "plate" } as Entity;
    const hole = { id: "hole", type: "circle", layer: "0", center: { x: 50, y: 50 }, radius: 10 } as Entity;
    await h.show([plate, hole]);
    h.canvas.selection = ["plate", "hole"];
    await h.send({ type: "job-set", patch: { timeMs: 0, outputUnit: "mm" } });
    await h.send({ type: "add-selection" });
    await h.send({ type: "nest" });
    expect(h.tabs, JSON.stringify(h.notes)).toHaveLength(1);
    const layout = drawn(h.tabs[0]!.commands);
    await h.show(layout);
    h.notes.length = 0;
    return { h, layout, source: [plate, hole] };
  };
  const gcode = async (h: Awaited<ReturnType<typeof startPlugin>>) => {
    await h.send({ type: "export-gcode", sheetIndex: 0 });
    return String(h.saved[h.saved.length - 1]!.data);
  };

  it("an untouched layout says nothing and exports as calculated", async () => {
    const { h } = await nested();
    await gcode(h);
    expect(h.notes.filter((n) => /layout|by hand/.test(n.message))).toEqual([]);
  }, 60_000);

  it("a hole made larger on the layout is cut larger", async () => {
    const { h, layout } = await nested();
    const before = await gcode(h);
    await h.show(layout.map((e) => (e.type === "circle" ? { ...e, radius: 20 } : e)));
    const after = await gcode(h);
    expect(after).not.toBe(before);
    expect(h.notes.some((n) => /1 reshaped/.test(n.message))).toBe(true);
  }, 60_000);

  it("keeps the edits when another tab is active, even one switched to straight after the edit", async () => {
    const { h, layout, source } = await nested();
    const before = await gcode(h);
    await h.show(layout.map((e) => (e.type === "circle" ? { ...e, radius: 20 } : e)), false);
    await h.show(source);
    expect(await gcode(h)).not.toBe(before);
    expect(h.notes.some((n) => /as it was last seen there/.test(n.message))).toBe(true);
  }, 60_000);

  it("warns about a shape added by hand on a sheet, which no output contains", async () => {
    const { h, layout } = await nested();
    const part = layout.find((e) => e.type === "circle")!;
    await h.show([...layout, { ...translated(part, 5, 5), id: "pasted" } as Entity]);
    expect(h.canvas.marks.some((m) => /added by hand/.test(m.label ?? ""))).toBe(true);
    await gcode(h);
    expect(h.notes.some((n) => n.error && /added by hand/.test(n.message))).toBe(true);
  }, 60_000);
});

describe("a multi-material report after a part was removed by hand", () => {
  it("lists the part as unplaced under its own material, and leaves the other material alone", async () => {
    const h = await startPlugin();
    await h.send({ type: "job-set", patch: { mode: "groups", timeMs: 0, outputUnit: "mm" } });
    await h.send({ type: "add-files", forGroups: true, files: [{ name: "plate-a.dxf", text: entitiesToDxf([rect(200, 100)], 4, 1) }] });
    await h.send({ type: "make-groups", text: "Part,Qty,Material,Thickness (mm)\nplate-a,3,S235,3\nplate-a,2,AISI 304,2" });
    await h.send({ type: "nest" });
    expect(h.tabs, JSON.stringify(h.notes)).toHaveLength(1);
    const layout = h.tabs[0]!.commands.flatMap((c) => (c.type === "add-entity" ? [c.entity as Entity] : []));
    await h.show(layout);
    await h.send({ type: "print" });
    const part = layout.find((e) => e.type === "polyline" && e.layer === "Nest Parts")!;
    expect(part).toBeDefined();
    await h.show(layout.filter((e) => e !== part));
    await h.send({ type: "print" });
    // Every "plate-a | ordered | placed | unplaced" row of the per-material tables.
    const rows = (html: string) => [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/gs)].map((m) => m[1]!.replace(/<[^>]+>/g, " ").trim().split(/\s+/).join(" ")).filter((t) => /^plate-a\.dxf \d+ \d+ \d+$/.test(t)).sort();
    expect(rows(h.printed[0]!)).toEqual(["plate-a.dxf 2 2 0", "plate-a.dxf 3 3 0"]);
    expect([["plate-a.dxf 2 1 1", "plate-a.dxf 3 3 0"], ["plate-a.dxf 2 2 0", "plate-a.dxf 3 2 1"]]).toContainEqual(rows(h.printed[1]!));
  }, 60_000);
});

/** NF-06: on a big drawing nobody can tell which parts are already in the list; the outlines say so. */
describe("parts already in the job are marked on the drawing", () => {
  it("marks them while their shapes are there, with the quantity, and clears them with the job", async () => {
    const h = await startPlugin();
    const a = { ...rect(200, 100), id: "a" } as Entity;
    const b = translated({ ...rect(50, 50), id: "b" } as Entity, 500, 0);
    await h.show([a, b]);
    expect(h.canvas.marks).toEqual([]);
    h.canvas.selection = ["a"];
    await h.send({ type: "add-selection" });
    await h.show([a, b]);
    expect(h.canvas.marks).toHaveLength(1);
    expect(h.canvas.marks[0]).toMatchObject({ tone: "info" });
    expect(h.canvas.marks[0]!.label).toMatch(/\u00d71$/);
    await h.send({ type: "part-set", key: h.lastView()!.job.parts[0].key, patch: { qty: 4 } });
    await new Promise((res) => setTimeout(res, 0));
    expect(h.canvas.marks[0]!.label).toMatch(/\u00d74$/);
    await h.show([b]);
    expect(h.canvas.marks).toEqual([]);
    await h.show([a, b]);
    expect(h.canvas.marks).toHaveLength(1);
    await h.send({ type: "clear" });
    await new Promise((res) => setTimeout(res, 0));
    expect(h.canvas.marks).toEqual([]);
  });
});
