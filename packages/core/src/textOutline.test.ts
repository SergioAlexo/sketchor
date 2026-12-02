import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import type { BlockDefinition } from "./blocks/types";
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

  // A laser file with dimension lines but no numbers, or a block label missing,
  // is a part engraved wrong: every kind of lettering must arrive as strokes.
  it("laser SVG strokes dimension values, MTEXT paragraphs, block body text and attributes", () => {
    const dim: Entity = { id: "d", type: "dimension", kind: "aligned", defPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 10 }], driving: false };
    const mtext: Entity = { id: "m", type: "mtext", at: { x: 0, y: 40 }, height: 3, width: 50, attachment: 1, text: "Engrave this paragraph", rotation: 0 };
    const block: BlockDefinition = { name: "TAG", basePoint: { x: 0, y: 0 }, entities: [{ id: "bt", type: "text", at: { x: 0, y: 0 }, text: "AB", height: 2, rotation: 0 }], attributeDefs: [{ tag: "NO", prompt: "No", default: "7", at: { x: 0, y: -4 }, height: 2, rotation: 0 }] } as unknown as BlockDefinition;
    const ins: Entity = { id: "i", type: "insert", block: "TAG", insert: { x: 60, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: { NO: "42" } } as Entity;
    for (const [name, es, blocks] of [["dimension", [dim], undefined], ["mtext", [mtext], undefined], ["block", [ins], [block]]] as const) {
      const laser = entitiesToSvgDocument([...es], { mode: "laser", ...(blocks ? { blocks: [...blocks] } : {}) });
      const doc = entitiesToSvgDocument([...es], blocks ? { blocks: [...blocks] } : {});
      expect(laser, name).not.toContain("<text");
      expect(doc, name).toContain("<text");
      // More paths than the document version: the lettering became strokes.
      expect((laser.match(/<path /g) ?? []).length, name).toBeGreaterThan((doc.match(/<path /g) ?? []).length);
    }
  });
});
