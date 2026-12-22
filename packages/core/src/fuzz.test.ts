/**
 * QA-03: seeded random drawings and edit sequences. Hand-written cases cover
 * the shapes someone thought of; these cover the ones nobody did - undo that
 * does not restore, a geometry operation that throws or returns NaN. A failure
 * names its seed, so it replays exactly.
 */
import { describe, expect, it } from "vitest";
import { validateCommand } from "./commandCatalogue";
import { CommandBus, type Command } from "./commands";
import type { Constraint } from "./constraints";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import type { Entity } from "./entities";
import { filletLines } from "./fillet";
import { filletCurves } from "./filletCurves";
import { extendTo, splitAt, trimAt } from "./intersect";
import { offsetEntity } from "./offset";
import { kindBounds } from "./kinds/registry";
import { analyseSketch, fixFindings } from "./sketchAnalysis";

/** mulberry32: small, seeded, good enough to shuffle shapes. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(list: readonly T[]): T => list[int(list.length)] };
}
type Rng = ReturnType<typeof random>;

// A coarse grid makes the awkward cases common: shared ends, tangencies, zero lengths, collinear overlaps.
const coord = (r: Rng) => (r.int(9) - 4) * 10;
const point = (r: Rng) => ({ x: coord(r), y: coord(r) });
const radius = (r: Rng) => (1 + r.int(3)) * 10;
const angle = (r: Rng) => (r.int(8) * Math.PI) / 4;

function entity(r: Rng, id: string): Entity {
  switch (r.int(4)) {
    case 0:
      return { id, type: "line", a: point(r), b: point(r) };
    case 1:
      return { id, type: "circle", center: point(r), radius: radius(r) };
    case 2:
      return { id, type: "arc", center: point(r), radius: radius(r), startAngle: angle(r), endAngle: angle(r), ccw: r.next() < 0.5 };
    default:
      return {
        id,
        type: "polyline",
        points: Array.from({ length: 2 + r.int(4) }, () => point(r)),
        closed: r.next() < 0.5,
        ...(r.next() < 0.3 ? { bulges: [1, -0.5] } : {}),
      };
  }
}

const finite = (value: unknown): boolean =>
  typeof value === "number" ? Number.isFinite(value) : value && typeof value === "object" ? Object.values(value).every(finite) : true;

/** Order-insensitive, since undoing a delete re-inserts at the end. */
const snapshot = (doc: SketchDocument) =>
  JSON.stringify({
    entities: doc.all().slice().sort((a, b) => a.id.localeCompare(b.id)),
    constraints: doc.constraints().slice().sort((a, b) => a.id.localeCompare(b.id)),
    groups: doc.groups().slice().sort((a, b) => a.id.localeCompare(b.id)),
  });

function randomCommand(r: Rng, doc: SketchDocument, step: number): Command {
  const all = doc.all();
  const some = () => [...new Set(Array.from({ length: 1 + r.int(3) }, () => r.pick(all).id))];
  if (all.length === 0) return { type: "add-entity", entity: entity(r, `e${step}`) };
  switch (r.int(10)) {
    case 8:
    case 9: {
      const a = r.pick(all).id;
      const b = r.pick(all).id;
      const id = `k${step}`;
      const end = (entityId: string) => ({ entityId, point: r.pick(["a", "b"] as const) });
      return {
        type: "add-constraint",
        constraint: r.pick([
          { id, type: "horizontal", entityId: a },
          { id, type: "vertical", entityId: a },
          { id, type: "parallel", a, b },
          { id, type: "perpendicular", a, b },
          { id, type: "tangent", a, b },
          { id, type: "equal", a, b },
          { id, type: "concentric", a, b },
          { id, type: "collinear", a, b },
          { id, type: "coincident", a: end(a), b: end(b) },
          { id, type: "distance", a: end(a), b: end(b), value: radius(r) },
          { id, type: "radius", entityId: a, value: radius(r) },
          { id, type: "angle", a, b, value: angle(r) },
          { id, type: "fix", entityId: a },
        ] satisfies Constraint[]),
      };
    }
    case 0:
      return { type: "add-entity", entity: entity(r, `e${step}`) };
    case 1:
      return { type: "delete-entities", ids: some() };
    case 2:
      return { type: "move-entities", ids: some(), dx: coord(r), dy: coord(r) };
    case 3:
      return { type: "transform-entities", ids: some(), pivot: point(r), rotation: angle(r), scale: r.pick([0.5, 1, 2]) };
    case 4:
      return { type: "update-entity", entity: entity(r, r.pick(all).id) };
    case 5:
      return { type: "group-entities", groupId: `g${step}`, ids: some() };
    case 6: {
      const fix = fixFindings(analyseSketch(all, doc.constraints(), { tolerance: 0.5 }));
      return { type: "batch", commands: fix.slice(0, 3) };
    }
    default:
      return { type: "batch", commands: [{ type: "add-entity", entity: entity(r, `e${step}a`) }, { type: "add-entity", entity: entity(r, `e${step}b`) }] };
  }
}

