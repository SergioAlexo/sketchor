import { describe, expect, it } from "vitest";
import type { Entity } from "../entities";
import { SketchDocument } from "../document";
import { kindBounds } from "../kinds/registry";
import { displayListOf, drawEntities, StrokeBatcher } from "./index";

/**
 * Batching decides what paints over what. Lose the order and a white outline disappears under a hatch or a red cut
 * line under a black one; lose an entity and it looks like the drawing lost geometry. Both only show on big, crowded
 * drawings, so they are checked here against random crowds.
 */

interface Drawn {
  color: string;
  width: number;
  alpha: number;
  dash: number;
  x: number;
  y: number;
}

/** Records every subpath start with the style it was stroked in, in paint order. */
function recorder() {
  const drawn: Drawn[] = [];
  let strokes = 0;
  let path: { x: number; y: number }[] = [];
  const state = { strokeStyle: "", lineWidth: 1, globalAlpha: 1, dash: 0 };
  const ctx = {
    set strokeStyle(v: string) { state.strokeStyle = v; },
    get strokeStyle() { return state.strokeStyle; },
    set lineWidth(v: number) { state.lineWidth = v; },
    set globalAlpha(v: number) { state.globalAlpha = v; },
    get globalAlpha() { return state.globalAlpha; },
    setLineDash: (d: number[]) => (state.dash = d.length),
    beginPath: () => (path = []),
    moveTo: (x: number, y: number) => path.push({ x, y }),
    lineTo: () => {},
    arc: () => {},
    closePath: () => {},
    stroke: () => {
      strokes++;
      for (const p of path) drawn.push({ color: state.strokeStyle, width: state.lineWidth, alpha: state.globalAlpha, dash: state.dash, ...p });
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn, strokes: () => strokes };
}

function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

const view = { scale: 1, ox: 0, oy: 600 };
const line = (id: string, x: number, y: number, dx: number, dy: number, color: string): Entity => ({ id, type: "line", a: { x, y }, b: { x: x + dx, y: y + dy }, color });

/** Lines at least 3 px across (smaller ones are drawn as specks). */
function crowd(n: number, size: number, seed: number): Entity[] {
  const r = random(seed);
  return Array.from({ length: n }, (_, i) => line(`l${i}`, r() * 800, r() * 600, 3 + r() * size, (r() - 0.5) * size, ["red", "green", "blue"][Math.floor(r() * 3)]));
}

const touch = (a: Entity, b: Entity) => {
  const p = kindBounds(a)!, q = kindBounds(b)!;
  return p.maxX >= q.minX && q.maxX >= p.minX && p.maxY >= q.minY && q.maxY >= p.minY;
};

describe("StrokeBatcher", () => {
  it("draws every entity once, and keeps the order of any two that can touch (small, large and mixed sizes)", () => {
    for (const [size, seed] of [[10, 1], [60, 2], [900, 3]]) {
      const es = crowd(400, size, seed);
      const { ctx, drawn } = recorder();
      drawEntities(ctx, es, view, { width: 800, height: 600, env: { ink: "#fff", bg: "#000" } });
      const at = new Map(drawn.map((d, i) => [`${d.x},${d.y}`, i]));
      const order = es.map((e) => (e.type === "line" ? at.get(`${e.a.x},${600 - e.a.y}`) : undefined));
      expect(drawn).toHaveLength(400);
      expect(order.every((o) => o !== undefined)).toBe(true);
      for (let i = 0; i < es.length; i++) {
        for (let j = i + 1; j < es.length; j++) {
          if (es[i].color !== es[j].color && touch(es[i], es[j])) expect(order[i]!).toBeLessThan(order[j]!);
        }
      }
    }
  });

  it("needs far fewer strokes than entities when colours alternate side by side", () => {
    const es = Array.from({ length: 900 }, (_, i) => line(`l${i}`, (i % 30) * 26 + 2, Math.floor(i / 30) * 19 + 2, 6, 6, i % 2 ? "red" : "blue"));
    const { ctx, strokes, drawn } = recorder();
    drawEntities(ctx, es, view, { width: 800, height: 600, env: { ink: "#fff", bg: "#000" } });
    expect(drawn).toHaveLength(900);
    expect(strokes()).toBeLessThan(20);
  });

  it("draws other things in their turn, and something without bounds between all before and all after", () => {
    const { ctx, drawn } = recorder();
    const b = new StrokeBatcher(ctx, view, 800, 600);
    const style = { color: "red", lineWidth: 1.5, linetype: undefined, ltscale: 1, alpha: 1 };
    const seen: number[] = [];
    b.stroke(line("a", 10, 10, 5, 5, "red"), 10, 10, 15, 15, style);
    b.other({ minX: 10, minY: 10, maxX: 20, maxY: 20 }, () => seen.push(drawn.length));
    b.stroke(line("b", 12, 12, 5, 5, "red"), 12, 12, 17, 17, style); // over it: after
    b.stroke(line("c", 500, 500, 5, 5, "red"), 500, 500, 505, 505, style);
    b.other(null, () => seen.push(drawn.length));
    b.stroke(line("d", 700, 100, 5, 5, "red"), 700, 100, 705, 105, style);
    b.flush();
    expect(seen).toEqual([1, 3]);
    expect(drawn).toHaveLength(4);
  });

  it("applies alpha per style on top of the canvas's own, and puts it back", () => {
    const { ctx, drawn } = recorder();
    ctx.globalAlpha = 0.5;
    const b = new StrokeBatcher(ctx, view, 800, 600);
    b.stroke(line("a", 10, 10, 5, 5, "red"), 10, 10, 15, 15, { color: "red", lineWidth: 2, linetype: "DASHED", ltscale: 1, alpha: 0.4 });
    b.flush();
    expect(drawn[0]).toMatchObject({ color: "red", width: 2, alpha: 0.2, dash: 2 });
    expect(ctx.globalAlpha).toBe(0.5);
  });

  it("copes with things off the canvas and with unusable numbers", () => {
    const { ctx, drawn } = recorder();
    const b = new StrokeBatcher(ctx, view, 800, 600);
    const style = { color: "red", lineWidth: 1, linetype: undefined, ltscale: 1, alpha: 1 };
    b.stroke(line("a", 1e9, 1e9, 5, 5, "red"), 1e9, 1e9, 1e9 + 5, 1e9 + 5, style);
    b.stroke(line("b", -1e9, -1e9, 2e9, 2e9, "red"), -1e9, -1e9, 1e9, 1e9, style);
    b.stroke(line("c", NaN, 0, 1, 1, "red"), NaN, 0, NaN, 1, style);
    b.flush();
    expect(drawn).toHaveLength(3);
  });
});

describe("displayListOf", () => {
  const doc = () => {
    const d = new SketchDocument();
    d._put({ id: "a", type: "line", a: { x: 0, y: 0 }, b: { x: 4, y: 3 }, drawOrder: 1 });
    d._put({ id: "b", type: "circle", center: { x: 0, y: 0 }, radius: 2, layer: "L" });
    d._put({ id: "p", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, space: "Sheet" } as Entity);
    d._put({ id: "t", type: "text", at: { x: 0, y: 0 }, text: "x", height: 2, rotation: 0 });
    d._putRecord("layers", { name: "L", color: "#123456", linetype: "DASHED", visible: true });
    return d;
  };

  it("holds one space back to front with layer colour and linetype resolved, and bounds only where the entity alone decides them", () => {
    const l = displayListOf(doc(), null, null);
    expect(l.source.map((e) => e.id)).toEqual(["b", "t", "a"]);
    expect(l.color).toEqual(["#123456", undefined, undefined]);
    expect(l.linetype[0]).toBe("DASHED");
    expect([...l.bounds.slice(0, 4)]).toEqual([-2, -2, 2, 2]);
    expect(l.bounds[4]).toBeNaN();
    expect(displayListOf(doc(), "Sheet", null).source.map((e) => e.id)).toEqual(["p"]);
  });

  it("is reused until the document changes", () => {
    const d = doc();
    const l = displayListOf(d, null, null);
    displayListOf(d, "Sheet", null);
    expect(displayListOf(d, null, null)).toBe(l);
    d._put({ id: "c", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 0 } });
    expect(displayListOf(d, null, null).source).toHaveLength(4);
  });
});
