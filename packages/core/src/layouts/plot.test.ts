import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { Entity, ViewportEntity } from "../entities";
import { rgbaToPngDataUrl } from "../eps/png";
import { layoutPageSize, layoutToSvg, plotColor, plotLayoutsToPdf, viewportContents } from "./plot";
import { paperSpec, newLayout } from "./types";
import { planTitleBlock } from "./titleBlock";
import { modelToPaper, newViewport, paperToModel } from "./viewport";

/**
 * Plotting is where the sheet leaves the screen. What breaks if this regresses: a viewport that prints at the
 * wrong scale or position (a 1:50 view that measures 1:49 on paper), model geometry spilling outside its window,
 * or a multi-sheet file whose pages share one size. The PDF text is uncompressed, so geometry is checked in it.
 */
const PT = 72 / 25.4;
const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

function setup() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "add-layout", layout: newLayout("Plan", paperSpec("A4", "landscape")) });
  bus.execute({ type: "add-layout", layout: newLayout("Detail", paperSpec("A3", "portrait")) });
  bus.execute({ type: "add-entity", entity: { id: "m1", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, color: "#ff0000" } as Entity });
  bus.execute({ type: "add-entity", entity: { id: "far", type: "line", a: { x: 9000, y: 9000 }, b: { x: 9100, y: 9000 } } as Entity });
  bus.execute({
    type: "add-entity",
    entity: newViewport({ x: 48.5, y: 55, w: 200, h: 100 }, { center: { x: 50, y: 0 }, scale: 0.5 }, { id: "vp1", space: "Plan" }),
  });
  return { doc, bus };
}

