/**
 * View mode has one gesture for measuring: a tap. If these rules slip, a tap
 * answers with the wrong object's size, or a distance starts from the wrong
 * point - and the user reads a wrong number off a drawing they trust.
 */
import { describe, expect, it } from "vitest";
import { CommandBus, SketchDocument, withBlocks, type Entity } from "@sketchor/core";
import { awaitingSecondPoint, measureAt, nextDistance } from "./tapMeasure";

const line = (id: string, y: number, len: number, layer?: string): Entity => ({ id, type: "line", name: id, a: { x: 0, y }, b: { x: len, y }, ...(layer ? { layer } : {}) }) as Entity;

describe("two-tap distance", () => {
  it("starts, finishes, then starts over", () => {
    const first = nextDistance(null, { x: 1, y: 1 });
    expect(awaitingSecondPoint(first)).toBe(true);
    const second = nextDistance(first, { x: 4, y: 5 });
    expect(second).toEqual({ kind: "distance", a: { x: 1, y: 1 }, b: { x: 4, y: 5 } });
    expect(awaitingSecondPoint(second)).toBe(false);
    expect(nextDistance(second, { x: 9, y: 9 })).toEqual({ kind: "distance", a: { x: 9, y: 9 }, b: { x: 9, y: 9 } });
  });

  it("does not take an object's size for a first point", () => {
    expect(awaitingSecondPoint({ kind: "length", ids: ["a"], total: 5 })).toBe(false);
    expect(awaitingSecondPoint(null)).toBe(false);
  });
});

describe("measureAt", () => {
  it("takes the nearest of two lines, whatever their order", () => {
    const near = line("near", 1, 30);
    const far = line("far", 4, 50);
    for (const shapes of [[near, far], [far, near]]) expect(measureAt(shapes, { x: 10, y: 0 }, 5)).toMatchObject({ kind: "length", ids: ["near"], total: 30 });
  });

  it("measures nothing out of reach", () => {
    expect(measureAt([line("a", 10, 30)], { x: 10, y: 0 }, 5)).toBeNull();
    expect(measureAt([], { x: 0, y: 0 }, 5)).toBeNull();
  });

  it("looks past text, which has no size to give, to the line beside it", () => {
    const text = { id: "t", type: "text", name: "t", at: { x: 8, y: -1 }, text: "WWWW", height: 3, rotation: 0 } as Entity;
    expect(measureAt([text, line("a", 3, 30)], { x: 10, y: 0 }, 5)).toMatchObject({ ids: ["a"] });
  });

  it("answers for the piece of a block that was tapped, placed and scaled, and skips hidden layers inside it", () => {
    const doc = new SketchDocument();
    new CommandBus(doc).execute({ type: "put-table-record", table: "blocks", record: { name: "B", basePoint: { x: 0, y: 0 }, attributeDefs: [], entities: [line("in", 0, 10, "cut"), { id: "c", type: "circle", name: "c", center: { x: 50, y: 0 }, radius: 5 }] } as never });
    const insert = { id: "i", type: "insert", name: "i", block: "B", insert: { x: 100, y: 0 }, scale: { x: 2, y: 2 }, rotation: 0 } as Entity;
    withBlocks(doc, () => {
      const m = measureAt([insert], { x: 110, y: 1 }, 5);
      expect(m).toMatchObject({ kind: "length", total: 20 });
      expect(m?.kind === "length" && m.shape?.type).toBe("line");
      expect(measureAt([insert], { x: 210, y: 0 }, 5)).toMatchObject({ kind: "radius", radius: 10 });
      expect(measureAt([insert], { x: 110, y: 1 }, 5, new Set(["cut"]))).toBeNull();
    });
  });
});
