import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { parseDxf } from "./dxf";
import { readSortents } from "./dxfDrawOrder";
import { entitiesToDxf2018 } from "./dxfw";
import type { Entity, HatchEntity } from "./entities";
import { evaluateInsert } from "./blocks/evaluate";
import { newLayout } from "./layouts/types";

/**
 * H-08: a drawing arranged with DRAWORDER in AutoCAD (a wipe-style solid hatch behind its outline, say) must open
 * painted the same way; and handle references must keep pointing at the entity after its saved id is restored.
 */
const g = (...pairs: (string | number)[]) => pairs.join("\n") + "\n";
const lineAt = (handle: string, y: number) => g(0, "LINE", 5, handle, 100, "AcDbEntity", 8, 0, 100, "AcDbLine", 10, 0, 20, y, 11, 10, 21, y);
const file = (entities: string, objects = "") =>
  g(0, "SECTION", 2, "ENTITIES") + entities + g(0, "ENDSEC", 0, "SECTION", 2, "OBJECTS") + objects + g(0, "ENDSEC", 0, "EOF");
const table = (...pairs: [string, string][]) =>
  g(0, "SORTENTSTABLE", 5, "F0", 330, "C", 100, "AcDbSortentsTable", 330, "1F") + pairs.map(([entity, sort]) => g(331, entity, 5, sort)).join("");
const ys = (text: string) => parseDxf(text).entities.map((e) => (e.type === "line" ? e.a.y : null));

describe("SORTENTSTABLE", () => {
  const three = lineAt("A1", 1) + lineAt("A2", 2) + lineAt("A3", 3);

  it("puts entities in the table's order, unlisted ones by their own handle", () => {
    expect(ys(file(three))).toEqual([1, 2, 3]);
    // A1 sorts after everything, A3 before A2.
    expect(ys(file(three, table(["A1", "FF"], ["A3", "1"])))).toEqual([3, 2, 1]);
    const spaced = lineAt("A10", 1) + lineAt("A20", 2) + lineAt("A30", 3);
    expect(ys(file(spaced, table(["A10", "A25"])))).toEqual([2, 1, 3]);
  });

  it("ignores a table for other entities and a damaged one", () => {
    expect(ys(file(three, table(["B1", "1"])))).toEqual([1, 2, 3]);
    expect(ys(file(three, g(0, "SORTENTSTABLE", 5, "F0", 331, "A3", 5, "1")))).toEqual([1, 2, 3]);
    expect(ys(file(three, table(["A3", "zz"])))).toEqual([1, 2, 3]);
    expect(readSortents([{ type: "SORTENTSTABLE", pairs: [{ code: 100, value: "AcDbSortentsTable" }, { code: 331, value: "A1" }] }]).size).toBe(0);
  });

  it("compares handles as numbers, not text", () => {
    expect(ys(file(lineAt("9", 1) + lineAt("10", 2), table(["9", "9"])))).toEqual([1, 2]);
  });
});

describe("writing SORTENTSTABLE", () => {
  const at = (id: string, y: number, drawOrder?: number): Entity => ({ id, type: "line", a: { x: 0, y }, b: { x: 10, y }, ...(drawOrder ? { drawOrder } : {}) });
  const arranged = [at("a", 1, 5), at("b", 2), at("c", 3, -2.5)];
  const order = (list: readonly Entity[]) => list.map((e) => [e.id, e.drawOrder ?? 0]);

  it("model space, sheets and blocks each get a table when somebody arranged them, and the exact numbers come back", () => {
    const block = { name: "B", basePoint: { x: 0, y: 0 }, entities: arranged, attributeDefs: [], explodable: true, scaleUniformly: false };
    const layouts = ["One", "Two"].map((name) => ({ layout: newLayout(name), entities: arranged.map((e) => ({ ...e, id: name + e.id, space: name }) as Entity) }));
    const text = entitiesToDxf2018(arranged, { blocks: [block], layouts });
    expect(text.match(/\n0\nSORTENTSTABLE\n/g)).toHaveLength(4);
    expect(text.match(/ACAD_XDICTIONARY/g)).toHaveLength(4);
    const r = parseDxf(text);
    const want = [["c", -2.5], ["b", 0], ["a", 5]];
    expect(order(r.entities)).toEqual(want);
    expect(order(r.blocks[0].entities)).toEqual(want);
    for (const name of ["One", "Two"]) expect(order(r.paperEntities.filter((e) => e.id.startsWith(name)))).toEqual(want.map(([id, n]) => [name + id, n]));
    // Without Sketchor's own data the order still stands.
    expect(ys(text.replace(/1001\nSKETCHOR\n(1000\n.*\n)+/g, ""))).toEqual([3, 2, 1]);
  });

  it("an unarranged drawing carries none", () => {
    expect(entitiesToDxf2018([at("a", 1), at("b", 2)])).not.toContain("SORTENTSTABLE");
  });

  it("another program's later rearrangement wins over the stored numbers", () => {
    const text = entitiesToDxf2018(arranged);
    const handles = [...text.matchAll(/331\n(\w+)\n5\n\w+/g)].map((m) => m[1]);
    const swapped = text.replace(`331\n${handles[0]}\n5\n${handles[0]}\n`, `331\n${handles[0]}\n5\nFFFF\n`);
    expect(order(parseDxf(swapped).entities)).toEqual([["b", 0], ["a", 0], ["c", 0]]);
  });

  it("a block's contents draw in the arranged order wherever it is placed", () => {
    const host = { getRecord: () => ({ name: "B", basePoint: { x: 0, y: 0 }, entities: arranged, attributeDefs: [], explodable: true, scaleUniformly: false }), tablesRevision: 0 };
    const placed = evaluateInsert(host as never, { id: "i", type: "insert", block: "B", insert: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: {} });
    expect(placed.map((e) => e.id)).toEqual(["i:0:c", "i:0:b", "i:0:a"]);
  });
});

describe("handle references after ids are restored", () => {
  it("an associative hatch still names its boundary after a Sketchor DXF round trip", () => {
    const circle: Entity = { id: "c1", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
    const hatch = { id: "h1", type: "hatch", loops: [{ outer: true, edges: [{ type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI * 2 }] }], paint: { kind: "solid", color: "#ff0000" }, style: "normal", associative: true, sources: ["c1"] } as unknown as Entity;
    const back = parseDxf(entitiesToDxf2018([circle, hatch])).entities.find((e): e is HatchEntity => e.type === "hatch")!;
    expect(back.sources).toEqual(["c1"]);
  });
});
