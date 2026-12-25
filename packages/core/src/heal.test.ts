/**
 * Healing rewrites the user's lines in bulk. A fix that works alone but fights
 * the next one (two gaps on one line, two ends landing on one edge) leaves the
 * drawing worse than it was, with nothing on screen to say so.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { freeEndpointEntityIds } from "./connectivity";
import { SketchDocument } from "./document";
import type { Entity, LineEntity } from "./entities";
import { dist } from "./geometry";
import { DEFAULT_HEAL_OPTIONS, fixAllIssues, fixIssue, issueEntityIds, issueLabel, scanForIssues, type HealIssue, type HealOptions } from "./heal";

const line = (id: string, ax: number, ay: number, bx: number, by: number, extra: Partial<LineEntity> = {}): LineEntity => ({
  id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by }, ...extra,
});

function load(entities: Entity[]) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "batch", commands: entities.map((entity) => ({ type: "add-entity", entity })) });
  return { doc, bus };
}

const opts = (o: Partial<HealOptions> = {}): HealOptions => ({ ...DEFAULT_HEAL_OPTIONS, ...o });
const scan = (doc: SketchDocument, o: Partial<HealOptions> = {}) => scanForIssues(doc, opts(o));
/** Dangling ends have no automatic fix, so they are what may remain. */
const fixable = (issues: HealIssue[]) => issues.filter((i) => i.kind !== "dangling");
const lines = (doc: SketchDocument) => doc.all().filter((e): e is LineEntity => e.type === "line");
const length = (doc: SketchDocument) => lines(doc).reduce((n, l) => n + dist(l.a, l.b), 0);
const snapshot = (doc: SketchDocument) => [...doc.all()].sort((a, b) => a.id.localeCompare(b.id));

/** A 100 x 50 rectangle with a gap at every corner, so every line needs both its ends moved. */
const gappy = () => [line("s", 0.1, 0, 99.9, 0), line("e", 100, 0.1, 100, 49.9), line("n", 99.9, 50, 0.1, 50), line("w", 0, 49.9, 0, 0.1)];

describe("scanForIssues", () => {
  it("puts three ends that nearly meet in one cluster", () => {
    const { doc } = load([line("a", 0, 0, 10, 0), line("b", 10.2, 0, 20, 5), line("c", 10, 0.2, 10, 20)]);
    const near = scan(doc).filter((i) => i.kind === "near-coincident");
    expect(near).toHaveLength(1);
    expect(issueEntityIds(near[0]).sort()).toEqual(["a", "b", "c"]);
  });

  it("tells a lone end from an end that stops just short of another line", () => {
    const { doc } = load([line("base", 0, 0, 100, 0), line("stem", 50, 0.3, 50, 40)]);
    const issues = scan(doc);
    expect(issues.filter((i) => i.kind === "dangling")).toHaveLength(3);
    const [t] = issues.filter((i) => i.kind === "t-junction");
    expect(t).toMatchObject({ danglingEntityId: "stem", danglingWhich: "a", targetEntityId: "base", projected: { x: 50, y: 0 } });
    expect(issues.map(issueLabel)).toContain("T-junction gap");
  });

  it("respects the distance tolerance on both sides of the limit", () => {
    const at = (gap: number) => fixable(scan(load([line("a", 0, 0, 10, 0), line("b", 10 + gap, 0, 20, 5)]).doc, { linearEps: 0.5 })).length;
    expect(at(0.49)).toBe(1);
    expect(at(0.51)).toBe(0);
  });

  it("calls two lines collinear only inside the angle tolerance", () => {
    const at = (deg: number) => {
      const r = (deg * Math.PI) / 180;
      const [i] = fixable(scan(load([line("a", 0, 0, 10, 0), line("b", 10.1, 0, 10.1 + 10 * Math.cos(r), 10 * Math.sin(r))]).doc, { angularEpsDeg: 2 }));
      return i.kind === "near-coincident" && i.collinear;
    };
    expect(at(1.9)).toBe(true);
    expect(at(2.1)).toBe(false);
  });

  it("joins across layers only when asked, and across sheets never", () => {
    const layers = load([line("a", 0, 0, 10, 0, { layer: "A" }), line("b", 10.2, 0, 20, 5, { layer: "B" })]).doc;
    expect(fixable(scan(layers))).toHaveLength(0);
    expect(fixable(scan(layers, { crossLayer: true }))).toHaveLength(1);
    const sheets = load([line("a", 0, 0, 10, 0), { ...line("b", 10.2, 0, 20, 5), space: "Sheet 1" } as Entity]).doc;
    expect(fixable(scan(sheets, { crossLayer: true }))).toHaveLength(0);
  });

  it("leaves a finely stepped curve alone: its corners are closer than the tolerance but already joined", () => {
    const at = (i: number) => ({ x: 2 * Math.cos(((i % 60) * Math.PI) / 30), y: 2 * Math.sin(((i % 60) * Math.PI) / 30) });
    const steps = Array.from({ length: 60 }, (_, i) => line(`s${i}`, at(i).x, at(i).y, at(i + 1).x, at(i + 1).y));
    expect(fixable(scan(load(steps).doc))).toEqual([]);
  });

  it("ignores construction lines without ends", () => {
    expect(scan(load([line("x", 0, 0, 10, 0, { infinite: true })]).doc)).toEqual([]);
  });
});

