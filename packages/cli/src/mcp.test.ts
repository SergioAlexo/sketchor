/**
 * AG-02: an agent works unsupervised, so a rejected call must change nothing
 * and no path may lead outside the folders the user allowed.
 */
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDxf } from "@sketchor/core";
import { serveMcp } from "./mcp";

let root: string;
let allowed: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "sketchor-mcp-"));
  allowed = join(root, "work");
  await mkdir(allowed);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Runs a whole session over real streams and returns the responses by id. */
async function session(calls: [string, object?][]) {
  const input = new PassThrough();
  const output = new PassThrough();
  let out = "";
  output.on("data", (d) => (out += d));
  const done = serveMcp(input, output, [allowed]);
  calls.forEach(([name, args], i) => input.write(`${JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/call", params: { name, arguments: args } })}\n`));
  input.end();
  await done;
  return out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l).result as { content: { text: string }[]; isError?: boolean });
}

const line = (id: string, x: number, y: number, x2: number, y2: number) => ({ id, type: "line", a: { x, y }, b: { x: x2, y: y2 } });

describe("MCP server", () => {
  it("draws a constrained bracket and saves a DXF that reads back", async () => {
    const r = await session([
      ["batch", { commands: [{ type: "add-entity", entity: line("a", 0, 0, 40, 1) }, { type: "add-entity", entity: line("b", 40, 1, 40, 30) }] }],
      ["execute", { command: { type: "add-constraint", constraint: { id: "h", type: "horizontal", entityId: "a" } } }],
      ["save", { path: "out/bracket.dxf" }],
    ]);
    expect(r.map((x) => x.isError)).toEqual([undefined, undefined, undefined]);
    const back = parseDxf(await readFile(join(allowed, "out", "bracket.dxf"), "utf8"));
    const a = back.entities.find((e) => e.id === "a") as ReturnType<typeof line>;
    expect(a.a.y).toBeCloseTo(a.b.y, 5);
    expect(back.constraints).toHaveLength(1);
  });

  it("changes nothing when one command of a batch is bad, or on a dry run", async () => {
    const add = { type: "add-entity", entity: line("a", 0, 0, 1, 1) };
    const r = await session([
      ["batch", { commands: [add, { type: "add-entity", entity: { id: "z", type: "line" } }] }],
      ["batch", { commands: [add], dry_run: true }],
      ["inspect"],
    ]);
    expect(r[0].isError).toBe(true);
    expect(r[0].content[0].text).toContain("command 2");
    expect(JSON.parse(r[1].content[0].text).entities).toBe(1);
    expect(JSON.parse(r[2].content[0].text).entities).toBe(0);
  });

  it("refuses paths outside the allowed folder", async () => {
    const r = await session([["save", { path: "../escape.dxf" }], ["save", { path: join(root, "abs.dxf") }], ["open", { path: "../../x.dxf" }]]);
    for (const x of r) {
      expect(x.isError).toBe(true);
      expect(x.content[0].text).toContain("outside the allowed folders");
    }
  });

  it("applies sketch code and reports a bad line", async () => {
    const r = await session([["apply_code", { code: "line L1 from (0, 0) to (5, 0)" }], ["apply_code", { code: "nonsense" }], ["get_code"], ["undo"]]);
    expect(r[1].isError).toBe(true);
    expect(r[2].content[0].text).toContain("line L1 from (0, 0) to (5, 0)");
    expect(JSON.parse(r[3].content[0].text).entities).toBe(0);
  });
});
