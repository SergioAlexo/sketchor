import { afterEach, describe, expect, it } from "vitest";
import { CommandBus, type Command } from "../commands";
import { SketchDocument } from "../document";
import type { Entity, HatchEntity } from "../entities";
import { hatchFill, setHatchFillOffload, type HatchFill } from "../hatch/fillLines";
import "../hatch/library";
import { hatchContains, loopFromCircle, loopFromPoints } from "../hatch/loops";
import { alignLists } from "./alignLists";
import { flatten } from "./strokeFlat.testutil";
import {
  buildDisplayList,
  buildStrokeBuffers,
  dashTable,
  DASH_WORDS,
  displayListOf,
  FLAG_AREA,
  FLAG_AREA_BOTTOM,
  FLAG_AREA_TOP,
  FLAG_PATTERN,
  HATCH_PART_PAINT,
  patternArrived,
  RangeHeap,
  STROKE_WORDS,
  STYLE_SHIFT,
  StrokeMemory,
  updateStrokeBuffers,
  type DisplayList,
  type StrokeBuffers,
  type StrokeColors,
} from "./index";

/**
 * After an edit only a few blocks of the GPU's data are made and sent again. Everything here compares that shortcut
 * with doing it all from scratch: a difference is a line that stays on screen after it was deleted, one that never
 * appears, or something suddenly on top of what it should lie under, and only a restart would put it right.
 */

const random = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const everything = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

/** A GPU made of arrays, and the colours it would show: enough of an entity's looks to notice a stale one. */
class FakeGpu {
  data = new Uint32Array(0);
  color = new Uint32Array(0);
  edge = new Int32Array(0);
  written = 0;
  resizes = 0;
  readonly memory = new StrokeMemory({
    resize: (n, m) => {
      this.resizes++;
      this.data = new Uint32Array(n * STROKE_WORDS).fill(0xdeadbeef);
      this.color = new Uint32Array(n);
      this.edge = new Int32Array(m * 4);
    },
    instances: (at, d) => {
      this.written += d.length / STROKE_WORDS;
      this.data.set(d, at * STROKE_WORDS);
    },
    colors: (at, d) => this.color.set(d, at),
    edges: (at, d) => this.edge.set(d, at * 4),
  });
  /** What the draw calls of all stages paint, in order, as {@link flatten} lists it. */
  drawn(b: StrokeBuffers) {
    const data: number[] = [], color: number[] = [], area: string[] = [];
    const f = new Float32Array(this.data.buffer);
    b.stages.forEach((_, stage) => {
      for (const run of this.memory.runs(b, stage, everything, Infinity)) {
        for (let k = run.first; k < run.first + run.count; k++) {
          const words = [...this.data.subarray(k * STROKE_WORDS, (k + 1) * STROKE_WORDS)];
          let text = "";
          if (words[7] & FLAG_AREA) {
            const r = f[k * STROKE_WORDS + 6] * 4;
            text = this.edge.subarray(r, r + 4 + this.edge[r] * 4).join();
            words[6] = 0;
          }
          data.push(...words);
          color.push(this.color[k]);
          area.push(text);
        }
      }
    });
    return { data, color, area };
  }
}

const hash = (s: string): number => {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0;
  return h;
};
const colorOf = (list: DisplayList, i: number, part: number): number => hash(`${list.shown[i].id}|${list.color[i]}|${part}`);
const colorsOf = (list: DisplayList, key = ""): StrokeColors => ({
  key: () => key,
  fill: (out, { geo, start }) => out.forEach((_, k) => (out[k] = colorOf(list, start + geo.entity[k], geo.part[k]))),
});

