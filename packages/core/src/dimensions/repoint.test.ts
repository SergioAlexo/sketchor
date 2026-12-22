/**
 * SK-04: an associative dimension that loses its reference after a trim, split,
 * join or explode keeps showing its old number while the geometry moves away
 * under it - so where each reference goes is pinned here.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { ArcEntity, CircleEntity, DimensionEntity, LineEntity } from "../entities";
import { explodeCommands, joinCommands } from "../joinExplode";
import { repointDimensions, withRepointedDimensions } from "./repoint";

const line = (id: string, ax: number, ay: number, bx: number, by: number): LineEntity => ({ id, type: "line", a: { x: ax, y: ay }, b: { x: bx, y: by } });

const dim = (over: Partial<DimensionEntity> = {}): DimensionEntity => ({
  id: "d",
  type: "dimension",
  kind: "aligned",
  defPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 50, y: 20 }],
  refs: [{ entityId: "l", point: "a" }, { entityId: "l", point: "b" }, null],
  driving: false,
  ...over,
});

describe("repointDimensions", () => {
  it("follows each end to the piece of a split line that still has it", () => {
    const [d] = repointDimensions([line("l", 0, 0, 100, 0)], [line("p", 0, 0, 40, 0), line("q", 40, 0, 100, 0)], [dim()]);
    expect(d.refs).toEqual([{ entityId: "p", point: "a" }, { entityId: "q", point: "b" }, null]);
  });

  it("frees a trimmed-away end where it was, and a driving dimension becomes a reference", () => {
    const stale = dim({ driving: true, value: 100, defPoints: [{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 50, y: 20 }] });
    const [d] = repointDimensions([line("l", 0, 0, 100, 0)], [line("p", 0, 0, 40, 0)], [stale]);
    expect(d.refs).toEqual([{ entityId: "p", point: "a" }, null, null]);
    expect(d.defPoints[1]).toEqual({ x: 100, y: 0 });
    expect(d.driving).toBe(false);
    expect(d.value).toBeUndefined();
  });

  it("leaves dimensions on untouched geometry alone", () => {
    expect(repointDimensions([line("other", 0, 0, 1, 1)], [], [dim()])).toEqual([]);
  });

  it("moves a radius dimension onto the arc that reaches toward it", () => {
    const circle: CircleEntity = { id: "c", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
    const arc = (id: string, startAngle: number, endAngle: number): ArcEntity => ({ id, type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle, endAngle, ccw: true });
    const radial = dim({ kind: "radial", refs: undefined, target: "c", defPoints: [{ x: 0, y: 0 }, { x: 0, y: -10 }], driving: true, value: 10 });
    const [d] = repointDimensions([circle], [arc("top", 0, Math.PI), arc("bottom", Math.PI, 0)], [radial]);
    expect(d.target).toBe("bottom");
    expect(d.driving).toBe(true);
  });

  it("keeps both lines of an angle dimension after one is trimmed", () => {
    const angle = dim({
      kind: "angular2l",
      refs: undefined,
      targets: ["l", "m"],
      defPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 100 }, { x: 30, y: 30 }],
    });
    const [d] = repointDimensions([line("l", 0, 0, 100, 0)], [line("p", 0, 0, 60, 0)], [angle]);
    expect(d.targets).toEqual(["p", "m"]);
  });
});

describe("withRepointedDimensions", () => {
  it("survives join then explode, each in one undo step", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "add-entity", entity: line("l", 0, 0, 100, 0) });
    bus.execute({ type: "add-entity", entity: line("m", 100, 0, 100, 50) });
    bus.execute({ type: "add-entity", entity: dim() });
    const refs = () => (doc.get("d") as DimensionEntity).refs!;
    const run = (commands: ReturnType<typeof joinCommands>) => bus.execute({ type: "batch", commands: withRepointedDimensions(doc, commands) });

    run(joinCommands([doc.get("l")!, doc.get("m")!]));
    for (const ref of refs().slice(0, 2)) expect(doc.get(ref!.entityId)?.type).toBe("polyline");

    run(explodeCommands(doc.all().filter((e) => e.type === "polyline")));
    for (const ref of refs().slice(0, 2)) expect(doc.get(ref!.entityId)?.type).toBe("line");

    bus.undo();
    bus.undo();
    expect(refs()).toEqual(dim().refs);
  });
});
