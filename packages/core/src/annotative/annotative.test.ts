import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { entitiesToDxf2018 } from "../dxfw";
import { parseDxf } from "../dxf";
import { diffToCommands, parseCode, toCode } from "../sketchtext";
import type { Entity, InsertEntity, TextEntity } from "../entities";
import { flattenInserts } from "../blocks/evaluate";
import { insertContents } from "../kinds/insert";
import { entitiesToSvgDocument } from "../svg";
import "../kinds/builtin";
import { kindHitDistance } from "../kinds/registry";
import {
  addScaleCommands, annotatedFor, annotationFactor, annotationScaleList, annotationViewOf, fromAnnotated, shownIn, parseAnnotationScale, removeScaleCommands,
  sameAnnotationScale, scaledForAnnotation, setAnnotationScaleCommands, setAnnotativeCommands, supportsScale, viewportAnnotationScale, withScaleRemoved,
  moveAtScaleCommands, resetScaleOffsetsCommands, scaleOffsetOf, withAnnotative, withScaleOffset,
} from "./annotative";

/**
 * D-08: if scale maths drifts, text printed on a 1:50 sheet stops being 2.5 mm tall; if the flag or the scale list is
 * lost on a round trip, a drawing's notes silently change size. The renderer and the PDF plotter share annotatedFor.
 */
const text = (o: Partial<TextEntity> = {}): TextEntity => ({ id: "t1", type: "text", at: { x: 5, y: 5 }, text: "A", height: 2.5, rotation: 0, annotative: true, annoScales: ["1:50"], ...o });

describe("scale names", () => {
  it("parses ratios and architectural forms", () => {
    expect(parseAnnotationScale("1:50")).toBeCloseTo(0.02);
    expect(parseAnnotationScale("2:1")).toBe(2);
    expect(parseAnnotationScale('1"=1\'-0"')).toBeCloseTo(1 / 12);
    expect(parseAnnotationScale('1/4"=1\'-0"')).toBeCloseTo(1 / 48);
    expect(parseAnnotationScale('1"=10\'')).toBeCloseTo(1 / 120);
  });
  it("rejects nonsense and degenerate ratios", () => {
    for (const bad of ["", "abc", "0:1", "1:0", "-1:5", '0"=1\'']) expect(parseAnnotationScale(bad)).toBeNull();
  });
  it("factor is model per paper, 1 when unknown", () => {
    expect(annotationFactor("1:50")).toBeCloseTo(50);
    expect(annotationFactor("2:1")).toBeCloseTo(0.5);
    expect(annotationFactor("junk")).toBe(1);
    expect(annotationFactor(undefined)).toBe(1);
  });
  it("same scale compares by value", () => {
    expect(sameAnnotationScale("1:50", "1 : 50.0")).toBe(true);
    expect(sameAnnotationScale("1:50", "1:100")).toBe(false);
  });
  it("list falls back to defaults", () => {
    expect(annotationScaleList({})).toContain("1:50");
    expect(annotationScaleList({ annotationScales: [] })).toContain("1:50");
    expect(annotationScaleList({ annotationScales: ["1:7"] })).toEqual(["1:7"]);
  });
});

