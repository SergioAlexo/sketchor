import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { parseDxf } from "./dxf";
import { readSortents } from "./dxfDrawOrder";
import { entitiesToDxf2018 } from "./dxfw";
import type { Entity, HatchEntity } from "./entities";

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

describe("handle references after ids are restored", () => {
  it("an associative hatch still names its boundary after a Sketchor DXF round trip", () => {
    const circle: Entity = { id: "c1", type: "circle", center: { x: 0, y: 0 }, radius: 10 };
    const hatch = { id: "h1", type: "hatch", loops: [{ outer: true, edges: [{ type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI * 2 }] }], paint: { kind: "solid", color: "#ff0000" }, style: "normal", associative: true, sources: ["c1"] } as unknown as Entity;
    const back = parseDxf(entitiesToDxf2018([circle, hatch])).entities.find((e): e is HatchEntity => e.type === "hatch")!;
    expect(back.sources).toEqual(["c1"]);
  });
});