describe("fixing one issue", () => {
  it("merge moves every end to the shared point", () => {
    const { doc, bus } = load([line("a", 0, 0, 10, 0), line("b", 10.2, 0, 20, 5)]);
    const [issue] = fixable(scan(doc));
    bus.execute({ type: "batch", commands: fixIssue(doc, issue, false) });
    const [a, b] = ["a", "b"].map((id) => doc.get(id) as LineEntity);
    expect(a.b).toEqual(issue.location);
    expect(b.a).toEqual(issue.location);
  });

  it("merge removes a sliver whose two ends are both in the cluster", () => {
    const { doc, bus } = load([line("a", 0, 0, 10, 0), line("sliver", 10.1, 0, 10.3, 0), line("b", 10.4, 0, 20, 5)]);
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), false) });
    expect(doc.get("sliver")).toBeUndefined();
    expect(fixable(scan(doc))).toEqual([]);
  });

  it("join spans the far ends and keeps the line's name and look", () => {
    const style = { name: "Rail", layer: "Steel", color: "#ff0000", linetype: "CENTER", lineweight: 0.5 };
    const { doc, bus } = load([line("a", 0, 0, 10, 0, style), line("b", 10.2, 0, 20, 0, { layer: "Steel" })]);
    bus.execute({ type: "batch", commands: fixIssue(doc, fixable(scan(doc))[0], true) });
    const all = lines(doc);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ ...style, a: { x: 0, y: 0 }, b: { x: 20, y: 0 } });
  });

  it("does not join two lines lying on top of each other, which would erase both", () => {
    const { doc, bus } = load([line("a", 0, 0, 10, 0), line("b", 0.1, 0, 10.1, 0)]);
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), true) });
    expect(length(doc)).toBeCloseTo(20, 0);
  });

  it("a T-junction splits the line it lands on, in the same style", () => {
    const { doc, bus } = load([line("base", 0, 0, 100, 0, { name: "Base", color: "#00ff00" }), line("stem", 50, 0.3, 50, 40)]);
    bus.execute({ type: "batch", commands: fixIssue(doc, fixable(scan(doc))[0], false) });
    expect((doc.get("stem") as LineEntity).a).toEqual({ x: 50, y: 0 });
    const parts = lines(doc).filter((l) => l.id !== "stem");
    expect(parts.map((l) => [l.a.x, l.b.x])).toEqual([[0, 50], [50, 100]]);
    expect(parts.every((l) => l.color === "#00ff00")).toBe(true);
    expect(parts.map((l) => l.name)).toEqual(["Base", undefined]);
  });

  it("has nothing to offer for a dangling end", () => {
    const { doc } = load([line("a", 0, 0, 10, 0)]);
    expect(scan(doc).flatMap((i) => fixIssue(doc, i, true))).toEqual([]);
  });
});

describe("fixAllIssues", () => {
  it("closes a rectangle with a gap at every corner: each line keeps both of its fixes", () => {
    const { doc, bus } = load(gappy());
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), true) });
    expect(scan(doc)).toEqual([]);
    expect(freeEndpointEntityIds(doc).size).toBe(0);
    expect(lines(doc)).toHaveLength(4);
  });

  it("splits one line at several T-junctions without doubling any of it", () => {
    const { doc, bus } = load([line("base", 0, 0, 100, 0), line("t1", 25, 0.2, 25, 9), line("t2", 75, 0.2, 75, 9), line("t3", 50, -0.2, 50, -9)]);
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), false) });
    expect(fixable(scan(doc))).toEqual([]);
    expect(lines(doc).filter((l) => l.a.y === 0 && l.b.y === 0).reduce((n, l) => n + dist(l.a, l.b), 0)).toBeCloseTo(100, 9);
    expect(lines(doc)).toHaveLength(7);
  });

  it("joins a chain of collinear pieces into one line", () => {
    const { doc, bus } = load([line("a", 0, 0, 10, 0), line("b", 10.2, 0, 20, 0), line("c", 20.2, 0, 30, 0)]);
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), true) });
    expect(lines(doc).map((l) => dist(l.a, l.b))).toEqual([30]);
  });

  it("undoes as one step, back to exactly what was there", () => {
    const { doc, bus } = load([...gappy(), line("t", 50, 0.2, 50, 20)]);
    const before = snapshot(doc);
    bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), true) });
    bus.undo();
    expect(snapshot(doc)).toEqual(before);
  });

  it("settles on any drawing: repeating it runs out of work and never eats the drawing", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let round = 0; round < 60; round++) {
      // Ends near the nodes of a coarse grid: gaps, T-junctions and overlaps in every combination.
      const end = () => ({ x: Math.floor(rnd() * 5) * 10 + rnd() * 0.3, y: Math.floor(rnd() * 5) * 10 + rnd() * 0.3 });
      const drawn = Array.from({ length: 12 }, (_, i) => ({ id: `l${i}`, type: "line" as const, a: end(), b: end() })).filter((l) => dist(l.a, l.b) > 5);
      const { doc, bus } = load(drawn);
      const before = length(doc);
      let passes = 0;
      while (fixable(scan(doc)).length > 0) {
        expect(++passes, `round ${round} does not settle`).toBeLessThan(6);
        bus.execute({ type: "batch", commands: fixAllIssues(doc, scan(doc), false) });
      }
      expect(Math.abs(length(doc) - before), `round ${round}`).toBeLessThan(drawn.length * 2);
    }
  });
});