describe("annotatedFor", () => {
  it("leaves non-annotative entities alone", () => {
    const line = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } } as unknown as Entity;
    expect(annotatedFor(line, "1:50")).toBe(line);
    const t = text({ annotative: false });
    expect(annotatedFor(t, "1:50")).toBe(t);
  });
  it("scales text height by model-per-paper", () => {
    expect((annotatedFor(text(), "1:50") as TextEntity).height).toBeCloseTo(125);
    expect((annotatedFor(text({ annoScales: undefined }), "1:10") as TextEntity).height).toBeCloseTo(25);
  });
  it("hides unsupported scales unless allVisible, then uses its own first scale", () => {
    expect(annotatedFor(text(), "1:100")).toBeNull();
    expect((annotatedFor(text(), "1:100", { allVisible: true }) as TextEntity).height).toBeCloseTo(125);
  });
  it("scales mtext, hatch pattern, insert and dimension", () => {
    const m = scaledForAnnotation({ id: "m", type: "mtext", at: { x: 0, y: 0 }, width: 10, attachment: 1, text: "x", height: 2, rotation: 0 } as Entity, 5);
    expect(m.type === "mtext" && [m.height, m.width]).toEqual([10, 50]);
    const h = scaledForAnnotation({ id: "h", type: "hatch", loops: [], style: "normal", paint: { kind: "pattern", name: "ANSI31", scale: 1, angle: 0 } } as Entity, 5);
    expect(h.type === "hatch" && h.paint.kind === "pattern" && h.paint.scale).toBe(5);
    const solid = { id: "h2", type: "hatch", loops: [], style: "normal", paint: { kind: "solid", color: "#fff" } } as Entity;
    expect(scaledForAnnotation(solid, 5)).toBe(solid);
    const i = scaledForAnnotation({ id: "i", type: "insert", block: "B", insert: { x: 0, y: 0 }, scale: { x: 1, y: -1 }, rotation: 0 } as Entity, 5);
    expect(i.type === "insert" && i.scale).toEqual({ x: 5, y: -5 });
    const d = scaledForAnnotation({ id: "d", type: "dimension", kind: "linear", defPoints: [], scale: 2 } as unknown as Entity, 5);
    expect(d.type === "dimension" && d.scale).toBe(10);
  });
  it("ignores zero, negative and non-finite factors", () => {
    const t = text();
    for (const f of [0, -2, NaN, Infinity, 1]) expect(scaledForAnnotation(t, f)).toBe(t);
  });
  it("viewport scale name comes from its own setting or its ratio", () => {
    expect(viewportAnnotationScale({ scale: 0.02 })).toBe("1:50");
    expect(viewportAnnotationScale({ scale: 2 })).toBe("2:1");
    expect(viewportAnnotationScale({ scale: 0.02, annotationScale: "1:20" })).toBe("1:20");
    expect(viewportAnnotationScale({ scale: 0.02, annotationScale: "bogus" })).toBe("1:50");
    expect(viewportAnnotationScale({ scale: 0 })).toBe("1:1");
  });
});

describe("scale list edits", () => {
  it("add and remove respect the last-scale rule", () => {
    const t = text();
    expect(supportsScale(t, "1:50")).toBe(true);
    expect(withScaleRemoved(t, "1:50")).toBeNull();
    const two = text({ annoScales: ["1:50", "1:100"] });
    expect((withScaleRemoved(two, "1:100") as TextEntity).annoScales).toEqual(["1:50"]);
    expect(withScaleRemoved(two, "1:5")).toBeNull();
  });
  it("commands are one undo step and reversible", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: { ...text(), annotative: undefined, annoScales: undefined } });
    bus.execute({ type: "set-settings", patch: { annotationScale: "1:20" } });
    const before = JSON.stringify(doc.get("t1"));
    const on = setAnnotativeCommands(doc, ["t1", "missing"], true);
    expect(on).toHaveLength(1);
    bus.execute(on[0]);
    expect((doc.get("t1") as TextEntity).annoScales).toEqual(["1:20"]);
    expect(setAnnotativeCommands(doc, ["t1"], true)).toEqual([]);
    bus.execute({ type: "set-settings", patch: { annotationScale: "1:50" } });
    bus.execute(addScaleCommands(doc, ["t1"])[0]);
    expect((doc.get("t1") as TextEntity).annoScales).toEqual(["1:20", "1:50"]);
    expect(addScaleCommands(doc, ["t1"])).toEqual([]);
    bus.execute(removeScaleCommands(doc, ["t1"])[0]);
    expect((doc.get("t1") as TextEntity).annoScales).toEqual(["1:20"]);
    bus.undo();
    bus.undo();
    bus.undo();
    bus.undo();
    expect(JSON.stringify(doc.get("t1"))).toBe(before);
  });
  it("setting the annotation scale adds new names to the list and refuses junk", () => {
    const doc = new SketchDocument();
    expect(setAnnotationScaleCommands(doc, "nope")).toEqual([]);
    const cmd = setAnnotationScaleCommands(doc, "1:7")[0];
    expect((cmd as { patch: { annotationScales: string[] } }).patch.annotationScales).toContain("1:7");
    expect((setAnnotationScaleCommands(doc, "1:50")[0] as { patch: object }).patch).toEqual({ annotationScale: "1:50" });
  });
});

describe("DXF 2018 round trip", () => {
  it("keeps the flag and the scale list (and the unrestricted case)", () => {
    const a = text({ id: "a", annoScales: ["1:50", "1:100"] });
    const b = text({ id: "b", annoScales: undefined });
    const c = text({ id: "c", annotative: false, annoScales: undefined });
    const dxf = entitiesToDxf2018([a, b, c], { annotation: { scale: "1:50" } });
    const back = parseDxf(dxf);
    const get = (id: string) => back.entities.find((e) => e.id === id) as TextEntity;
    expect(get("a").annotative).toBe(true);
    expect(get("a").annoScales).toEqual(["1:50", "1:100"]);
    expect(get("b").annotative).toBe(true);
    expect(get("b").annoScales).toBeUndefined();
    expect(get("c").annotative).toBeUndefined();
    expect(back.annotation).toEqual({ scale: "1:50" });
  });
});