describe("layout plot", () => {
  it("prints what a window shows but not the window's frame, in PDF as in SVG", () => {
    const { doc, bus } = setup();
    const strokes = () => (latin1(plotLayoutsToPdf(doc, ["Plan"])!).match(/ S\n/g) ?? []).length;
    const shown = strokes();
    expect(shown).toBeGreaterThan(0);
    bus.execute({ type: "delete-entities", ids: ["m1"] });
    expect(strokes()).toBe(0);
    expect(layoutToSvg(doc, "Plan")).not.toMatch(/<(line|path|polyline)/);
  });

  it("pages take their layout's paper size, in order", () => {
    const { doc } = setup();
    const text = latin1(plotLayoutsToPdf(doc, ["Plan", "Detail"])!);
    expect((text.match(/\/Type \/Page /g) ?? []).length).toBe(2);
    const boxes = [...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(boxes).toHaveLength(2);
    expect(boxes[0][0]).toBeCloseTo(297 * PT, 1);
    expect(boxes[0][1]).toBeCloseTo(210 * PT, 1);
    expect(boxes[1][0]).toBeCloseTo(297 * PT, 1);
    expect(boxes[1][1]).toBeCloseTo(420 * PT, 1);
    expect(layoutPageSize(newLayout("x", paperSpec("A4", "portrait"))).width).toBeCloseTo(210 * PT, 6);
  });

  it("a viewport prints the model at its scale, clipped to the window", () => {
    const { doc } = setup();
    const text = latin1(plotLayoutsToPdf(doc, ["Plan"])!);
    const clipAt = text.indexOf(" h W n");
    expect(clipAt).toBeGreaterThan(0);
    // Model (0,0)-(100,0) at 1:2 about view centre (50,0) lands at paper x 123.5..173.5, y 105.
    const m = /([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/g;
    const segs = [...text.matchAll(m)].map((r) => r.slice(1, 5).map(Number));
    const model = segs.find((s) => Math.abs(s[0] - 123.5 * PT) < 0.01 && Math.abs(s[2] - 173.5 * PT) < 0.01);
    expect(model, JSON.stringify(segs)).toBeTruthy();
    expect(model![1]).toBeCloseTo(105 * PT, 2);
    expect(model![3]).toBeCloseTo(105 * PT, 2);
    // It is drawn inside the clip (after it, before the closing Q), and the far-away line is culled.
    expect(text.indexOf(model!.slice(0, 1).map((v) => String(Math.round(v * 1000) / 1000))[0], clipAt)).toBeGreaterThan(clipAt);
    expect(segs.some((s) => s[0] > 1000)).toBe(false);
  });

  it("a picture prints on the sheet at paper size and in the window at the view's scale", () => {
    const { doc, bus } = setup();
    const dataUrl = rgbaToPngDataUrl(1, 1, Uint8Array.of(9, 9, 9, 255));
    bus.execute({ type: "add-entity", entity: { id: "logo", type: "image", insert: { x: 10, y: 10 }, width: 30, height: 20, rotation: 0, dataUrl, space: "Plan" } as Entity });
    bus.execute({ type: "add-entity", entity: { id: "photo", type: "image", insert: { x: 0, y: 0 }, width: 60, height: 40, rotation: 0, dataUrl } as Entity });
    const text = latin1(plotLayoutsToPdf(doc, ["Plan"])!);
    const widths = [...text.matchAll(/([\d.]+) 0 0 ([\d.]+) [\d.]+ [\d.]+ cm \/Im1 Do/g)].map((m) => [Number(m[1]) / PT, Number(m[2]) / PT].map(Math.round));
    expect(widths).toEqual([[30, 20], [30, 20]]);
  });

  it("frozen layers stay out of that viewport, and hidden layers out of the file", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "update-entity", entity: { ...doc.get("m1")!, layer: "WALLS" } as Entity });
    bus.execute({ type: "update-entity", entity: { ...doc.get("vp1")!, frozenLayers: ["WALLS"] } as Entity });
    const frozen = latin1(plotLayoutsToPdf(doc, ["Plan"])!);
    expect(frozen).not.toContain(String(Math.round(123.5 * PT * 1000) / 1000));
    bus.execute({ type: "update-entity", entity: { ...doc.get("vp1")!, frozenLayers: undefined } as Entity });
    bus.execute({ type: "put-table-record", table: "layers", record: { name: "WALLS", visible: false } });
    expect(latin1(plotLayoutsToPdf(doc, ["Plan"])!)).not.toContain(String(Math.round(123.5 * PT * 1000) / 1000));
  });

  it("monochrome inks black, grayscale keeps luminance, lineweights print at true mm", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "update-entity", entity: { ...doc.get("m1")!, lineweight: 0.5 } as Entity });
    const asShown = latin1(plotLayoutsToPdf(doc, ["Plan"], { plotStyle: "as displayed" })!);
    expect(asShown).toContain("1 0 0 RG");
    expect(asShown).toContain(`${Math.round(0.5 * PT * 1000) / 1000} w`);
    expect(latin1(plotLayoutsToPdf(doc, ["Plan"], { plotStyle: "monochrome" })!)).not.toContain("1 0 0 RG");
    expect(plotColor("#ff0000", "grayscale")).toBe("#4c4c4c");
    expect(plotColor("#ff0000", "monochrome")).toBe("#000000");
    expect(plotColor("tomato", "grayscale")).toBe("tomato");
  });

  it("title block fields are evaluated for the sheet being plotted", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "batch", commands: planTitleBlock(doc, "Detail")! });
    const text = latin1(plotLayoutsToPdf(doc, ["Plan", "Detail"])!);
    expect(text).toContain("(2 / 2)");
  });

  it("returns null when no named layout exists, skips unknown names", () => {
    const { doc } = setup();
    expect(plotLayoutsToPdf(doc, ["Nope"])).toBeNull();
    expect((latin1(plotLayoutsToPdf(doc, ["Nope", "Plan"])!).match(/\/Type \/Page /g) ?? []).length).toBe(1);
  });
});