const LAYERS = ["0", "A", "B"];
function entity(r: () => number, id: string): Entity {
  const x = r() * 1000, y = r() * 600;
  const base = { id, layer: LAYERS[Math.floor(r() * 3)], ...(r() < 0.3 ? { color: "#112233" } : {}), ...(r() < 0.2 ? { linetype: ["DASHED", "CENTER", "MINE"][Math.floor(r() * 3)] } : {}) };
  const k = r();
  if (k < 0.45) return { ...base, type: "line", a: { x, y }, b: { x: x + r() * 30, y: y + r() * 30 } } as Entity;
  if (k < 0.55) return { ...base, type: "circle", center: { x, y }, radius: 1 + r() * 9 } as Entity;
  if (k < 0.7) return { ...base, type: "polyline", closed: r() < 0.5, points: [0, 1, 2, 3].map(() => ({ x: x + r() * 20, y: y + r() * 20 })), ...(r() < 0.5 ? { bulges: [0.3, 0, -0.5, 0] } : {}) } as Entity;
  if (k < 0.78) return { ...base, type: "insert", block: "BOLT", insert: { x, y }, scale: { x: 1, y: 1 }, rotation: r() } as Entity;
  if (k < 0.97) {
    const paint = r() < 0.4 ? { kind: "solid", color: "#445566" } : { kind: "pattern", name: r() < 0.5 ? "ANSI31" : "ANSI37", scale: 1 + r(), angle: 0 };
    return { ...base, type: "hatch", style: "normal", loops: [r() < 0.3 ? loopFromCircle({ x, y }, 12) : loopFromPoints([{ x, y }, { x: x + 20, y }, { x: x + 25, y: y + 18 }])], paint, ...(r() < 0.3 ? { transparency: 0.5 } : {}) } as unknown as Entity;
  }
  if (k < 0.98) return { ...base, type: "text", at: { x, y }, text: "abc", height: 4, rotation: 0 } as Entity;
  // Follows its circle, when that is one.
  return { ...base, type: "dimension", kind: "radial", target: `e${Math.floor(r() * 900)}`, defPoints: [{ x, y }, { x: x + 9, y }] } as unknown as Entity;
}

const bolt = (size: number) => ({ name: "BOLT", basePoint: { x: 0, y: 0 }, explodable: true, attributeDefs: [], entities: [{ id: "b1", type: "circle", center: { x: 0, y: 0 }, radius: size }, { id: "b2", type: "line", a: { x: -size, y: 0 }, b: { x: size, y: 0 }, color: "#00ff00" }] });

function drawing(seed: number, n: number) {
  const r = random(seed);
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "put-table-record", table: "blocks", record: bolt(4) as never });
  bus.execute({ type: "put-table-record", table: "linetypes", record: { name: "MINE", pattern: [5, -5] } as never });
  bus.execute({ type: "batch", commands: Array.from({ length: n }, (_, i): Command => ({ type: "add-entity", entity: entity(r, `e${i}`) })) });
  return { r, doc, bus };
}

function randomEdit(r: () => number, doc: SketchDocument, bus: CommandBus, step: number): string {
  const ids = doc.all().map((e) => e.id);
  const from = Math.floor(r() * ids.length);
  const few = r() < 0.5 ? ids.slice(from, from + 1 + Math.floor(r() * 60)) : ids.filter(() => r() < 0.02);
  const one = doc.get(ids[from])!;
  const edits: [string, () => void][] = [
    ["add", () => bus.execute({ type: "batch", commands: Array.from({ length: 1 + Math.floor(r() * 40) }, (_, k): Command => ({ type: "add-entity", entity: entity(r, `n${step}.${k}`) })) })],
    ["delete", () => bus.execute({ type: "delete-entities", ids: few })],
    ["move", () => bus.execute({ type: "move-entities", ids: few, dx: r() * 50, dy: r() * 50 })],
    ["recolour", () => bus.execute({ type: "update-entity", entity: { ...one, color: "#abcdef" } })],
    ["layer", () => bus.execute({ type: "update-entity", entity: { ...one, layer: "B" } })],
    ["order", () => bus.execute({ type: "batch", commands: few.map((id): Command => ({ type: "update-entity", entity: { ...doc.get(id)!, drawOrder: Math.floor(r() * 5) - 2 } })) })],
    ["layer colour", () => bus.execute({ type: "put-table-record", table: "layers", record: { name: "A", visible: r() < 0.5, color: r() < 0.5 ? "#ff0000" : "#00ffff", linetype: r() < 0.5 ? "HIDDEN" : "CONTINUOUS" } as never })],
    ["block", () => bus.execute({ type: "update-block", name: "BOLT", changes: { entities: bolt(2 + r() * 6).entities as never } })],
    ["linetype", () => bus.execute({ type: "put-table-record", table: "linetypes", record: { name: "MINE", pattern: r() < 0.5 ? [] : [1 + r() * 5, -2] } as never })],
    ["ltscale", () => bus.execute({ type: "set-settings", patch: { ltscale: 1 + Math.floor(r() * 3) } })],
    ["undo", () => bus.undo()],
    ["undo 2", () => (bus.undo(), bus.undo())],
    ["redo", () => bus.redo()],
    ["far away", () => bus.execute({ type: "add-entity", entity: { id: `far${step}`, type: "line", a: { x: -600 * r(), y: 2500 * r() }, b: { x: -601, y: 0 } } as Entity })],
  ];
  const [name, run] = edits[Math.floor(r() * edits.length)];
  run();
  return name;
}