const SEEDS = Array.from({ length: 150 }, (_, i) => i + 1);

describe("random edit sequences", () => {
  // Fewer seeds here: every step with constraints runs the solver.
  it("undo back to the start and redo back to the end, exactly", { timeout: 60_000 }, () => {
    for (const seed of SEEDS.slice(0, 40)) {
      const r = random(seed);
      const doc = new SketchDocument();
      const bus = new CommandBus(doc);
      const states = [snapshot(doc)];
      for (let step = 0; step < 25; step++) {
        const command = randomCommand(r, doc, step);
        expect(validateCommand(command), `seed ${seed} step ${step}`).toBeNull();
        bus.execute(command);
        if (snapshot(doc) !== states[states.length - 1]) states.push(snapshot(doc));
      }
      expect(doc.all().every(finite), `seed ${seed}: non-finite geometry`).toBe(true);
      const end = snapshot(doc);
      let undone = 0;
      while (bus.canUndo && undone++ < 100) bus.undo();
      expect(snapshot(doc), `seed ${seed}: undo`).toBe(states[0]);
      while (bus.canRedo && undone-- > -100) bus.redo();
      expect(snapshot(doc), `seed ${seed}: redo`).toBe(end);
    }
  });

  it("survive being saved: the native format exactly, DXF with every entity", () => {
    for (const seed of SEEDS) {
      const r = random(seed);
      const entities = Array.from({ length: 12 }, (_, i) => entity(r, `e${i}`));
      const doc = new SketchDocument();
      new CommandBus(doc).execute({ type: "batch", commands: entities.map((e) => ({ type: "add-entity", entity: e })) });
      expect(snapshot(SketchDocument.fromJSON(JSON.parse(JSON.stringify(doc.toJSON())))), `seed ${seed}`).toBe(snapshot(doc));
      // Zero-length and one-point shapes are legitimately dropped by DXF readers.
      const solid = entities.filter((e) => {
        const b = kindBounds(e);
        return b && (b.maxX - b.minX > 0 || b.maxY - b.minY > 0);
      });
      const back = parseDxf(entitiesToDxf2018(solid, {})).entities;
      expect(back.length, `seed ${seed}`).toBe(solid.length);
    }
  });
});

describe("random geometry operations", () => {
  it("never throw and never produce non-finite coordinates", () => {
    for (const seed of SEEDS) {
      const r = random(seed * 7919);
      const entities = Array.from({ length: 8 }, (_, i) => entity(r, `e${i}`));
      for (let k = 0; k < 20; k++) {
        const target = r.pick(entities);
        const other = r.pick(entities);
        const p = point(r);
        const ops: [string, () => unknown][] = [
          ["trim", () => trimAt(target, entities, p)],
          ["split", () => splitAt(target, p)],
          ["extend", () => extendTo(target, entities, p)],
          ["offset", () => offsetEntity(target, r.pick([-25, -10, 5, 10, 40]), p)],
          ["fillet lines", () => (target.type === "line" && other.type === "line" && target !== other ? filletLines(target, other, radius(r), p, point(r)) : null)],
          ["fillet curves", () => (target !== other ? filletCurves(target, other, radius(r), p, point(r)) : null)],
        ];
        for (const [name, run] of ops) {
          let out: unknown;
          expect(() => (out = run()), `seed ${seed} ${name} ${JSON.stringify(target)}`).not.toThrow();
          expect(finite(out), `seed ${seed} ${name} ${JSON.stringify(target)} ${JSON.stringify(p)} -> ${JSON.stringify(out)}`).toBe(true);
        }
      }
    }
  });
});