describe("L-05 annotative objects in a plotted viewport", () => {
  const sizes = (pdf: Uint8Array) => [...latin1(pdf).matchAll(/\/F\d+ ([\d.]+) Tf/g)].map((m) => Number(m[1]));
  const note = (o: object) => ({ id: "n1", type: "text", at: { x: 50, y: 0 }, text: "Hi", height: 3, rotation: 0, ...o }) as Entity;

  it("an annotative note keeps its paper height; plain text shrinks with the view", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "add-entity", entity: note({ annotative: true }) });
    const annotative = sizes(plotLayoutsToPdf(doc, ["Plan"])!);
    bus.execute({ type: "update-entity", entity: note({}) });
    const plain = sizes(plotLayoutsToPdf(doc, ["Plan"])!);
    expect(annotative.length).toBeGreaterThan(0);
    // Viewport is 1:2: plain 3 mm model text prints 1.5 mm, the annotative one prints its 3 mm.
    expect(annotative[0] / plain[0]).toBeCloseTo(2, 3);
  });

  it("leaves out text that does not support the viewport's scale unless all are shown", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "add-entity", entity: note({ annotative: true, annoScales: ["1:50"] }) });
    expect(sizes(plotLayoutsToPdf(doc, ["Plan"])!)).toHaveLength(0);
    bus.execute({ type: "set-settings", patch: { annoAllVisible: true } });
    expect(sizes(plotLayoutsToPdf(doc, ["Plan"])!)).toHaveLength(1);
    bus.execute({ type: "set-settings", patch: { annoAllVisible: null as unknown as undefined } });
    bus.execute({ type: "update-entity", entity: note({ annotative: true, annoScales: ["1:2"] }) });
    expect(sizes(plotLayoutsToPdf(doc, ["Plan"])!)).toHaveLength(1);
  });
});

describe("hatches and fills under a plot style", () => {
  /** Fill colours set in the content stream, as "r g b". */
  const fills = (text: string) => new Set([...text.matchAll(/([\d.]+) ([\d.]+) ([\d.]+) rg\b/g)].map((m) => m.slice(1, 4).map((v) => Number(v).toFixed(2)).join(" ")));
  const square = [
    { type: "line" as const, a: { x: 20, y: 20 }, b: { x: 60, y: 20 } },
    { type: "line" as const, a: { x: 60, y: 20 }, b: { x: 60, y: 60 } },
    { type: "line" as const, a: { x: 60, y: 60 }, b: { x: 20, y: 60 } },
    { type: "line" as const, a: { x: 20, y: 60 }, b: { x: 20, y: 20 } },
  ];
  function plot(plotStyle: "as displayed" | "monochrome" | "grayscale") {
    const { doc, bus } = setup();
    bus.execute({ type: "add-entity", entity: { id: "h", type: "hatch", space: "Plan", loops: [{ outer: true, edges: square }], paint: { kind: "solid", color: "#ff0000" }, style: "normal" } as unknown as Entity });
    return fills(latin1(plotLayoutsToPdf(doc, ["Plan"], { plotStyle })!));
  }

  it("prints a red solid hatch red, black or gray as the style says", () => {
    expect(plot("as displayed")).toContain("1.00 0.00 0.00");
    const mono = plot("monochrome");
    expect(mono).not.toContain("1.00 0.00 0.00");
    expect(mono).toContain("0.00 0.00 0.00");
    const gray = plot("grayscale");
    expect(gray).not.toContain("1.00 0.00 0.00");
    expect(gray).toContain("0.30 0.30 0.30");
  });
});

