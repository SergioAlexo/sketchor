/**
 * Why this matters: dropping a library part into a drawing must bring along
 * the blocks it nests (or it renders as markers) and must never overwrite a
 * block the user already edited in this drawing unless they ask to redefine.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { LineEntity } from "../entities";
import { blockFromEntities, blockPreviewEntities, filterLibrary, instanceCounts, libraryEntry, libraryTags, parseTags, planLibraryImport, sanitizeBlockName } from "./library";
import { makeInsert } from "./ops";

const line = (id: string, len: number): LineEntity => ({ id, type: "line", a: { x: 0, y: 0 }, b: { x: len, y: 0 } });

function drawingWithNested() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "put-table-record", table: "blocks", record: blockFromEntities("INNER", [line("a", 5)]) });
  bus.execute({ type: "put-table-record", table: "blocks", record: blockFromEntities("OUTER", [makeInsert("n", "INNER", { x: 1, y: 0 })]) });
  bus.execute({ type: "add-entity", entity: makeInsert("i1", "OUTER", { x: 0, y: 0 }) });
  bus.execute({ type: "add-entity", entity: makeInsert("i2", "OUTER", { x: 9, y: 0 }) });
  return { doc, bus };
}

describe("block library", () => {
  it("counts top-level instances per block", () => {
    const { doc } = drawingWithNested();
    expect(instanceCounts(doc).get("OUTER")).toBe(2);
    expect(instanceCounts(doc).get("INNER")).toBeUndefined();
  });

  it("an entry carries nested blocks and imports into an empty drawing", () => {
    const { doc } = drawingWithNested();
    const entry = libraryEntry(doc, "OUTER")!;
    expect(entry.deps.map((d) => d.name)).toEqual(["INNER"]);
    const target = new SketchDocument();
    const tbus = new CommandBus(target);
    for (const c of planLibraryImport(target, entry)) tbus.execute(c);
    expect(target.hasRecord("blocks", "INNER") && target.hasRecord("blocks", "OUTER")).toBe(true);
    expect(blockPreviewEntities(target, "OUTER")).toHaveLength(1);
    expect(libraryEntry(doc, "NOPE")).toBeNull();
  });

  it("importing again leaves local edits alone, redefine replaces them", () => {
    const { doc, bus } = drawingWithNested();
    const entry = libraryEntry(doc, "INNER")!;
    bus.execute({ type: "update-block", name: "INNER", changes: { entities: [line("a", 50)] } });
    expect(planLibraryImport(doc, entry)).toEqual([]);
    const redefine = planLibraryImport(doc, entry, true);
    expect(redefine).toHaveLength(1);
    bus.execute(redefine[0]);
    expect((doc.getRecord("blocks", "INNER") as unknown as { entities: LineEntity[] }).entities[0].b.x).toBe(5);
  });

  it("makes safe block names from file names", () => {
    expect(sanitizeBlockName("Door 36in.dxf")).toBe("Door_36in");
    expect(sanitizeBlockName("   ")).toBe("BLOCK");
    expect(sanitizeBlockName("a/b:c*d")).toBe("abcd");
  });
});

// B-06 tags: a library of a few hundred favourites is only usable if the
// user's own labels find them; a duplicate tag in another case or a stray
// empty one would split the filter list.
describe("library tags", () => {
  const entry = (name: string, tags?: string[], description?: string) => ({ def: { ...blockFromEntities(name, []), ...(description ? { description } : {}) }, deps: [], ...(tags ? { tags } : {}) });

  it("parses typed tags: trimmed, de-duplicated in any case, no empties, capped", () => {
    expect(parseTags(" M8 , bolt;;  Bolt , hex   head ,")).toEqual(["M8", "bolt", "hex head"]);
    expect(parseTags("")).toEqual([]);
    expect(parseTags(Array.from({ length: 30 }, (_, i) => `t${i}`).join(","))).toHaveLength(20);
    expect(parseTags("x".repeat(80))[0]).toHaveLength(40);
  });

  it("lists tags by use and filters by tag and by search over name, description and tags", () => {
    const lib = [entry("BOLT_M8", ["M8", "fastener"]), entry("NUT_M8", ["m8", "Fastener"], "hex nut"), entry("DOOR", ["arch"])];
    expect(libraryTags(lib)).toEqual([{ tag: "fastener", count: 2 }, { tag: "M8", count: 2 }, { tag: "arch", count: 1 }]);
    expect(filterLibrary(lib, "", "FASTENER").map((e) => e.def.name)).toEqual(["BOLT_M8", "NUT_M8"]);
    expect(filterLibrary(lib, "hex").map((e) => e.def.name)).toEqual(["NUT_M8"]);
    expect(filterLibrary(lib, "arc").map((e) => e.def.name)).toEqual(["DOOR"]);
    expect(filterLibrary(lib, "m8", "arch")).toEqual([]);
    expect(filterLibrary(lib, "  ")).toHaveLength(3);
  });
});