/** Everything about the buffers but how they are cut into blocks; long lists as text, which compares fast. */
const picture = (b: StrokeBuffers | null) => {
  if (!b) return null;
  const f = flatten(b);
  return { data: f.data.join(), entity: f.entity.join(), part: f.part.join(), stage: f.stage.join(), area: f.area.join(), stages: JSON.stringify(b.stages), stageOf: b.stageOf.join(), onGpu: b.onGpu.join(), maxScale: b.maxScale, patterns: b.patterns, count: b.count };
};
/** A display list likewise; which entity objects it holds is compared by identity. */
const sameList = (a: DisplayList, b: DisplayList): boolean =>
  a.source.length === b.source.length &&
  a.source.every((e, i) => e === b.source[i] && a.shown[i] === b.shown[i] && a.layer[i] === b.layer[i] && a.color[i] === b.color[i] && a.linetype[i] === b.linetype[i] && a.ltscale[i] === b.ltscale[i] && a.strokes[i]?.length === b.strokes[i]?.length && (a.strokes[i] ?? []).every((p, k) => p === b.strokes[i]![k])) &&
  a.bounds.join() === b.bounds.join() &&
  a.drawingLtscale === b.drawingLtscale;

describe("updating after an edit", () => {
  it("gives the display list, the buffers and the GPU memory of a fresh start, whatever the edit", () => {
    let given = 0;
    for (const seed of [17, 2024]) {
      const { r, doc, bus } = drawing(seed, 900);
      const gpu = new FakeGpu();
      let b: StrokeBuffers | null = null;
      for (let step = 0; step < 35; step++) {
        const what = step === 0 ? "start" : randomEdit(r, doc, bus, step);
        const list = displayListOf(doc, null, null);
        expect(sameList(list, buildDisplayList(doc, null, null)), `${seed}/${step} ${what}`).toBe(true);
        const faded = new Set(step % 7 === 6 ? ["B"] : []);
        b = b ? updateStrokeBuffers(b, list, { minEntities: 1, faded }) : buildStrokeBuffers(list, { minEntities: 1, faded });
        if (!b) {
          // Too much of it interleaved with text: the canvas draws it all, and the next edit starts from nothing.
          given++;
          continue;
        }
        expect(picture(b), `${seed}/${step} ${what}`).toEqual(picture(buildStrokeBuffers(list, { minEntities: 1, faded, frame: b!.frame })));
        // The blocks cover the list, in order.
        expect(b!.blocks.reduce((at, x) => (expect(x.start).toBe(at), x.end), 0)).toBe(list.shown.length);
        gpu.memory.sync(b!, colorsOf(list));
        const flat = flatten(b!), drawn = gpu.drawn(b!);
        expect(drawn.data.join() === flat.data.join(), `${seed}/${step} ${what}: instances`).toBe(true);
        expect(drawn.area.join() === flat.area.join(), `${seed}/${step} ${what}: areas`).toBe(true);
        expect(drawn.color.join() === flat.entity.map((i, k) => colorOf(list, i, flat.part[k])).join(), `${seed}/${step} ${what}: colours`).toBe(true);
      }
    }
    expect(given).toBeLessThan(20);
  }, 60_000);

  it("writes and sends only the blocks around the edit", () => {
    const { doc, bus } = drawing(5, 6000);
    const gpu = new FakeGpu();
    const step = (b: StrokeBuffers | null) => {
      const list = displayListOf(doc, null, null);
      const next = b ? updateStrokeBuffers(b, list) : buildStrokeBuffers(list);
      gpu.written = 0;
      gpu.memory.sync(next!, colorsOf(list));
      return next!;
    };
    const edit = (b: StrokeBuffers, c: Command) => {
      bus.execute(c);
      const next = step(b);
      const old = new Set(b.blocks.map((x) => x.geo));
      const fresh = next.blocks.filter((x) => !old.has(x.geo));
      expect(gpu.written).toBe(fresh.reduce((m, x) => m + x.geo.count, 0));
      return { next, fresh: fresh.length };
    };
    let b = step(null);
    const text = doc.all().find((e) => e.type === "text")!;
    // Moving a note changes no stroke at all unless it changes what has to wait for it.
    const plain = doc.all().filter((e) => e.type === "line");
    let done = edit(b, { type: "update-entity", entity: { ...plain[1000], color: "#fedcba" } });
    expect(done.fresh).toBeLessThanOrEqual(2);
    done = edit(done.next, { type: "add-entity", entity: { id: "new", type: "line", a: { x: 1, y: 1 }, b: { x: 2, y: 2 } } });
    expect(done.fresh).toBeLessThanOrEqual(2);
    done = edit(done.next, { type: "delete-entities", ids: [plain[10].id] });
    expect(done.next.blocks.length).toBeGreaterThan(10);
    // A layer's colour is only a colour.
    done = edit(done.next, { type: "put-table-record", table: "layers", record: { name: "A", visible: true, color: "#ff00ff" } as never });
    const parts = done.next.blocks.length;
    b = edit(done.next, { type: "update-entity", entity: { ...text, text: "other" } as Entity }).next;
    expect(b.blocks.length).toBe(parts);
    expect(gpu.resizes).toBe(1);
  });

  const lineOf = (id: string, x: number, y: number, more: object = {}): Entity => ({ id, type: "line", a: { x, y }, b: { x: x + 10, y: y + 10 }, ...more }) as Entity;
  const start = (es: Entity[]) => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-table-record", table: "linetypes", record: { name: "MINE", pattern: [] } as never });
    bus.execute({ type: "batch", commands: es.map((entity): Command => ({ type: "add-entity", entity })) });
    return { doc, bus, b: buildStrokeBuffers(displayListOf(doc, null, null), { minEntities: 1 })! };
  };

  it("only recolours when a layer's colour changes", () => {
    const { doc, bus, b } = start(Array.from({ length: 1500 }, (_, k) => lineOf(`l${k}`, k, 0, { layer: k < 700 ? "A" : "B" })));
    const gpu = new FakeGpu();
    gpu.memory.sync(b, colorsOf(b.list));
    bus.execute({ type: "put-table-record", table: "layers", record: { name: "A", visible: true, color: "#ff00ff" } as never });
    const next = updateStrokeBuffers(b, displayListOf(doc, null, null), { minEntities: 1 })!;
    expect(next.blocks.map((x) => x.geo)).toEqual(b.blocks.map((x) => x.geo));
    expect(next.blocks.map((x, k) => x.look === b.blocks[k].look)).toEqual([false, false, true]);
    gpu.memory.sync(next, colorsOf(next.list));
    expect(gpu.drawn(next).color).toEqual(next.list.shown.map((_, i) => colorOf(next.list, i, 0)));
  });

  it("does not dash the solid lines that shared a style with a linetype that is redefined", () => {
    const { doc, bus, b } = start([lineOf("mine", 0, 0, { linetype: "MINE" }), lineOf("solid", 50, 0)]);
    bus.execute({ type: "put-table-record", table: "linetypes", record: { name: "MINE", pattern: [4, -2] } as never });
    const next = updateStrokeBuffers(b, displayListOf(doc, null, null), { minEntities: 1 })!;
    const flat = flatten(next);
    const table = dashTable(next.styles, 10);
    expect([0, 1].map((k) => table[((flat.data[k * STROKE_WORDS + 7] >> STYLE_SHIFT) & 255) * DASH_WORDS])).toEqual([60, 0]);
  });

  it("sees that a dimension went along with its circle, over a line that has not changed", () => {
    const dim = { id: "d", type: "dimension", kind: "radial", target: "c", defPoints: [{ x: 0, y: 0 }, { x: 5, y: 0 }] } as unknown as Entity;
    const { doc, bus, b } = start([lineOf("far", 1000, 1000), dim, lineOf("under", 500, 500), { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 5 } as Entity]);
    expect(b.stageOf[2]).toBe(0);
    bus.execute({ type: "move-entities", ids: ["c"], dx: 500, dy: 500 });
    expect(updateStrokeBuffers(b, displayListOf(doc, null, null), { minEntities: 1 })!.stageOf[2]).toBe(1);
  });

  it("starts over when the drawing outgrows its frame or shrinks to a corner of it", () => {
    const { doc, bus } = drawing(9, 300);
    bus.execute({ type: "delete-entities", ids: doc.all().filter((e) => e.type === "text" || e.type === "dimension").map((e) => e.id) });
    const a = buildStrokeBuffers(displayListOf(doc, null, null), { minEntities: 1 })!;
    const far = { id: "far", type: "line", a: { x: 0, y: 0 }, b: { x: 1e6, y: 1e6 } } as Entity;
    bus.execute({ type: "add-entity", entity: far });
    const b = updateStrokeBuffers(a, displayListOf(doc, null, null), { minEntities: 1 })!;
    expect(b.frame.extent).toBeGreaterThan(9e5);
    bus.execute({ type: "delete-entities", ids: ["far"] });
    const c = updateStrokeBuffers(b, displayListOf(doc, null, null), { minEntities: 1 })!;
    expect(c.frame.extent).toBeLessThan(2000);
    expect(c.maxScale).toBeCloseTo(a.maxScale, 9);
  });
});

