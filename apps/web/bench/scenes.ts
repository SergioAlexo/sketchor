import { SketchDocument, loopFromPoints, type Entity } from "@sketchor/core";

/** The synthetic drawings of bench-render.html: the same ones every run (seeded), sized like real shop and site drawings. */

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLORS = ["#4aa3ff", "#ffb454", "#7fd962", "#f07178", "#d2a6ff", "#95e6cb"];

export interface Scene {
  doc: SketchDocument;
  width: number;
  height: number;
}

function docOf(entities: Entity[]): SketchDocument {
  const doc = new SketchDocument();
  for (const e of entities) doc._put(e);
  return doc;
}

/**
 * `n` lines, arcs, circles, polylines (some bulged) and splines, 25 mm cells over a 16:9 sheet.
 * `run` = how many consecutive entities share a colour and linetype (an imported file comes layer by layer; a drawn one mixes).
 */
export function mixed(n: number, run: number, dashedShare = 0.05, offset = 0, extras = false): Scene {
  const rnd = random(7);
  const cols = Math.ceil(Math.sqrt((n * 16) / 9));
  const cell = 25;
  const out: Entity[] = [];
  let color: string | undefined;
  let linetype: string | undefined;
  for (let i = 0; i < n; i++) {
    if (i % run === 0) {
      const c = Math.floor(rnd() * (COLORS.length + 1));
      color = COLORS[c];
      linetype = rnd() < dashedShare ? ["DASHED", "CENTER", "HIDDEN", "DASHDOT"][Math.floor(rnd() * 4)] : undefined;
    }
    const x = offset + (i % cols) * cell + rnd() * cell * 0.4;
    const y = offset + Math.floor(i / cols) * cell + rnd() * cell * 0.4;
    const base = { id: `e${i}`, ...(color ? { color } : {}), ...(linetype ? { linetype } : {}) };
    const kind = rnd();
    const r = 3 + rnd() * 14;
    if (kind < 0.5) out.push({ ...base, type: "line", a: { x, y }, b: { x: x + (rnd() - 0.3) * 40, y: y + (rnd() - 0.3) * 40 } } as Entity);
    else if (kind < 0.65) out.push({ ...base, type: "arc", center: { x, y }, radius: r, startAngle: rnd() * 6, endAngle: rnd() * 6, ccw: rnd() < 0.5 } as Entity);
    else if (kind < 0.8) out.push({ ...base, type: "circle", center: { x, y }, radius: r } as Entity);
    else if (kind < 0.98) {
      const pts = [];
      const m = 3 + Math.floor(rnd() * 9);
      for (let k = 0; k < m; k++) pts.push({ x: x + Math.cos((k / m) * 6.283) * r, y: y + Math.sin((k / m) * 6.283) * r });
      out.push({ ...base, type: "polyline", points: pts, closed: rnd() < 0.7, ...(rnd() < 0.3 ? { bulges: pts.map(() => (rnd() - 0.5) * 0.8) } : {}) } as Entity);
    } else out.push({ ...base, type: "ellipse", center: { x, y }, majorAxis: { x: r, y: r * 0.3 }, ratio: 0.5, start: 0, end: Math.PI * 2 } as Entity);
  }
  if (extras) {
    out.splice(0, 0, { id: "h1", type: "hatch", loops: [rect(offset + 40, offset + 40, 160, 120)], style: "normal", color: "#7fd962", paint: { kind: "pattern", name: "ANSI31", scale: 1, angle: 0 } } as unknown as Entity);
    // Notes all through the drawing, some over what came before and some under what comes after.
    for (let i = 60; i < out.length; i += 60) out.splice(i, 0, { id: `n${i}`, type: "text", at: { x: offset + rnd() * cols * cell, y: offset + (rnd() * n * cell) / cols }, text: `NOTE ${i}`, height: 12, rotation: 0, color: "#ff4040" } as Entity);
    for (let i = 5; i < n; i += 11) out[i] = { ...out[i], layer: "locked" } as Entity;
    out.push({ id: "p1", type: "point", p: { x: offset + 300, y: offset + 300 } } as Entity);
    out.push({ id: "x1", type: "line", infinite: true, a: { x: offset + 300, y: offset + 300 }, b: { x: offset + 400, y: offset + 320 } } as Entity);
    out.push({ id: "t1", type: "text", at: { x: offset + 60, y: offset + 60 }, text: "GPU / Canvas2D", height: 20, rotation: 0.2 } as Entity);
  }
  return { doc: docOf(out), width: cols * cell, height: Math.ceil(n / cols) * cell };
}

const rect = (x: number, y: number, w: number, h: number) => loopFromPoints([{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }])!;

/**
 * `n` cells of 60 mm, each a hatch (patterns, solid fills, some see-through, some with a background or a hole) between a
 * line it covers and an outline that lies over it: the drawing whose paint order shows. Every seventh has a curved outline.
 */
export function hatched(n: number, offset = 0): Scene {
  const rnd = random(11);
  const cols = Math.ceil(Math.sqrt((n * 16) / 9));
  const cell = 60;
  const out: Entity[] = [];
  const names = ["ANSI31", "ANSI37", "BOXES", "ANSI33", "DOTS", "HONEYCOMB", "ANSI32"];
  for (let i = 0; i < n; i++) {
    const x = offset + (i % cols) * cell, y = offset + Math.floor(i / cols) * cell;
    const color = COLORS[Math.floor(rnd() * COLORS.length)];
    const loops = i % 7 === 3 ? [{ edges: [{ type: "arc", center: { x: x + 25, y: y + 25 }, radius: 22, startAngle: 0, endAngle: Math.PI * 2, ccw: true }] }] : [loopFromPoints([{ x: x + 3, y: y + 2 }, { x: x + 47, y: y + 6 }, { x: x + 44, y: y + 46 }, { x: x + 24, y: y + 30 }, { x: x + 5, y: y + 44 }])];
    if (i % 3 === 0) loops.push(rect(x + 15, y + 12, 12, 10));
    const paint = i % 4 === 1 ? { kind: "solid", color } : { kind: "pattern", name: names[Math.floor(rnd() * names.length)], scale: 0.5 + rnd(), angle: Math.floor(rnd() * 4) * 15 };
    out.push({ id: `u${i}`, type: "line", a: { x, y }, b: { x: x + 50, y: y + 50 }, color: "#ff4040" } as Entity);
    out.push({ id: `h${i}`, type: "hatch", loops, style: "normal", color, paint, ...(i % 5 === 1 ? { transparency: 0.5 } : {}), ...(i % 9 === 2 ? { backgroundColor: "#334466" } : {}), ...(i % 11 === 5 ? { layer: "locked" } : {}) } as unknown as Entity);
    out.push({ id: `e${i}`, type: "circle", center: { x: x + 25, y: y + 25 }, radius: 24 } as Entity);
  }
  return { doc: docOf(out), width: cols * cell, height: Math.ceil(n / cols) * cell };
}

/** One dotted hatch area of `size` mm square. */
export function dots(size: number, name = "AR-SAND"): Scene {
  const e = { id: "sand", type: "hatch", loops: [rect(0, 0, size, size)], style: "normal", color: "#4aa3ff", paint: { kind: "pattern", name, scale: 1, angle: 0 } } as unknown as Entity;
  return { doc: docOf([e]), width: size, height: size };
}
