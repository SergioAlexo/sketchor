/**
 * IO-02: a panel cut from a mirrored or gapped outline does not fit the board,
 * so the Y flip, footprint rotation and arc direction are pinned here.
 */
import { describe, expect, it } from "vitest";
import type { CircleEntity, PolylineEntity } from "../entities";
import { kindBounds } from "../kinds/registry";
import "../kinds/builtin";
import { DRILL_LAYER, importKicad, OUTLINE_LAYER } from ".";

const read = (body: string) => importKicad(new TextEncoder().encode(`(kicad_pcb (version 20240108) ${body})`));
const L = `(layer "Edge.Cuts")`;

describe("importKicad", () => {
  it("joins a rounded board into one closed outline, Y up", () => {
    const r = read(`
      (gr_line (start 10 0) (end 40 0) ${L}) (gr_line (start 40 0) (end 40 20) ${L})
      (gr_line (start 40 20) (end 10 20) ${L}) (gr_line (start 10 20) (end 0 10) ${L})
      (gr_arc (start 0 10) (mid 2.928932188 2.928932188) (end 10 0) ${L})
      (gr_line (start 0 0) (end 99 99) (layer "F.SilkS"))`);
    expect(r.warnings).toEqual([]);
    expect(r.entities).toHaveLength(1);
    const p = r.entities[0] as PolylineEntity;
    expect(p).toMatchObject({ type: "polyline", closed: true, layer: OUTLINE_LAYER });
    const b = kindBounds(p)!;
    expect([b.minX, b.maxX, b.minY, b.maxY].map((v) => Math.round(v * 1000) / 1000)).toEqual([0, 40, -20, 0]);
  });

  it("places footprint outlines and drills with the footprint's rotation", () => {
    const r = read(`(footprint "X" (at 100 50 90) (fp_circle (center 5 0) (end 7 0) ${L}) (pad "1" thru_hole circle (at 10 0) (size 2 2) (drill 1.2)))
      (via (at 3 4) (size 0.8) (drill 0.4))`);
    const circles = r.entities as CircleEntity[];
    // 90 degrees counterclockwise on screen sends +x to up: KiCad (100, 45), drawing (100, -45).
    expect(circles[0]).toMatchObject({ layer: OUTLINE_LAYER, radius: 2 });
    expect(circles[0].center.x).toBeCloseTo(100);
    expect(circles[0].center.y).toBeCloseTo(-45);
    const [pad, via] = circles.filter((c) => c.layer === DRILL_LAYER);
    expect(pad.center.y).toBeCloseTo(-40);
    expect(pad.radius).toBeCloseTo(0.6);
    expect(via.center).toEqual({ x: 3, y: -4 });
  });

  it("draws a slotted hole as a closed slot along the pad's own angle", () => {
    const r = read(`(footprint "X" (at 100 50 90)
      (pad "1" thru_hole oval (at 10 0 90) (size 3 5) (drill oval 1 3))
      (pad "2" thru_hole circle (at 0 0) (size 3 3) (drill oval 2 2)))`);
    expect(r.warnings).toEqual(["The board has no outline on Edge.Cuts"]);
    const [slot, round] = r.entities;
    expect(slot).toMatchObject({ type: "polyline", closed: true, layer: DRILL_LAYER });
    // Long side along the pad's Y, turned 90 degrees: it lies along X, centred on KiCad (100, 40).
    const b = kindBounds(slot)!;
    expect([b.minX, b.maxX, b.minY, b.maxY].map((v) => Math.round(v * 1000) / 1000)).toEqual([98.5, 101.5, -40.5, -39.5]);
    expect(round).toMatchObject({ type: "circle", radius: 1 });
  });

  it("reads the KiCad 5 arc form (centre, first point, sweep)", () => {
    const r = read(`(gr_arc (start 0 0) (end 10 0) (angle 90) ${L})`);
    const b = kindBounds(r.entities[0])!;
    // Clockwise on screen from +x is downwards there, so the lower-right quadrant once flipped.
    expect(b.minX).toBeCloseTo(0);
    expect(b.maxX).toBeCloseTo(10);
    expect(b.minY).toBeCloseTo(-10);
    expect(b.maxY).toBeCloseTo(0);
  });

  it("returns an error, never throws, on truncated or unrelated input", () => {
    for (const text of ["", "hello", "(kicad_pcb (gr_line (start 0 0", `(kicad_pcb (gr_text "open`, "(".repeat(100_000), ")))"]) {
      expect(importKicad(new TextEncoder().encode(text)).error).toBeTruthy();
    }
  });
});