/** Picking, snapping and grips measure the drawn copy; if an edit on it is written back unconverted the note grows 50x on every drag. */
describe("picking and editing at the drawn size", () => {
  it("annotationViewOf follows the canvas: model, entered viewport, paper", () => {
    const settings = { annotationScale: "1:20" };
    expect(annotationViewOf(settings, { layout: null })).toEqual({ scale: "1:20", allVisible: true });
    expect(annotationViewOf({ ...settings, annoAllVisible: false }, { layout: null })?.allVisible).toBe(false);
    expect(annotationViewOf(settings, { layout: "L1", viewport: { scale: 0.01 } })).toEqual({ scale: "1:100", allVisible: false });
    expect(annotationViewOf(settings, { layout: "L1" })).toBeNull();
  });
  it("hit distance and bounds measure the shown text, not the paper size", () => {
    const e = text({ text: "NOTE" });
    const shown = shownIn(e, { scale: "1:50" })!;
    const far = { x: 5 + 100, y: 5 + 60 };
    expect(kindHitDistance(e, far)).toBeGreaterThan(10);
    expect(kindHitDistance(shown, far)).toBe(0);
    expect(shownIn(text({ annoScales: ["1:10"] }), { scale: "1:50" })).toBeNull();
    expect(shownIn(e, null)).toBe(e);
  });
  it("hands back the same copy for the same entity and scale, so per-object caches hold", () => {
    const e = text();
    expect(annotatedFor(e, "1:50")).toBe(annotatedFor(e, "1:50"));
    expect(annotatedFor(e, "1:50", { allVisible: true })).toBe(annotatedFor(e, "1:50"));
  });
  it("a move on the shown copy keeps the stored size bit for bit", () => {
    const e = text({ height: 0.1 + 0.2, annoScales: ["1:3"] });
    const shown = annotatedFor(e, "1:3") as TextEntity;
    const back = fromAnnotated({ ...shown, at: { x: 9, y: 9 } }, e, shown) as TextEntity;
    expect(back.height).toBe(e.height);
    expect(back.at).toEqual({ x: 9, y: 9 });
  });
  it("a wrap-width drag on mtext converts to paper width", () => {
    for (const width of [40, 0]) {
      const e = { id: "m", type: "mtext", at: { x: 0, y: 0 }, width, attachment: 1, text: "hi", height: 2.5, rotation: 0, annotative: true } as Entity;
      const shown = annotatedFor(e, "1:50")!;
      const back = fromAnnotated({ ...shown, width: 3000 } as Entity, e, shown) as Extract<Entity, { type: "mtext" }>;
      expect(back.width).toBeCloseTo(60, 9);
      expect(back.height).toBe(2.5);
    }
  });
  it("restores insert, hatch and dimension sizes, including an absent dimension scale", () => {
    const insert = { id: "i", type: "insert", block: "B", insert: { x: 0, y: 0 }, scale: { x: 1, y: -1 }, rotation: 0, annotative: true } as Entity;
    const shownInsert = annotatedFor(insert, "1:10")!;
    expect(fromAnnotated({ ...shownInsert, scale: { x: 20, y: -10 } } as Entity, insert, shownInsert)).toMatchObject({ scale: { x: 2, y: -1 } });
    const dim = { id: "d", type: "dimension", kind: "linear", defPoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 5 }], annotative: true } as Entity;
    const shownDim = annotatedFor(dim, "1:10")!;
    const back = fromAnnotated({ ...shownDim, textOverride: "x" } as Entity, dim, shownDim);
    expect("scale" in back).toBe(false);
    expect(back).toMatchObject({ textOverride: "x" });
  });
});