// L-06 / SV-05: the same sheet as SVG. A viewport that lands at the wrong place or scale, or model geometry
// outside its window, is the failure that matters; the sheet must open at its true paper size.
describe("layout SVG", () => {
  it("is the sheet at true size with each viewport clipped and mapped through its scale", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "add-entity", entity: { id: "note", type: "text", at: { x: 20, y: 20 }, text: "SHEET", height: 5, rotation: 0, space: "Plan" } as Entity });
    const svg = layoutToSvg(doc, "Plan")!;
    expect(svg).toContain('width="297mm" height="210mm" viewBox="0 0 297 210"');
    expect(svg).toMatch(/<clipPath id="vp1"><polygon points="[^"]+"\/><\/clipPath>/);
    // Model line (0,0)-(100,0), view centre (50,0) at 1:2, window centred at (148.5,105): x 123.5..173.5, SVG y = 210 - 105.
    const group = svg.slice(svg.indexOf('data-viewport="1"'));
    expect(group).toMatch(/<line x1="123.5" y1="105" x2="173.5" y2="105"/);
    // The far line is outside the window: culled, not just clipped.
    expect(svg).not.toContain("9000");
    // The sheet's own text is in paper mm, outside the viewport group.
    expect(svg.slice(0, svg.indexOf('data-viewport="1"'))).not.toContain("SHEET");
    expect(svg).toContain("SHEET");
    expect(layoutToSvg(doc, "Nope")).toBeNull();
  });

  it("follows the plot style and laser mode", () => {
    const { doc, bus } = setup();
    bus.execute({ type: "add-entity", entity: { id: "note", type: "text", at: { x: 20, y: 20 }, text: "A1", height: 5, rotation: 0, space: "Plan" } as Entity });
    expect(layoutToSvg(doc, "Plan")).toContain("#ff0000");
    expect(layoutToSvg(doc, "Plan", { plotStyle: "monochrome" })).not.toContain("#ff0000");
    const laser = layoutToSvg(doc, "Plan", { mode: "laser" })!;
    expect(laser).not.toContain("<text");
    expect(laser).toContain('stroke-width="0.01"');
  });

  it("an empty layout is still a sheet", () => {
    const { doc } = setup();
    const svg = layoutToSvg(doc, "Detail")!;
    expect(svg).toContain('width="297mm" height="420mm"');
    expect(svg).not.toContain("clipPath");
  });
});

describe("a twisted viewport in the outputs (L-07)", () => {
  const turned = () => {
    const { doc, bus } = setup();
    const vp = doc.get("vp1") as ViewportEntity;
    bus.execute({ type: "update-entity", entity: { ...vp, twist: Math.PI / 6 } });
    return { doc, vp: doc.get("vp1") as ViewportEntity };
  };

  it("the PDF turns the window's content about its centre, inside the clip", () => {
    const { doc, vp } = turned();
    const text = latin1(plotLayoutsToPdf(doc, ["Plan"])!);
    const cm = /h W n\n([-\d. ]+) cm\n/.exec(text)![1].split(" ").map(Number);
    const rest = text.slice(text.indexOf(" cm\n"));
    const seg = [...rest.matchAll(/([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l S/g)].map((r) => r.slice(1, 5).map(Number)).find((q) => Math.abs(q[0] - 123.5 * PT) < 0.01)!;
    const at = (x: number, y: number) => ({ x: cm[0] * x + cm[2] * y + cm[4], y: cm[1] * x + cm[3] * y + cm[5] });
    const want = modelToPaper(vp, { x: 100, y: 0 });
    const got = at(seg[2], seg[3]);
    expect(got.x).toBeCloseTo(want.x * PT, 1);
    expect(got.y).toBeCloseTo(want.y * PT, 1);
    expect((text.match(/(^|\n)q\n/g) ?? []).length).toBe((text.match(/\nQ(?=\n)/g) ?? []).length);
  });

  it("the SVG turns it the same way", () => {
    const { doc, vp } = turned();
    const svg = layoutToSvg(doc, "Plan")!;
    const [deg, cx, cy] = /<g clip-path="url\(#vp1\)"[^>]*><g transform="rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)">/.exec(svg)!.slice(1).map(Number);
    expect(deg).toBeCloseTo(-30, 6); // SVG turns clockwise
    expect([cx, cy]).toEqual([vp.center.x, 210 - vp.center.y]);
    expect(layoutToSvg(setup().doc, "Plan")).not.toContain("rotate(");
  });

  it("prints what the turned window reaches and an unturned one would not", () => {
    const { doc, vp } = turned();
    const corner = paperToModel(vp, { x: vp.center.x + 99, y: vp.center.y + 49 });
    const e = { id: "corner", type: "circle", center: corner, radius: 0.5 } as Entity;
    expect(viewportContents(doc, vp, [e], "as displayed")).toHaveLength(1);
    expect(viewportContents(doc, { ...vp, twist: undefined }, [e], "as displayed")).toHaveLength(0);
  });
});
