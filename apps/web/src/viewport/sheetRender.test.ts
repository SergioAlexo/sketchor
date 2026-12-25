import { describe, expect, it } from "vitest";
import { newLayout, paperSpec } from "@sketchor/core";
import { printableRect, sheetRect } from "./sheetRender";

/** The dashed printable area is what the user lays the drawing out inside: margins in inches must not be read as mm. */
describe("sheet geometry", () => {
  it("the sheet starts at the origin and has the paper's size in mm", () => {
    expect(sheetRect(newLayout("L", paperSpec("A4", "landscape")))).toEqual({ x: 0, y: 0, w: 297, h: 210 });
  });
  it("the printable area is the sheet minus the margins", () => {
    const l = { ...newLayout("L", paperSpec("A4", "landscape")), margins: { left: 10, right: 5, top: 7, bottom: 3 } };
    expect(printableRect(l)).toEqual({ x: 10, y: 3, w: 282, h: 200 });
  });
  it("inch sheets convert paper and margins to mm together", () => {
    const l = newLayout("L", paperSpec("Custom", "landscape", { w: 10, h: 8, units: "in" }));
    l.margins = { left: 1, right: 1, top: 1, bottom: 1 };
    expect(sheetRect(l)).toMatchObject({ w: 254, h: 203.2 });
    expect(printableRect(l)).toMatchObject({ x: 25.4, w: 203.2 });
  });
});

import { viewportScreenView, paperViewFromModelView, viewportFromModelView } from "./sheetRender";
import { modelToPaper, newViewport } from "@sketchor/core";
import { screenToWorld, turnCanvas, viewTurnedTo, worldToScreen, zoomAt } from "./view";

describe("model through a viewport", () => {
  const vp = newViewport({ x: 20, y: 30, w: 100, h: 80 }, { center: { x: 500, y: -200 }, scale: 0.02 });
  const paper = { scale: 3.5, ox: 40, oy: 700 };
  it("draws a model point where the paper view draws its paper image", () => {
    const mv = viewportScreenView(paper, vp);
    for (const m of [{ x: 0, y: 0 }, { x: 500, y: -200 }, { x: 1234, y: 77 }]) {
      const a = worldToScreen(mv, m);
      const b = worldToScreen(paper, modelToPaper(vp, m));
      expect(a.x).toBeCloseTo(b.x, 9);
      expect(a.y).toBeCloseTo(b.y, 9);
    }
  });
  it("a model view change becomes viewport scale/centre with the sheet fixed", () => {
    const model = viewportScreenView(paper, vp);
    const zoomed = { scale: model.scale * 2, ox: model.ox - 50, oy: model.oy + 30 };
    const vp2 = viewportFromModelView(paper, zoomed, vp);
    expect(vp2.scale).toBeCloseTo(vp.scale * 2, 12);
    const back = viewportScreenView(paper, vp2);
    expect(back.scale).toBeCloseTo(zoomed.scale, 9);
    expect(back.ox).toBeCloseTo(zoomed.ox, 9);
    expect(back.oy).toBeCloseTo(zoomed.oy, 9);
  });
  it("inverts: model view -> paper view", () => {
    const back = paperViewFromModelView(viewportScreenView(paper, vp), vp);
    expect(back.scale).toBeCloseTo(paper.scale, 9);
    expect(back.ox).toBeCloseTo(paper.ox, 9);
    expect(back.oy).toBeCloseTo(paper.oy, 9);
  });

  it("a twisted window: drawing, pointer and MSPACE pan/zoom agree", () => {
    const turned = { ...vp, twist: 0.7 };
    const mv = viewportScreenView(paper, turned);
    const m = { x: 1234, y: 77 };
    const on = worldToScreen(paper, modelToPaper(turned, m));
    expect(worldToScreen(mv, m).x).toBeCloseTo(on.x, 8);
    expect(worldToScreen(mv, m).y).toBeCloseTo(on.y, 8);
    expect(screenToWorld(mv, on).x).toBeCloseTo(m.x, 8);
    expect(screenToWorld(mv, on).y).toBeCloseTo(m.y, 8);
    // A wheel zoom about a point and a drag, handed to the window and back.
    const zoomed = zoomAt(mv, on, 1.3);
    expect(worldToScreen(zoomed, m).x).toBeCloseTo(on.x, 8);
    const moved = { ...zoomed, ox: zoomed.ox + 25, oy: zoomed.oy - 10 };
    const next = viewportFromModelView(paper, moved, turned);
    const back = viewportScreenView(paper, next);
    expect([back.scale, back.ox, back.oy, back.rot].map((v) => v!.toFixed(6))).toEqual([moved.scale, moved.ox, moved.oy, 0.7].map((v) => v.toFixed(6)));
    expect(paperViewFromModelView(mv, turned).ox).toBeCloseTo(paper.ox, 8);
  });
  it("a straight view gets the window's turn back about the point asked for", () => {
    const at = { x: 300, y: 200 };
    const v = viewTurnedTo(paper, 0.7, at);
    expect(v.rot).toBe(0.7);
    expect(screenToWorld(v, at).x).toBeCloseTo(screenToWorld(paper, at).x, 9);
    expect(viewTurnedTo(v, 0, at)).not.toHaveProperty("rot");
  });
  it("turning the canvas puts a plain view's points where the turned view has them, inside its size", () => {
    const mv = viewportScreenView(paper, { ...vp, twist: 2.4 });
    const ops: ((p: { x: number; y: number }) => { x: number; y: number })[] = [];
    const ctx = {
      rotate: (a: number) => ops.push((p) => ({ x: p.x * Math.cos(a) - p.y * Math.sin(a), y: p.x * Math.sin(a) + p.y * Math.cos(a) })),
      translate: (x: number, y: number) => ops.push((p) => ({ x: p.x + x, y: p.y + y })),
    } as unknown as CanvasRenderingContext2D;
    const t = turnCanvas(ctx, mv, 800, 600);
    for (const s of [{ x: 0, y: 0 }, { x: 800, y: 600 }, { x: 800, y: 0 }, { x: 123, y: 456 }]) {
      const flat = worldToScreen(t.view, screenToWorld(mv, s));
      expect(flat.x).toBeGreaterThan(-1e-6);
      expect(flat.x).toBeLessThan(t.width + 1e-6);
      expect(flat.y).toBeGreaterThan(-1e-6);
      expect(flat.y).toBeLessThan(t.height + 1e-6);
      const drawn = ops.reduceRight((p, f) => f(p), flat);
      expect(drawn.x).toBeCloseTo(s.x, 6);
      expect(drawn.y).toBeCloseTo(s.y, 6);
    }
  });
});
