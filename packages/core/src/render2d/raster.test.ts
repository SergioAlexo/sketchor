/**
 * AG-02: a picture an agent looks at has to show the drawing it has. A stroke that vanishes, a hole that fills in or a
 * renderer call this context does not know would each show a different drawing, with nothing to say so.
 */
import { describe, expect, it } from "vitest";
import { parseColor, RasterContext } from "./raster";
import { drawEntities } from "./index";
import "../hatch/library";
import type { Entity } from "../entities";

const ctx = (w = 40, h = 40) => new RasterContext(w, h, "#ffffff");
/** Total ink on a white page, in whole black pixels. */
const ink = (c: RasterContext) => c.pixels.reduce((n, v, i) => (i % 4 === 0 ? n + (255 - v) / 255 : n), 0);
const at = (c: RasterContext, x: number, y: number) => [...c.pixels.slice((y * c.width + x) * 4, (y * c.width + x) * 4 + 3)];

describe("RasterContext", () => {
  it("puts down as much ink as the shape has area, wherever it falls between pixels", () => {
    for (const d of [0, 0.25, 0.5]) {
      const c = ctx();
      c.rect(5 + d, 5 + d, 20, 10);
      c.fill();
      expect(ink(c)).toBeCloseTo(200, 0);
      const s = ctx();
      s.lineWidth = 2;
      s.moveTo(5 + d, 8 + d);
      s.lineTo(25 + d, 23 + d);
      s.stroke();
      expect(Math.abs(ink(s) - 50)).toBeLessThan(0.6);
      const r = ctx();
      r.arc(20 + d, 20, 12, 0, Math.PI * 2);
      r.fill();
      expect(Math.abs(ink(r) - Math.PI * 144)).toBeLessThan(2);
    }
  });

  it("leaves a hole open under even-odd, fills an overlap once under non-zero, and does not darken where strokes cross", () => {
    const hole = ctx();
    hole.rect(0, 0, 20, 20);
    hole.rect(5, 5, 10, 10);
    hole.fill("evenodd");
    expect(ink(hole)).toBeCloseTo(300, 0);
    const both = ctx();
    both.globalAlpha = 0.5;
    both.rect(0, 0, 20, 20);
    both.rect(5, 5, 10, 10);
    both.fill();
    expect(ink(both)).toBeCloseTo(200, -1);
    const cross = ctx();
    cross.globalAlpha = 0.5;
    cross.lineWidth = 4;
    cross.moveTo(0, 20); cross.lineTo(40, 20); cross.moveTo(20, 40); cross.lineTo(20, 0);
    cross.stroke();
    expect(at(cross, 20, 20)).toEqual(at(cross, 5, 20));
  });

  it("keeps paint inside nested clips, and restores what was before", () => {
    const c = ctx();
    c.save();
    c.rect(0, 0, 20, 40);
    c.clip();
    c.beginPath();
    c.rect(10, 0, 30, 10);
    c.clip();
    c.beginPath();
    c.rect(0, 0, 40, 40);
    c.fill();
    expect(ink(c)).toBeCloseTo(100, 0);
    c.restore();
    c.fill();
    expect(ink(c)).toBeCloseTo(1600, 0);
  });

  it("dashes a line that starts far off the page in step with one that starts on it", () => {
    const row = (x0: number) => {
      const c = ctx();
      c.setLineDash([6, 4]);
      c.moveTo(x0, 20);
      c.lineTo(1e5, 20);
      c.stroke();
      return Array.from({ length: 30 }, (_, x) => at(c, x, 20)[0]);
    };
    expect(row(-1e5)).toEqual(row(-10));
    expect(new Set(row(-10)).size).toBeGreaterThan(1);
  });

  it("shades a gradient from one end to the other", () => {
    const c = ctx();
    const g = c.createLinearGradient(0, 0, 40, 0);
    g.addColorStop(0, "#ff0000");
    g.addColorStop(1, "#0000ff");
    c.fillStyle = g;
    c.rect(0, 0, 40, 40);
    c.fill();
    expect(at(c, 1, 5)[0]).toBeGreaterThan(240);
    expect(at(c, 38, 5)[2]).toBeGreaterThan(240);
  });

  it("draws a picture the right way up, and a letter it lacks as a box it names", () => {
    const c = ctx();
    c.drawImage({ width: 1, height: 2, rgba: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]) }, 0, 0, 40, 40);
    expect([at(c, 20, 5), at(c, 20, 35)]).toEqual([[255, 0, 0], [0, 255, 0]]);
    const t = ctx(200, 40);
    t.font = "20px sans-serif";
    t.fillText("Ø12 é", 5, 30);
    t.fillText("Їжак єґо щюцьф АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ", 5, 30);
    expect([...t.missing]).toEqual([]);
    t.fillText("漢", 100, 30);
    expect([...t.missing]).toEqual(["漢"]);
  });

  it("reads the colours drawings use", () => {
    expect(parseColor("#f00")).toEqual([255, 0, 0, 1]);
    expect(parseColor("#00ff0080")[3]).toBeCloseTo(0.5, 2);
    expect(parseColor("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3, 0.5]);
    expect(parseColor("nonsense")).toEqual([0, 0, 0, 1]);
  });

  it("measures text as wide as it draws it, so MTEXT words neither overlap nor drift apart", () => {
    const c = ctx(400, 60);
    c.font = "bold 40px sans-serif";
    const width = c.measureText("HHHH").width;
    c.fillText("HHHH", 10, 45);
    let first = Infinity, last = 0;
    for (let i = 0; i < c.pixels.length; i += 4) if (c.pixels[i] < 128) {
      first = Math.min(first, (i / 4) % 400);
      last = Math.max(last, (i / 4) % 400);
    }
    expect(first).toBeGreaterThanOrEqual(9);
    expect(last).toBeLessThanOrEqual(10 + width + 1);
    expect(last - first).toBeGreaterThan(width * 0.85);
  });

  it("knows every call the renderer makes, for every kind of entity", () => {
    const base = { layer: "0" };
    const p = (x: number, y: number) => ({ x, y });
    const square = [p(0, 0), p(20, 0), p(20, 20), p(0, 20)];
    const loops = [{ edges: square.map((a, i) => ({ type: "line", a, b: square[(i + 1) % 4] })) }];
    const es = [
      { type: "line", a: p(0, 0), b: p(20, 20), linetype: "DASHED" },
      { type: "line", a: p(0, 0), b: p(20, 5), infinite: true },
      { type: "circle", center: p(10, 10), radius: 8, fill: "#ff0000" },
      { type: "arc", center: p(10, 10), radius: 5, startAngle: 0, endAngle: 2, ccw: true },
      { type: "polyline", points: square, closed: true, bulges: [0.5, 0, 0, 0], fill: "#00ff00" },
      { type: "point", p: p(3, 3) },
      { type: "ellipse", center: p(10, 10), majorAxis: p(8, 0), ratio: 0.5, start: 0, end: Math.PI * 2 },
      { type: "text", at: p(0, 0), text: "Abc", height: 5, rotation: 0.3, halign: "center" },
      { type: "text", at: p(0, 0), text: "Abc", height: 0.2, rotation: 0 },
      { type: "mtext", at: p(0, 20), text: "One\\PTwo {\\LThree}", height: 3, width: 20, rotation: 0, attachment: 1, background: { color: "#eeeeee" } },
      { type: "image", insert: p(0, 0), width: 10, height: 10, rotation: 0, dataUrl: "x" },
      { type: "dimension", kind: "linear", defPoints: [p(0, 0), p(20, 0), p(10, -5)], angle: 0 },
      { type: "hatch", loops, style: "normal", paint: { kind: "solid", color: "#0000ff" } },
      { type: "hatch", loops, style: "normal", paint: { kind: "pattern", name: "ANSI31", scale: 1, angle: 0 } },
      { type: "hatch", loops, style: "normal", paint: { kind: "pattern", name: "DOTS", scale: 1, angle: 0 } },
      { type: "hatch", loops, style: "normal", paint: { kind: "gradient", name: "LINEAR", colors: ["#ff0000", "#0000ff"], angle: 0 } },
      { type: "hatch", loops, style: "normal", paint: { kind: "gradient", name: "SPHERICAL", colors: ["#ff0000", "#0000ff"], angle: 0 } },
    ].map((e, i) => ({ ...base, id: `e${i}`, ...e })) as unknown as Entity[];
    for (const e of es) {
      const c = ctx(200, 200);
      const strict = new Proxy(c, {
        get: (t, k) => {
          if (!(k in t)) throw new Error(`the renderer uses ctx.${String(k)}, which RasterContext lacks`);
          const v = Reflect.get(t, k, t) as unknown;
          return typeof v === "function" ? v.bind(t) : v;
        },
        set: (t, k, v) => {
          if (!(k in t)) throw new Error(`the renderer sets ctx.${String(k)}, which RasterContext lacks`);
          return Reflect.set(t, k, v, t);
        },
      });
      drawEntities(strict as unknown as CanvasRenderingContext2D, [e], { scale: 6, ox: 40, oy: 160 }, { width: 200, height: 200, env: { ink: "#000000", bg: "#ffffff" } });
      const painted = c.pixels.some((v) => v !== 255);
      expect(painted, `${e.id} ${e.type}`).toBe(true);
    }
  });
});
