/**
 * D-03: the parts of a dimension style that come from elsewhere in the drawing - its text style, its arrow block -
 * and the alternate value on a line of its own. They have to come out the same in every export as on the canvas; a
 * style that prints in another font or with another arrow than the one on screen is a drawing nobody checked.
 */
import { describe, expect, it } from "vitest";
import { planPurge, purgeCandidates } from "../blocks/manage";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { DimensionEntity, Entity, TextEntity } from "../entities";
import { drawEntity } from "../render2d/entity";
import { entitiesToSvgDocument } from "../svg";
import { explodeDimension } from "./explode";
import { dimTextAt } from "./layout";
import { layoutOf } from "./resolve";
import type { TextStyle } from "../textStyle";
import type { DimStyle } from "./style";

const P = (x: number, y: number) => ({ x, y });
const dim = (extra: Partial<DimensionEntity> = {}): DimensionEntity => ({ id: "d", type: "dimension", kind: "linear", angle: 0, defPoints: [P(0, 0), P(40, 0), P(20, 10)], driving: false, style: "S", ...extra });

function setup(style: Partial<DimStyle>, entity: DimensionEntity = dim()) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const put = (table: string, record: { name: string }) => bus.execute({ type: "put-table-record", table, record });
  put("dimStyles", { name: "S", ...style } as { name: string });
  bus.execute({ type: "add-entity", entity });
  const layout = () => layoutOf(doc.get(entity.id) as DimensionEntity, doc);
  const parts = () => explodeDimension(doc.get(entity.id) as DimensionEntity, doc);
  return { doc, bus, put, layout, parts };
}

/** A canvas that records the fonts, texts and transforms asked of it. */
function fakeCanvas() {
  const fonts: string[] = [];
  const texts: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : k === "measureText" ? () => ({ width: 10 }) : k === "fillText" ? (s: string) => texts.push(s) : () => undefined),
    set: (t, k: string, v) => {
      t[k] = v;
      if (k === "font") fonts.push(String(v));
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fonts, texts };
}

describe("text style of a dimension style", () => {
  const styled = () => {
    const s = setup({ textStyle: "Wide" });
    s.put("textStyles", { name: "Wide", font: "ttf:Georgia", widthFactor: 2, height: 0 } as { name: string });
    return s;
  };

  it("letters the exploded text, the SVG and the canvas alike", () => {
    const { doc, parts } = styled();
    expect(parts().find((e): e is TextEntity => e.type === "text")).toMatchObject({ style: "Wide", text: "40" });
    expect(entitiesToSvgDocument(doc.all(), { textStyles: doc.records("textStyles") as TextStyle[] })).toContain("Georgia");
    const { ctx, fonts, texts } = fakeCanvas();
    drawEntity(ctx, { scale: 10, offsetX: 0, offsetY: 0 } as never, doc.get("d")!, "#fff", 1, { ink: "#fff", bg: "#000", textStyle: (n) => doc.getRecord("textStyles", n) });
    expect(texts).toEqual(["40"]);
    expect(fonts.some((f) => f.includes("Georgia"))).toBe(true);
  });

  it("makes room for wider letters, and a fixed height wins over the style's own", () => {
    const plain = setup({}).layout();
    const { layout, put } = styled();
    expect(layout().text!.width).toBeCloseTo(plain.text!.width * 2, 9);
    put("textStyles", { name: "Wide", font: "ttf:Georgia", widthFactor: 1, height: 5 } as { name: string });
    expect(layout().text!.height).toBe(5);
  });

  it("changes nothing when the drawing has no such text style", () => {
    const { layout, parts } = setup({ textStyle: "Missing" });
    expect(layout()).toEqual(setup({}).layout());
    expect(parts().find((e) => e.type === "text")).not.toHaveProperty("style");
  });
});

