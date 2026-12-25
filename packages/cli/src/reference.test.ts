/**
 * QA-02: the cases under fixtures/reference have values worked out by hand
 * from closed-form geometry, so they catch a measurement that is consistently
 * wrong - which a golden output recorded from the program cannot.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CommandBus, diffToCommands, entityArea, entityLength, inspectDrawing, parseCode, SketchDocument, type Command } from "@sketchor/core";

const root = fileURLToPath(new URL("../../../fixtures/reference", import.meta.url));

interface Expected {
  entities: number;
  bounds: [number, number, number, number];
  area?: Record<string, number>;
  length?: Record<string, number>;
  dof?: number;
}

describe("reference corpus", () => {
  for (const name of readdirSync(root)) {
    it(name, () => {
      const code = parseCode(readFileSync(join(root, name, "recipe.sk"), "utf8"));
      expect(code.errors).toEqual([]);
      const doc = new SketchDocument();
      const bus = new CommandBus(doc);
      bus.execute({ type: "batch", commands: diffToCommands(doc, code.entities, code.params) });
      // What code cannot say (constraints): commands that name entities by their code name.
      const extra = join(root, name, "commands.json");
      if (existsSync(extra)) {
        const ids = new Map(doc.all().map((e) => [e.name, e.id]));
        const commands = JSON.parse(readFileSync(extra, "utf8").replace(/"@([^"]+)"/g, (_, n: string) => JSON.stringify(ids.get(n)))) as Command[];
        bus.execute({ type: "batch", commands });
      }
      const want = JSON.parse(readFileSync(join(root, name, "expected.json"), "utf8")) as Expected;
      const got = inspectDrawing(doc);
      expect(got.entities).toBe(want.entities);
      if (want.dof !== undefined) expect(got.solve).toMatchObject({ dof: want.dof, conflicts: [] });
      const b = got.bounds!;
      [b.minX, b.minY, b.maxX, b.maxY].forEach((v, i) => expect(v).toBeCloseTo(want.bounds[i], 6));
      const named = (n: string) => doc.all().find((e) => e.name === n)!;
      for (const [n, area] of Object.entries(want.area ?? {})) expect(entityArea(named(n))).toBeCloseTo(area, 6);
      for (const [n, length] of Object.entries(want.length ?? {})) expect(entityLength(named(n))).toBeCloseTo(length, 6);
    });
  }
});
