/**
 * SK-02: "validate sketch" edits an imported drawing wholesale, so it must not
 * invent relationships, repeat itself, or find more work after doing its own.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import type { Entity, LineEntity } from "./entities";
import { analyseSketch, AUTO_KINDS, fixFindings, type Finding } from "./sketchAnalysis";

const line = (id: string, ax: number, ay: number, bx: number, by: number): LineEntity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

/** A 100 x 50 rectangle as a DXF might deliver it: slightly off, one corner gapped, one stray dot-sized line. */
const rough = (): Entity[] => [
  line("s", 0, 0, 100, 0.2),
  line("e", 100.004, 0.2, 100, 50),
  line("n", 100, 50, 0, 50),
  line("w", 0, 50, 0, 0),
  line("dot", 7, 7, 7.001, 7),
];

const load = () => {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "batch", commands: rough().map((entity) => ({ type: "add-entity", entity })) });
  return { doc, bus };
};

const count = (findings: Finding[]) => findings.reduce<Record<string, number>>((n, f) => ({ ...n, [f.kind]: (n[f.kind] ?? 0) + 1 }), {});

describe("analyseSketch", () => {
  it("reports the gapped corners, the near-axis lines, the equal pairs and the leftover", () => {
    expect(count(analyseSketch(rough()))).toEqual({ degenerate: 1, coincident: 4, horizontal: 2, vertical: 2, equal: 1 });
  });

  it("finds nothing left after fixing, and undo restores the drawing", () => {
    const { doc, bus } = load();
    const fix = analyseSketch(doc.all(), doc.constraints()).filter((f) => AUTO_KINDS.includes(f.kind));
    bus.execute({ type: "batch", commands: fixFindings(fix) });
    expect(analyseSketch(doc.all(), doc.constraints()).filter((f) => AUTO_KINDS.includes(f.kind))).toEqual([]);
    const s = doc.get("s") as LineEntity;
    const e = doc.get("e") as LineEntity;
    expect(s.a.y).toBeCloseTo(s.b.y, 6);
    expect(e.a.x).toBeCloseTo(s.b.x, 6);
    expect(doc.get("dot")).toBeUndefined();

    bus.undo();
    expect(doc.constraints()).toEqual([]);
    expect(doc.all().sort((a, b) => a.id.localeCompare(b.id))).toEqual(rough().sort((a, b) => a.id.localeCompare(b.id)));
  });

  it("leaves a line outside the angle tolerance alone", () => {
    const kinds = analyseSketch([line("l", 0, 0, 100, 3)]).map((f) => f.kind);
    expect(kinds).toEqual([]);
    expect(analyseSketch([line("l", 0, 0, 100, 3)], [], { angleTolerance: 0.1 }).map((f) => f.kind)).toEqual(["horizontal"]);
  });
});