describe("a block as the arrow head", () => {
  // Tip at (5, 5), body one unit towards -X, a barb on the +Y side only: turned is right, mirrored is not.
  const HEAD = {
    name: "BARB", basePoint: P(5, 5), attributeDefs: [], explodable: true, scaleUniformly: false,
    entities: [{ id: "a", type: "line", a: P(5, 5), b: P(4, 5.5) }, { id: "h", type: "hatch", style: "normal", paint: { kind: "solid", color: "#000000" }, loops: [{ edges: [P(5, 5), P(4, 5), P(4, 5.2)].map((a, i, all) => ({ type: "line", a, b: all[(i + 1) % 3] })) }] }] as Entity[],
  };
  const near = (run: { x: number; y: number }[], pts: [number, number][]) => run.length === pts.length && run.every((p, i) => Math.hypot(p.x - pts[i][0], p.y - pts[i][1]) < 1e-9);

  it("stands at both ends, turned and sized by the style", () => {
    const { put, layout } = setup({ arrowBlock: "BARB", arrowSize: 2 });
    expect(layout().fills).toHaveLength(2); // the style's own kind until the block exists
    put("blocks", HEAD);
    const l = layout();
    expect(l.lines.some((r) => near(r, [[40, 10], [38, 11]]))).toBe(true); // pointing right: as drawn, twice as large
    expect(l.lines.some((r) => near(r, [[0, 10], [2, 9]]))).toBe(true); // pointing left: half a turn
    expect(l.fills).toHaveLength(2);
  });

  it("gives way to a kind chosen for one end, and serves leaders", () => {
    const { put, layout } = setup({ arrowBlock: "BARB", arrow2: "none" });
    put("blocks", HEAD);
    expect(layout().fills).toHaveLength(1);
    const leader = setup({ arrowBlock: "BARB", arrowSize: 1 }, dim({ kind: "leader", defPoints: [P(0, 0), P(-9, 0)] }));
    leader.put("blocks", HEAD);
    expect(leader.layout().lines.some((r) => near(r, [[0, 0], [-1, 0.5]]))).toBe(true);
  });

  it("cuts holes out of a solid head", () => {
    const { put, layout } = setup({ arrowBlock: "RING", arrowSize: 1, arrow2: "none" });
    const square = (r: number) => ({ edges: [P(-r, -r), P(r, -r), P(r, r), P(-r, r)].map((a, i, all) => ({ type: "line" as const, a, b: all[(i + 1) % 4] })) });
    put("blocks", { ...HEAD, name: "RING", basePoint: P(0, 0), entities: [{ id: "h", type: "hatch", style: "normal", paint: { kind: "solid", color: "#000" }, loops: [square(1), square(0.5)] }] as Entity[] } as { name: string });
    const [ring, ...more] = layout().fills;
    expect(more).toEqual([]);
    let area = 0;
    ring.forEach((p, i) => (area += p.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * p.y));
    expect(Math.abs(area / 2)).toBeCloseTo(4 - 1, 9);
  });

  it("does not run away on a block that shows a dimension using it", () => {
    const { put, layout } = setup({ arrowBlock: "SELF" });
    put("blocks", { ...HEAD, name: "SELF", entities: [dim({ id: "in" })] } as { name: string });
    expect(layout().fills).toEqual([]);
  });

  it("follows a rename, is not purged, and is not deleted from under the style", () => {
    const { doc, bus, put } = setup({ arrowBlock: "BARB" });
    put("blocks", HEAD);
    bus.execute({ type: "add-entity", entity: dim({ id: "o", overrides: { arrowBlock: "BARB" } }) });
    const before = JSON.stringify(doc.toJSON());
    bus.execute({ type: "rename-block", from: "BARB", to: "TIP" });
    expect(doc.getRecord("dimStyles", "S")!.arrowBlock).toBe("TIP");
    expect((doc.get("o") as DimensionEntity).overrides).toEqual({ arrowBlock: "TIP" });
    bus.undo();
    expect(JSON.stringify(doc.toJSON())).toBe(before);
    expect(purgeCandidates(doc).blocks).toEqual([]);
    bus.execute({ type: "delete-block", name: "BARB" });
    expect(doc.hasRecord("blocks", "BARB")).toBe(true);
  });
});

