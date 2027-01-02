/**
 * AG-01: scripts run unattended, so a half-applied script must never reach a
 * file, and what is written must read back as the same geometry.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDxf, type LineEntity } from "@sketchor/core";
import { run } from "./cli";
import { FORMATS } from "./drawing";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "sketchor-cli-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const cli = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(argv, { cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

const line = { id: "l1", type: "line", a: { x: 0, y: 0 }, b: { x: 100, y: 0 } };
const script = (...commands: unknown[]) => writeFile(join(dir, "s.json"), JSON.stringify({ commands }));
const lines = async (file: string) => parseDxf(await readFile(join(dir, file), "utf8")).entities as LineEntity[];

describe("sketchor CLI", () => {
  it("runs a script, then a second one over the DXF it wrote", async () => {
    await script({ type: "add-entity", entity: line });
    expect((await cli("run", "s.json", "--out", "a.dxf")).code).toBe(0);
    await script({ type: "move-entities", ids: ["l1"], dx: 5, dy: 7 });
    const second = await cli("run", "s.json", "--in", "a.dxf", "--out", "b.dxf", "--results");
    expect(second).toMatchObject({ code: 0, out: "step 1 move-entities: ok, 1 entities" });
    const [moved] = await lines("b.dxf");
    expect(moved.a).toEqual({ x: 5, y: 7 });
    expect(moved.b).toEqual({ x: 105, y: 7 });
  });

  it("stops at a failing step, names it, and writes nothing", async () => {
    await script({ type: "add-entity", entity: line }, { type: "explode-everything" });
    const r = await cli("run", "s.json", "--out", "none.dxf");
    expect(r.code).toBe(1);
    expect(r.err).toContain("step 2");
    expect(existsSync(join(dir, "none.dxf"))).toBe(false);
  });

  it("writes a trace with --profile", async () => {
    await script({ type: "add-entity", entity: line });
    expect((await cli("run", "s.json", "--out", "p.dxf", "--profile", "trace.json")).code).toBe(0);
    const trace = JSON.parse(await readFile(join(dir, "trace.json"), "utf8")) as { traceEvents: { name: string }[] };
    expect(trace.traceEvents.map((e) => e.name)).toContain("dxf.write");
  });

  it("writes one file per configuration", async () => {
    await script(
      { type: "add-entity", entity: line },
      { type: "put-param", name: "w", expression: "1" },
      { type: "put-table-record", table: "configurations", record: { name: "small", values: { w: "10" } } },
      { type: "put-table-record", table: "configurations", record: { name: "large/2", values: { w: "20" } } },
    );
    expect((await cli("run", "s.json", "--out", "family.dxf")).code).toBe(0);
    expect((await cli("convert", "family.dxf", "part-{name}.dxf", "--each-configuration")).code).toBe(0);
    expect(existsSync(join(dir, "part-small.dxf"))).toBe(true);
    expect(existsSync(join(dir, "part-large_2.dxf"))).toBe(true);
    expect((await cli("convert", "family.dxf", "x.dxf", "--configuration", "none")).err).toContain("no configuration");
  });

  it("applies sketch code and reports the line of a mistake", async () => {
    await writeFile(join(dir, "ok.sk"), "line L1 from (0, 0) to (10, 0)\n");
    expect((await cli("apply", "ok.sk", "--out", "c.dxf")).code).toBe(0);
    expect((await cli("code", "c.dxf")).out).toContain("line L1 from (0, 0) to (10, 0)");
    await writeFile(join(dir, "bad.sk"), "line L1 from (0, 0) to (10, 0)\nwobble\n");
    const r = await cli("apply", "bad.sk");
    expect(r.code).toBe(1);
    expect(r.err).toContain("line 2");
  });

  it("writes every format, and reads back the ones it can", { timeout: 60_000 }, async () => {
    await script({ type: "add-entity", entity: line });
    await cli("run", "s.json", "--out", "f.dxf");
    for (const format of FORMATS) {
      const name = `out-${format}.${format === "sketchor" ? "json" : format.startsWith("dxf") ? "dxf" : format.startsWith("svg") ? "svg" : format === "code" ? "sk" : format}`;
      expect((await cli("convert", "f.dxf", name, "--format", format)).err).toBe("");
      if (format === "code" || format === "png") continue;
      const info = JSON.parse((await cli("inspect", name, "--json")).out);
      expect(info.entities, format).toBeGreaterThan(0);
      expect(info.bounds.maxX - info.bounds.minX, format).toBeCloseTo(100, 1);
    }
  });

  it("says which sketch it wrote when a format holds only one", async () => {
    await script(
      { type: "add-entity", entity: line },
      { type: "add-sketch", sketch: { name: "Side", id: "s2", order: 0, plane: { on: "xz" } } },
      { type: "add-entity", entity: { ...line, id: "l2", sketch: "s2" } },
    );
    const r = await cli("run", "s.json", "--out", "two.dxf");
    expect([r.code, r.err]).toEqual([0, expect.stringContaining("only Sketch 1 was written")]);
    expect(parseDxf(await readFile(join(dir, "two.dxf"), "utf8")).entities).toHaveLength(1);
    expect((await cli("run", "s.json", "--out", "two.sketchor")).err).toBe("");
  });

  it("fails cleanly on a missing file, an unreadable type and an unknown option", async () => {
    expect((await cli("inspect", "nope.dxf")).code).toBe(1);
    await writeFile(join(dir, "x.zzz"), "hello");
    expect((await cli("inspect", "x.zzz")).err).toContain("cannot read");
    expect((await cli("inspect", "x.zzz", "--wat")).err).toContain("unknown option");
  });
});