describe("per-scale position overrides", () => {
  const two = (o: Partial<TextEntity> = {}) => text({ annoScales: ["1:50", "1:100"], ...o });

  it("an override moves the object at its own scale only, and is matched like the scale list", () => {
    const t = withScaleOffset(two(), "1:100", { x: 30, y: -10 }) as TextEntity;
    expect((annotatedFor(t, "1:100") as TextEntity).at).toEqual({ x: 35, y: -5 });
    expect((annotatedFor(t, "1 : 100") as TextEntity).at).toEqual({ x: 35, y: -5 });
    expect((annotatedFor(t, "1:50") as TextEntity).at).toEqual({ x: 5, y: 5 });
    expect(t.at).toEqual({ x: 5, y: 5 });
    // Same object back on every frame (caches downstream key on identity).
    expect(annotatedFor(t, "1:100")).toBe(annotatedFor(t, "1:100"));
  });

  it("offsets accumulate; moving back to zero drops the entry, and nothing is set where the object does not show", () => {
    let t = withScaleOffset(two(), "1:100", { x: 3, y: 0 })!;
    t = withScaleOffset(t, "1:100", { x: 2, y: 1 })!;
    expect(scaleOffsetOf(t, "1:100")).toEqual({ x: 5, y: 1 });
    t = withScaleOffset(t, "1:100", { x: -5, y: -1 })!;
    expect("annoOffsets" in t).toBe(false);
    expect(withScaleOffset(two(), "1:20", { x: 1, y: 1 })).toBeNull();
    expect(withScaleOffset(two({ annotative: false }), "1:100", { x: 1, y: 1 })).toBeNull();
  });

  it("a dimension's override moves its line location and moved text, not the measured points", () => {
    const d: Entity = { id: "d", type: "dimension", kind: "linear", defPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 8 }], textPos: { x: 20, y: 9 }, angle: 0, driving: false, annotative: true };
    const shown = annotatedFor(withScaleOffset(d, "1:10", { x: 0, y: 5 })!, "1:10")!;
    expect(shown.type === "dimension" && shown.defPoints).toEqual([{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 13 }]);
    expect(shown.type === "dimension" && shown.textPos).toEqual({ x: 20, y: 14 });
  });

  it("a grip edit on the shown copy moves the stored object and keeps the override (no double offset)", () => {
    const t = withScaleOffset(two(), "1:100", { x: 30, y: 0 }) as TextEntity;
    const shown = annotatedFor(t, "1:100") as TextEntity;
    const moved = { ...shown, at: { x: shown.at.x + 1, y: shown.at.y + 2 } };
    const back = fromAnnotated(moved, t, shown) as TextEntity;
    expect(back.at).toEqual({ x: 6, y: 7 });
    expect(back.height).toBe(2.5);
    expect(back.annoOffsets).toEqual(t.annoOffsets);
  });

  it("removing a scale drops its override, turning annotative off drops them all", () => {
    const t = withScaleOffset(withScaleOffset(two(), "1:100", { x: 1, y: 0 })!, "1:50", { x: 2, y: 0 })!;
    const r = withScaleRemoved(t, "1:100") as TextEntity;
    expect(Object.keys(r.annoOffsets!)).toEqual(["1:50"]);
    expect("annoOffsets" in withAnnotative(t, false, "1:50")).toBe(false);
  });

  it("move-at-scale and reset are one undo step each", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: two() });
    for (const c of moveAtScaleCommands(doc, ["t1"], "1:100", { x: 4, y: 4 })) bus.execute(c);
    expect(scaleOffsetOf(doc.get("t1")!, "1:100")).toEqual({ x: 4, y: 4 });
    for (const c of resetScaleOffsetsCommands(doc, ["t1"])) bus.execute(c);
    expect(scaleOffsetOf(doc.get("t1")!, "1:100")).toBeUndefined();
    bus.undo();
    expect(scaleOffsetOf(doc.get("t1")!, "1:100")).toEqual({ x: 4, y: 4 });
    bus.undo();
    expect(scaleOffsetOf(doc.get("t1")!, "1:100")).toBeUndefined();
  });

  it("overrides survive an AC1032 round trip (SKETCHOR record)", () => {
    const t = withScaleOffset(two(), "1:100", { x: 12.5, y: -3 }) as TextEntity;
    const back = parseDxf(entitiesToDxf2018([t])).entities.find((e) => e.id === "t1") as TextEntity;
    expect(back.annoOffsets).toEqual({ "1:100": { x: 12.5, y: -3 } });
  });
});

describe("per-scale overrides and sketch code", () => {
  it("a code edit of the text keeps its overrides (code has no word for them)", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: withScaleOffset(text({ name: "T1", text: "Note", annoScales: ["1:50", "1:100"] }), "1:100", { x: 7, y: 0 })! });
    const code = toCode(doc).replace("Note", "Changed");
    for (const c of diffToCommands(doc, parseCode(code).entities)) bus.execute(c);
    const t = doc.get("t1") as TextEntity;
    expect(t.text).toBe("Changed");
    expect(t.annotative).toBe(true);
    expect(t.annoScales).toEqual(["1:50", "1:100"]);
    expect(t.annoOffsets).toEqual({ "1:100": { x: 7, y: 0 } });
  });
});