describe("alignLists", () => {
  it("finds every object that kept its place among the others, and nothing else", () => {
    const r = random(4);
    for (let round = 0; round < 40; round++) {
      const prev = Array.from({ length: 300 }, (_, id) => ({ id }));
      let next: { id: number }[] = prev.slice();
      const at = Math.floor(r() * 250), n = 1 + Math.floor(r() * 50);
      if (round % 4 === 0) next.splice(at, n);
      else if (round % 4 === 1) next.splice(at, 0, ...Array.from({ length: n }, () => ({ id: -1 })));
      else if (round % 4 === 2) next = next.map((e, i) => (i >= at && i < at + n ? { ...e } : e));
      else next.unshift(...next.splice(at, n)); // sent to the back
      const from = alignLists(prev, next);
      let last = -1, found = 0;
      from.forEach((j, i) => {
        if (j < 0) return;
        expect(prev[j]).toBe(next[i]);
        expect(j).toBeGreaterThan(last);
        last = j;
        found++;
      });
      const kept = next.filter((e) => prev[e.id] === e).length;
      expect(found).toBeGreaterThanOrEqual(round % 4 === 3 ? kept - Math.max(n, 12) : kept);
    }
    expect([...alignLists([], [{ a: 1 }])]).toEqual([-1]);
  });
});

