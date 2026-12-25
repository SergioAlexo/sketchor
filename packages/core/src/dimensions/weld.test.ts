/**
 * DR-03: a weld drawn on the wrong side of the reference line is welded on the
 * wrong side of the part.
 */
import { describe, expect, it } from "vitest";
import { SketchDocument } from "../document";
import { entitiesToDxf2018 } from "../dxfw";
import { explodeDimensions } from "./explode";
import { layoutOf } from "./resolve";
import { buildWeld, layoutWeld, parseWeld } from "./weld";

const tip = { x: 0, y: 0 };
const start = { x: 20, y: 20 };
const ys = (content: string) => layoutWeld(content, tip, start, 2.5).lines.slice(2).flat().map((p) => p.y - start.y);

describe("parseWeld", () => {
  it("reads both sides, marks and tail, and ignores what it cannot", () => {
    expect(parseWeld("fillet 5 50-100 | v 3 | around field | MAG 135")).toEqual({
      arrow: { shape: "fillet", size: "5", length: "50-100" },
      other: { shape: "v", size: "3", length: "" },
      around: true,
      field: true,
      tail: "MAG 135",
    });
    expect(parseWeld("nonsense")).toMatchObject({ arrow: null, other: null, around: false, tail: "" });
    expect(parseWeld(undefined).arrow).toBeNull();
  });
});

describe("layoutWeld", () => {
  it("draws the arrow side below the reference line and the other side above", () => {
    expect(Math.max(...ys("fillet 5"))).toBeLessThanOrEqual(1e-9);
    expect(Math.min(...ys("|fillet 5"))).toBeGreaterThanOrEqual(-1e-9);
  });

  it("runs the reference line away from the tip", () => {
    expect(layoutWeld("v", tip, start, 2.5).lines[1][1].x).toBeGreaterThan(start.x);
    expect(layoutWeld("v", tip, { x: -20, y: 20 }, 2.5).lines[1][1].x).toBeLessThan(-20);
  });
});

describe("weld dimensions", () => {
  it("lay out with an arrow head, explode to plain geometry and survive the native format", () => {
    const weld = { ...buildWeld("fillet 5|square||note", tip, start), id: "w" };
    const layout = layoutOf(weld);
    expect(layout.fills.length).toBe(1);
    const parts = explodeDimensions([weld]);
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.every((e) => e.type !== "dimension")).toBe(true);
    expect(entitiesToDxf2018([weld])).toContain("LINE");
    const doc = new SketchDocument();
    doc._put(weld);
    expect(SketchDocument.fromJSON(doc.toJSON()).get("w")).toEqual(weld);
  });
});