// D-08: a detail marker or label block whose text is annotative printed 2.5 mm tall in a
// 1:50 window only if the text was loose; inside a block it came out 0.05 mm tall.
describe("annotative objects inside a block", () => {
  const def = (name: string, entities: Entity[]) => ({ name, basePoint: { x: 0, y: 0 }, entities, attributeDefs: [], explodable: true, scaleUniformly: false });
  const ins = (id: string, block: string, o: Partial<InsertEntity> = {}): InsertEntity => ({ id, type: "insert", block, insert: { x: 100, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: {}, ...o });
  const frame: Entity = { id: "f", type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
  const label = text({ annoScales: undefined });
  const only50 = text({ id: "t2", text: "B" });
  function setup() {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const put = (record: ReturnType<typeof def>) => bus.execute({ type: "put-table-record", table: "blocks", record });
    put(def("TAG", [frame, label, only50]));
    put(def("OUTER", [ins("n", "TAG")]));
    put(def("PLAIN", [frame]));
    return { doc, bus, put };
  }
  const heights = (e: Entity | null) => insertContents(e as InsertEntity).flatMap((c) => (c.type === "text" ? [c.height] : []));

  it("grows them to the view's scale, leaves the rest of the block alone, and hides unsupported ones", () => {
    setup();
    const shown = annotatedFor(ins("i", "TAG"), "1:50");
    expect(heights(shown)).toEqual([125, 125]);
    expect(insertContents(shown as InsertEntity).find((c) => c.type === "line")).toMatchObject({ a: { x: 100, y: 0 }, b: { x: 110, y: 0 } });
    expect(heights(annotatedFor(ins("i", "TAG"), "1:10"))).toEqual([25]);
    expect(heights(annotatedFor(ins("i", "TAG"), "1:10", { allVisible: true }))).toEqual([25, 125]);
    expect(heights(ins("i", "TAG"))).toEqual([2.5, 2.5]);
  });

  it("reaches through nested blocks and follows the insert's own scale; an annotative block scales once, as a whole", () => {
    setup();
    expect(heights(annotatedFor(ins("i", "OUTER"), "1:50"))).toEqual([125, 125]);
    expect(heights(annotatedFor(ins("i", "TAG", { scale: { x: 2, y: 2 } }), "1:50"))).toEqual([250, 250]);
    expect(heights(annotatedFor(ins("i", "TAG", { annotative: true }), "1:50"))).toEqual([125, 125]);
  });

  it("gives the same object back per view, a plain block unchanged, and notices an edited definition", () => {
    const { put } = setup();
    const e = ins("i", "TAG");
    const plain = ins("p", "PLAIN");
    expect(annotatedFor(e, "1:50")).toBe(annotatedFor(e, "1:50"));
    expect(annotatedFor(plain, "1:50")).toBe(plain);
    put(def("PLAIN", [label]));
    expect(heights(annotatedFor(plain, "1:50"))).toEqual([125]);
  });

  it("picking measures the drawn size, and a grip edit does not store the view", () => {
    setup();
    const e = ins("i", "TAG");
    const shown = shownIn(e, { scale: "1:50" })!;
    expect(kindHitDistance(shown, { x: 130, y: 60 })).toBe(0);
    expect(kindHitDistance(e, { x: 130, y: 60 })).toBeGreaterThan(10);
    const back = fromAnnotated({ ...(shown as InsertEntity), insert: { x: 7, y: 7 } }, e, shown);
    expect(back).toEqual({ ...e, insert: { x: 7, y: 7 } });
    expect("annoView" in back).toBe(false);
  });

  it("SVG draws the shown size with and without shared symbols, and frames it", () => {
    const { doc } = setup();
    const shown = annotatedFor(ins("i", "TAG"), "1:50")!;
    for (const svg of [entitiesToSvgDocument([shown], { blocks: doc.records("blocks") as never }), entitiesToSvgDocument(flattenInserts(doc, [shown]))]) {
      expect(svg).toContain('font-size="125"');
      expect(svg).not.toContain('font-size="2.5"');
      expect(Number(/viewBox="\S+ \S+ \S+ (\S+)"/.exec(svg)![1])).toBeGreaterThan(125);
    }
  });

  it("DXF keeps the flags, scales and offsets of a definition's objects", () => {
    const { doc, put } = setup();
    put(def("TAG", [frame, { ...label, annoOffsets: { "1:50": { x: 3, y: 4 } } }, only50]));
    const back = parseDxf(entitiesToDxf2018([ins("i", "TAG")], { blocks: doc.records("blocks") as never })).blocks!.find((b) => b.name === "TAG")!;
    const texts = back.entities.filter((e): e is TextEntity => e.type === "text");
    expect(texts.map((t) => [t.annotative, t.annoScales, t.annoOffsets])).toEqual([[true, undefined, { "1:50": { x: 3, y: 4 } }], [true, ["1:50"], undefined]]);
  });
});