describe("RangeHeap", () => {
  it("never hands out the same room twice, and has all of it again once everything is given back", () => {
    const r = random(8);
    const heap = new RangeHeap(1000);
    const used = new Uint8Array(1000);
    const held: [number, number][] = [];
    for (let k = 0; k < 3000; k++) {
      if (r() < 0.55) {
        const size = 1 + Math.floor(r() * 90);
        const at = heap.take(size);
        if (at < 0) continue;
        expect(at + size).toBeLessThanOrEqual(1000);
        expect(used.subarray(at, at + size).some((x) => x > 0)).toBe(false);
        used.fill(1, at, at + size);
        held.push([at, size]);
      } else if (held.length) {
        const [at, size] = held.splice(Math.floor(r() * held.length), 1)[0];
        used.fill(0, at, at + size);
        heap.give(at, size);
      }
    }
    for (const [at, size] of held) heap.give(at, size);
    expect(heap.take(1000)).toBe(0);
  });
});

describe("hatches in the buffers", () => {
  const square = (x: number, y: number, s: number) => loopFromPoints([{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]);
  const hatch = (more: object): HatchEntity => ({ id: "h", type: "hatch", style: "normal", loops: [square(0, 0, 100)], paint: { kind: "pattern", name: "ANSI31", scale: 1, angle: 0 }, ...more }) as unknown as HatchEntity;
  const build = (es: Entity[], opts: object = {}) => {
    const doc = new SketchDocument();
    for (const e of es) doc._put(e);
    return buildStrokeBuffers(displayListOf(doc, null, null), { minEntities: 1, ...opts });
  };
  afterEach(() => setHatchFillOffload(null));

  it("have exactly the strokes the canvas draws, with the outline drawn after them in the same stage", () => {
    const h = hatch({});
    const b = build([h, { id: "o", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }])!;
    const flat = flatten(b);
    const ints = new Int32Array(flat.data.buffer);
    const lines: number[][] = [];
    for (let k = 0; k < flat.count; k++) {
      const flags = flat.data[k * STROKE_WORDS + 7];
      if (flat.entity[k] !== 0 || !(flags & FLAG_PATTERN) || k === 0) continue;
      lines.push([0, 1, 2, 3].map((w) => (w % 2 ? b.origin.y : b.origin.x) + ints[k * STROKE_WORDS + w] * b.unit));
    }
    const want = hatchFill(h).segments;
    expect(lines).toHaveLength(want.length / 4);
    lines.flat().forEach((v, i) => expect(v).toBeCloseTo(want[i], 4));
    expect(b.stages).toEqual([{ canvas: [] }]);
    expect(flat.entity[flat.count - 1]).toBe(1);
  });

  it("know inside from outside at every height, holes and curves included, in slices and as a whole", () => {
    const loops = [loopFromCircle({ x: 50, y: 50 }, 50), square(30, 30, 25), loopFromCircle({ x: 42, y: 42 }, 8)];
    for (const style of ["normal", "outer", "ignore"] as const) {
      const h = hatch({ loops, style, paint: { kind: "solid", color: "#ff0000" } });
      const b = build([h])!;
      const flat = flatten(b);
      const ints = new Int32Array(flat.data.buffer), f = new Float32Array(1), bits = new Int32Array(f.buffer);
      const areas = flat.area.flatMap((text, k) => {
        if (!text) return [];
        const [n, , , height, ...ends] = text.split(",").map(Number);
        bits[0] = height;
        expect(flat.part[k]).toBe(HATCH_PART_PAINT);
        expect(ends).toHaveLength(n * 4);
        return [{ whole: f[0] < 0, ends, flags: flat.data[k * STROKE_WORDS + 7], box: [...ints.subarray(k * STROKE_WORDS, k * STROKE_WORDS + 4)] }];
      });
      const whole = areas.filter((a) => a.whole), slices = areas.filter((a) => !a.whole);
      expect(whole).toHaveLength(1);
      expect(slices.length).toBeGreaterThan(8);
      // The slices are stacked without a gap; only the outermost sides are the shape's own.
      slices.forEach((s, k) => {
        if (k > 0) expect(s.box[1]).toBe(slices[k - 1].box[3]);
        expect([!!(s.flags & FLAG_AREA_BOTTOM), !!(s.flags & FLAG_AREA_TOP)]).toEqual([k === 0, k === slices.length - 1]);
      });
      const r = random(6);
      for (let k = 0; k < 2000; k++) {
        const p = { x: r() * 110 - 5, y: r() * 100 };
        const q = [(p.x - b.origin.x) / b.unit, (p.y - b.origin.y) / b.unit];
        const inside = (s: (typeof areas)[number]) => {
          let odd = false;
          for (let e = 0; e < s.ends.length; e += 4) {
            const [ax, ay, bx, by] = s.ends.slice(e, e + 4);
            if (ay > q[1] !== by > q[1] && q[0] < ax + ((bx - ax) * (q[1] - ay)) / (by - ay)) odd = !odd;
          }
          return odd;
        };
        const slice = slices.find((s) => q[1] >= s.box[1] && q[1] < s.box[3])!;
        // Within a chord's height of a curve the two outlines may differ.
        const near = [50, 8].some((radius, i) => Math.abs(Math.hypot(p.x - [50, 42][i], p.y - [50, 42][i]) - radius) < 0.06);
        if (near) continue;
        const truth = hatchContains(h, p);
        expect(inside(slice)).toBe(truth);
        expect(inside(whole[0])).toBe(truth);
        if (truth) expect(q[0] >= slice.box[0] && q[0] <= slice.box[2]).toBe(true);
      }
    }
  });

  it("stay on the canvas where the GPU would show them differently", () => {
    const line: Entity[] = Array.from({ length: 5 }, (_, k) => ({ id: `l${k}`, type: "line", a: { x: 200, y: k }, b: { x: 300, y: k } }));
    const onGpu = (more: object, opts: object = {}) => build([hatch(more), ...line], opts)!.onGpu[0];
    const cross = { kind: "pattern", name: "ANSI37", scale: 1, angle: 0 };
    expect(onGpu({})).toBe(1);
    expect(onGpu({ transparency: 0.5 })).toBe(1);
    expect(onGpu({ paint: cross })).toBe(1);
    // See-through lines that cross would be darker where they do.
    expect(onGpu({ paint: cross, transparency: 0.5 })).toBe(0);
    expect(onGpu({ paint: cross, layer: "K" }, { faded: new Set(["K"]) })).toBe(0);
    expect(onGpu({ boundaryLost: true })).toBe(0);
    expect(onGpu({ paint: { kind: "gradient", name: "LINEAR", colors: ["#fff", "#000"], angle: 0 } })).toBe(0);
    expect(onGpu({ paint: { ...cross, name: "NO SUCH PATTERN" } })).toBe(0);
    expect(onGpu({ loops: [] })).toBe(0);
  });

  it("are the canvas's until a worker has made the pattern, and then the GPU's", async () => {
    let answer: (f: HatchFill) => void = () => {};
    setHatchFillOffload(() => new Promise((r) => (answer = r)), 1);
    const h = hatch({ paint: { kind: "pattern", name: "ANSI31", scale: 0.5, angle: 0 } });
    const doc = new SketchDocument();
    for (const e of [h, ...[1, 2, 3].map((k): Entity => ({ id: `l${k}`, type: "line", a: { x: 0, y: k }, b: { x: 90, y: k } }))]) doc._put(e);
    const list = displayListOf(doc, null, null);
    const waiting: HatchEntity[] = [];
    const before = buildStrokeBuffers(list, { minEntities: 1, waiting })!;
    expect(before.onGpu[0]).toBe(0);
    expect(waiting).toEqual([h]);
    expect(patternArrived(waiting)).toBe(false);
    answer(hatchFill(h));
    await new Promise((r) => setTimeout(r));
    expect(patternArrived(waiting)).toBe(true);
    expect(updateStrokeBuffers(before, list, { minEntities: 1 })!.onGpu[0]).toBe(1);
  });
});
