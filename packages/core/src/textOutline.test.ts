import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import type { Entity, TextEntity } from "./entities";
import { entitiesToSvgDocument } from "./svg";
import { textAsStrokes } from "./textOutline";

/** A part number that engraves in the wrong place, or with a letter missing, ruins the cut part. */
const text = (o: Partial<TextEntity> = {}): TextEntity => ({ id: "t", type: "text", at: { x: 10, y: 20 }, text: "A1", height: 5, rotation: 0, layer: "Mark", ...o });
const box = (es: Entity[]) => {
  const pts = es.flatMap((e) => (e.type === "polyline" ? e.points : []));
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
};

describe("text as strokes", () => {
  it("sits on the baseline at the insertion point, at the text height, on its layer", () => {
    const strokes = textAsStrokes(text())!;
    const b = box(strokes);
    expect(b.minX).toBeCloseTo(10, 6);
    expect(b.minY).toBeCloseTo(20, 6);
    expect(b.maxY).toBeCloseTo(25, 6);
    expect(strokes.every((e) => e.layer === "Mark")).toBe(true);
  });

  it("follows alignment and rotation", () => {
    const right = box(textAsStrokes(text({ halign: "right" }))!);
    expect(right.maxX).toBeCloseTo(10, 6);
    const turned = box(textAsStrokes(text({ rotation: Math.PI / 2 }))!);
    expect(turned.maxX).toBeCloseTo(10, 6);
    expect(turned.minY).toBeCloseTo(20, 6);
  });

  it("gives nothing rather than part of a text it cannot draw", () => {
    expect(textAsStrokes(text({ text: "A \u0416" }))).toBeNull();
    expect(textAsStrokes(text({ text: "  " }))).toBeNull();
  });

  it("laser SVG carries the strokes; document SVG keeps real text", () => {
    const laser = entitiesToSvgDocument([text()], { mode: "laser" });
    expect(laser).not.toContain("<text");
    expect((laser.match(/<path /g) ?? []).length).toBeGreaterThan(2);
    expect(entitiesToSvgDocument([text()])).toContain("<text");
  });
});