describe("purge", () => {
  it("keeps the dimension styles, text styles and hatch patterns that are in use", () => {
    const { doc, bus, put } = setup({ children: { radial: { textStyle: "Kid" } } });
    for (const name of ["Kid", "Own", "Spare"]) put("textStyles", { name });
    put("dimStyles", { name: "Spare" });
    for (const name of ["WAVE", "SPARE"]) put("hatchPatterns", { name });
    bus.execute({ type: "add-entity", entity: dim({ id: "o", overrides: { textStyle: "Own" } }) });
    bus.execute({ type: "add-entity", entity: { id: "h", type: "hatch", style: "normal", loops: [], paint: { kind: "pattern", name: "WAVE", scale: 1, angle: 0 } } as unknown as Entity });
    expect(planPurge(doc, ["dimStyles", "textStyles", "hatchPatterns"])!.map((c) => (c as { name: string }).name)).toEqual(["Spare", "Spare", "SPARE"]);
  });
});

describe("alternate value below", () => {
  const alt = { alt: true, altPlacement: "below" as const, altFactor: 1 / 25.4, altDecimals: 2 };
  it("puts the two values on either side of an unbroken dimension line", () => {
    const l = setup(alt).layout();
    expect([l.text!.text, l.more!.map((t) => t.text)]).toEqual(["40", ["[1.57]"]]);
    expect(l.text!.at.y).toBeGreaterThan(10);
    expect(l.more![0].at.y).toBeCloseTo(20 - l.text!.at.y, 9);
    expect(l.lines.some((r) => r[0].x === 0 && r[1].x === 40 && r[0].y === 10)).toBe(true);
    expect(dimTextAt(l)).toEqual(P(20, 10));
  });

  it("keeps clear of a horizontal text's vertical line, and frames both values", () => {
    const up = dim({ angle: Math.PI / 2, defPoints: [P(0, 0), P(0, 40), P(10, 20)] });
    const l = setup({ ...alt, textHorizontal: true, textFrame: true }, up).layout();
    const texts = [l.text!, ...l.more!];
    const upright = l.lines.filter((r) => r.length === 2 && r[0].x === 10 && r[1].x === 10);
    for (const t of texts) expect(upright.some((r) => Math.min(r[0].y, r[1].y) < t.at.y && Math.max(r[0].y, r[1].y) > t.at.y)).toBe(false);
    const frame = l.lines.at(-1)!.map((p) => p.y);
    for (const t of texts) {
      expect(Math.max(...frame)).toBeGreaterThan(t.at.y + t.height / 2);
      expect(Math.min(...frame)).toBeLessThan(t.at.y - t.height / 2);
    }
  });

  it("moves as one, brackets only the value of a reference, and explodes to two texts", () => {
    const { layout, parts } = setup({ ...alt, referenceParens: true }, dim({ textPos: P(60, 30) }));
    const l = layout();
    expect(dimTextAt(l)).toEqual(P(60, 30));
    expect((l.text!.at.y + l.more![0].at.y) / 2).toBeCloseTo(30, 9);
    expect(parts().flatMap((e) => (e.type === "text" ? [e.text] : []))).toEqual(["(40)", "[1.57]"]);
  });

  it.each([
    ["radial", { target: undefined, defPoints: [P(0, 0), P(30, 0)] }],
    ["radial", { defPoints: [P(0, 0), P(3, 1)] }],
    ["diametric", { defPoints: [P(0, 0), P(30, 0)] }],
    ["jogged", { defPoints: [P(0, 0), P(30, 0), P(5, 5)] }],
    ["arclength", { defPoints: [P(0, 0), P(30, 0), P(0, 30), P(25, 25)] }],
    ["ordinate", { defPoints: [P(0, 0), P(30, 0), P(30, 20)], axis: "x" }],
    ["aligned", { defPoints: [P(0, 0), P(3, 4), P(0, 9)] }],
  ] as [DimensionEntity["kind"], Partial<DimensionEntity>][])("is there for %s", (kind, extra) => {
    const l = setup(alt, dim({ kind, angle: undefined, ...extra })).layout();
    expect(l.more).toHaveLength(1);
    expect(l.text!.text).not.toContain("\\X");
    const { text, more } = { text: l.text!, more: l.more![0] };
    expect(Math.hypot(text.at.x - more.at.x, text.at.y - more.at.y)).toBeCloseTo(text.height + 2 * 0.625, 9);
  });
});
