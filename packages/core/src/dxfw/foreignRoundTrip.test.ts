import { describe, expect, it } from "vitest";
import { entitiesToDxf2018 } from "./index";
import { parseDxf } from "../dxf";

/**
 * X-09: opening and re-saving a colleague's DXF must not silently delete the
 * objects Sketchor can't model (PROXY, 3DSOLID, ...). If this regresses, a
 * save-over of a shared drawing destroys other people's data.
 */

const pairs = (...p: (string | number)[]) => p.join("\n") + "\n";

const SOURCE =
  pairs("0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", 4, "0", "ENDSEC") +
  pairs("0", "SECTION", "2", "CLASSES", "0", "CLASS", "1", "ACAD_PROXY_ENTITY", "2", "AcDbProxyEntity", "3", "ObjectDBX Classes", "90", 127, "0", "ENDSEC") +
  pairs("0", "SECTION", "2", "ENTITIES") +
  pairs("0", "LINE", "5", "1A", "8", "Walls", "10", 0, "20", 0, "11", 10, "21", 0) +
  pairs("0", "ACAD_PROXY_ENTITY", "5", "1B", "330", "1F", "100", "AcDbEntity", "8", "Walls", "102", "{ACAD_REACTORS", "330", "77", "102", "}", "100", "AcDbProxyEntity", "90", 499, "310", "DEADBEEF", "340", "99", "10", 1.5, "20", 2.5) +
  pairs("0", "3DSOLID", "5", "1C", "8", "Solids", "100", "AcDb3dSolid", "1", "ACIS DATA 12 34") +
  pairs("0", "ENDSEC", "0", "EOF");

describe("X-03 sweep findings", () => {
  const wrap = (body: string) => pairs("0", "SECTION", "2", "ENTITIES") + body + pairs("0", "ENDSEC", "0", "EOF");

  it("SOLID imports as a closed outline in DXF corner order (1,2,4,3)", () => {
    const r = parseDxf(wrap(pairs("0", "SOLID", "8", "0", "10", 0, "20", 0, "11", 10, "21", 0, "12", 0, "22", 5, "13", 10, "23", 5)));
    const e = r.entities[0];
    expect(e.type === "polyline" && e.closed && e.points).toEqual([
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 0, y: 5 },
    ]);
    expect(r.report.skipped).toEqual([]);
  });

  it("a misaligned (corrupt) file's garbage record names are not preserved as foreign data", () => {
    const r = parseDxf(wrap(pairs("0", "`10", "8", "0") + pairs("0", "OLE2FRAME", "8", "0", "90", 1)));
    expect(r.foreign.map((f) => f.type)).toEqual(["OLE2FRAME"]);
  });
});

describe("unknown DXF data survives a re-save", () => {
  const first = parseDxf(SOURCE);

  it("keeps unmodelled records (and their class) as foreign records", () => {
    expect(first.foreign.map((f) => f.type)).toEqual(["ACAD_PROXY_ENTITY", "3DSOLID"]);
    expect(first.foreign[0].cls).toBeTruthy();
    expect(first.foreign[1].cls).toBeUndefined();
    expect(first.entities).toHaveLength(1);
  });

  it("writes them back with fresh handles, no dangling references, and the same payload", () => {
    const out = entitiesToDxf2018(first.entities, { insUnits: 4, foreign: first.foreign });
    expect(out).toContain("0\nACAD_PROXY_ENTITY\n5\n");
    expect(out).toContain("310\nDEADBEEF\n");
    expect(out).toContain("1\nACIS DATA 12 34\n");
    expect(out).toContain("0\nCLASS\n1\nACAD_PROXY_ENTITY\n");
    expect(out).not.toContain("ACAD_REACTORS");
    expect(out).not.toContain("340\n99\n");
    const again = parseDxf(out);
    expect(again.foreign.map((f) => f.type)).toEqual(["ACAD_PROXY_ENTITY", "3DSOLID"]);
    expect(again.foreign[0].layer).toBe("Walls");
    expect(again.foreign[1].layer).toBe("Solids");
    // a second generation is stable: payload pairs identical
    const third = parseDxf(entitiesToDxf2018(again.entities, { insUnits: 4, foreign: again.foreign }));
    expect(third.foreign.map((f) => f.pairs.filter(([c]) => c !== 5 && c !== 330))).toEqual(
      again.foreign.map((f) => f.pairs.filter(([c]) => c !== 5 && c !== 330)),
    );
  });

  it("does not write opaque geometry into a drawing of a different unit", () => {
    const out = entitiesToDxf2018(first.entities, { insUnits: 1, foreign: first.foreign });
    expect(out).not.toContain("ACAD_PROXY_ENTITY");
  });

  it("registers foreign layers in the layer table", () => {
    const out = entitiesToDxf2018([], { insUnits: 4, foreign: first.foreign });
    expect(out).toContain("2\nSolids\n");
  });
});

// X-09 OBJECTS: another application's document data (an XRECORD or a dictionary
// tree under the root dictionary) must survive open + save too - CAM post
// processors and PDM systems keep job settings there.
describe("unknown OBJECTS data survives a re-save", () => {
  const OBJ =
    pairs("0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", 4, "0", "ENDSEC") +
    pairs("0", "SECTION", "2", "ENTITIES", "0", "LINE", "5", "1A", "8", "0", "10", 0, "20", 0, "11", 10, "21", 0, "0", "ENDSEC") +
    pairs("0", "SECTION", "2", "OBJECTS") +
    pairs("0", "DICTIONARY", "5", "C", "330", "0", "100", "AcDbDictionary", "281", 1,
      "3", "ACAD_GROUP", "350", "D",
      "3", "CAMJOB", "350", "E",
      "3", "PDM_DATA", "360", "F",
      "3", "WITH_ENTITY", "350", "40") +
    pairs("0", "DICTIONARY", "5", "D", "330", "C", "100", "AcDbDictionary", "281", 1) +
    pairs("0", "XRECORD", "5", "E", "330", "C", "100", "AcDbXrecord", "280", 1, "1", "tool=6mm endmill", "40", 12000, "340", "1A", "70", 3) +
    pairs("0", "DICTIONARY", "5", "F", "102", "{ACAD_REACTORS", "330", "C", "102", "}", "330", "C", "100", "AcDbDictionary", "281", 1, "3", "Part", "350", "10", "3", "Rev", "350", "11") +
    pairs("0", "XRECORD", "5", "10", "330", "F", "100", "AcDbXrecord", "280", 1, "1", "Bracket-42") +
    pairs("0", "XRECORD", "5", "11", "330", "F", "100", "AcDbXrecord", "280", 1, "1", "C") +
    // An entry whose tree reaches a non-data object is left out whole.
    pairs("0", "DICTIONARY", "5", "40", "330", "C", "100", "AcDbDictionary", "3", "x", "350", "41") +
    pairs("0", "LAYOUT", "5", "41", "330", "40") +
    pairs("0", "ENDSEC", "0", "EOF");

  const objectsOf = (r: ReturnType<typeof parseDxf>) => r.foreign.filter((f) => f.objects).map((f) => f.objects!);

  it("keeps other applications' XRECORD / dictionary trees, not Sketchor's or AutoCAD's own", () => {
    const r = parseDxf(OBJ);
    const objs = objectsOf(r);
    expect(objs.map((o) => o.entry)).toEqual(["CAMJOB", "PDM_DATA"]);
    expect(objs[1].hardOwner).toBe(true);
    expect(objs[1].records.map((x) => x.type)).toEqual(["DICTIONARY", "XRECORD", "XRECORD"]);
    // Not entities: nothing extra on the canvas, and the entity-foreign list is unchanged.
    expect(r.entities).toHaveLength(1);
    expect(r.foreign.filter((f) => !f.objects)).toEqual([]);
  });

  it("writes them back under the root dictionary with remapped handles and the same data, stable over generations", () => {
    const first = parseDxf(OBJ);
    const out = entitiesToDxf2018(first.entities, { insUnits: 4, foreign: first.foreign });
    expect(out).toContain("1\ntool=6mm endmill\n");
    expect(out).toContain("1\nBracket-42\n");
    expect(out).toContain("3\nCAMJOB\n350\n");
    expect(out).toContain("3\nPDM_DATA\n360\n");
    expect(out).not.toContain("WITH_ENTITY");
    expect(out).not.toContain("ACAD_REACTORS");
    // The XRECORD's pointer to an entity of the source file cannot be re-linked: dropped, the rest kept in order.
    expect(out).toMatch(/1\ntool=6mm endmill\n40\n12000\n70\n3\n/);
    // Every handle a kept dictionary names is a record in the file.
    const handles = new Set([...out.matchAll(/\n5\n([0-9A-F]+)\n/g)].map((m) => m[1]));
    const pdm = out.slice(out.indexOf("3\nPDM_DATA\n360\n"));
    const pdmHandle = pdm.split("\n")[3];
    expect(handles.has(pdmHandle)).toBe(true);
    const again = parseDxf(out);
    const strip = (o: ReturnType<typeof objectsOf>) => o.map((x) => ({ entry: x.entry, records: x.records.map((r) => ({ type: r.type, pairs: r.pairs.filter(([c]) => c !== 5 && c !== 330 && c !== 350 && c !== 360) })) }));
    expect(strip(objectsOf(again))).toEqual(strip(objectsOf(parseDxf(entitiesToDxf2018(again.entities, { insUnits: 4, foreign: again.foreign })))));
    expect(objectsOf(again).map((o) => o.entry)).toEqual(["CAMJOB", "PDM_DATA"]);
    expect(objectsOf(again)[1].records.flatMap((r) => r.pairs.filter(([c]) => c === 1).map(([, v]) => v))).toEqual(["Bracket-42", "C"]);
  });

  it("is written whatever the output unit (no geometry), and never twice under one key", () => {
    const first = parseDxf(OBJ);
    const out = entitiesToDxf2018(first.entities, { insUnits: 1, foreign: [...first.foreign, ...first.foreign] });
    expect(out.split("3\nCAMJOB\n").length - 1).toBe(1);
  });

  it("tolerates cycles, dangling entries and a missing root without throwing", () => {
    const bad =
      pairs("0", "SECTION", "2", "OBJECTS") +
      pairs("0", "DICTIONARY", "5", "C", "3", "LOOP", "350", "E", "3", "GONE", "350", "99") +
      pairs("0", "DICTIONARY", "5", "E", "330", "C", "3", "self", "350", "E", "3", "up", "350", "C") +
      pairs("0", "ENDSEC", "0", "EOF");
    const r = parseDxf(bad);
    expect(objectsOf(r).map((o) => o.entry)).toEqual(["LOOP"]);
    expect(() => entitiesToDxf2018([], { foreign: r.foreign })).not.toThrow();
    expect(objectsOf(parseDxf(pairs("0", "SECTION", "2", "OBJECTS", "0", "XRECORD", "5", "A", "0", "ENDSEC", "0", "EOF")))).toEqual([]);
  });
});

// X-09 block bodies: a block holding a 3D solid or a proxy (a bolt from a
// vendor library) must not lose it when the drawing is saved again.
describe("unknown records inside block bodies survive a re-save", () => {
  const BLK =
    pairs("0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", 4, "0", "ENDSEC") +
    pairs("0", "SECTION", "2", "CLASSES", "0", "CLASS", "1", "ACAD_PROXY_ENTITY", "2", "AcDbProxyEntity", "3", "ObjectDBX Classes", "90", 127, "0", "ENDSEC") +
    pairs("0", "SECTION", "2", "BLOCKS",
      "0", "BLOCK", "8", "0", "2", "BOLT", "70", 0, "10", 0, "20", 0, "30", 0, "3", "BOLT",
      "0", "LINE", "8", "0", "10", 0, "20", 0, "11", 5, "21", 0,
      "0", "3DSOLID", "5", "2A", "8", "Solids", "100", "AcDb3dSolid", "1", "ACIS BOLT BODY",
      "0", "ACAD_PROXY_ENTITY", "5", "2B", "8", "0", "100", "AcDbProxyEntity", "90", 499, "310", "CAFE",
      "0", "ENDBLK", "8", "0",
      "0", "ENDSEC") +
    pairs("0", "SECTION", "2", "ENTITIES", "0", "INSERT", "8", "0", "2", "BOLT", "10", 10, "20", 10, "0", "ENDSEC", "0", "EOF");

  const bodyOf = (out: string, name: string) => {
    const at = out.indexOf(`\n2\n${name}\n`, out.indexOf("BLOCKS"));
    return out.slice(at, out.indexOf("ENDBLK", at));
  };

  it("keeps them on the block definition, not as drawing entities", () => {
    const r = parseDxf(BLK);
    const bolt = r.blocks.find((b) => b.name === "BOLT")!;
    expect(bolt.entities.map((e) => e.type)).toEqual(["line"]);
    expect(bolt.foreign?.map((f) => f.type)).toEqual(["3DSOLID", "ACAD_PROXY_ENTITY"]);
    expect(r.foreign).toEqual([]);
  });

  it("writes them back inside their block, once per class, stable over generations", () => {
    const first = parseDxf(BLK);
    const out = entitiesToDxf2018(first.entities, { insUnits: 4, blocks: first.blocks });
    const body = bodyOf(out, "BOLT");
    expect(body).toContain("1\nACIS BOLT BODY\n");
    expect(body).toContain("310\nCAFE\n");
    expect(out.split("0\nCLASS\n1\nACAD_PROXY_ENTITY\n").length - 1).toBe(1);
    expect(out).toContain("2\nSolids\n"); // the record's layer is in the layer table
    const again = parseDxf(out);
    const strip = (r: ReturnType<typeof parseDxf>) => r.blocks.find((b) => b.name === "BOLT")!.foreign!.map((f) => [f.type, f.pairs.filter(([c]) => c !== 5 && c !== 330)]);
    expect(strip(again)).toEqual(strip(parseDxf(entitiesToDxf2018(again.entities, { insUnits: 4, blocks: again.blocks }))));
    expect(strip(again)).toEqual(strip(first));
  });

  it("drops them, not rescales them, when the drawing is saved in another unit", () => {
    const first = parseDxf(BLK);
    const out = entitiesToDxf2018(first.entities, { insUnits: 1, scale: 1 / 25.4, blocks: first.blocks });
    expect(out).not.toContain("ACIS BOLT BODY");
    expect(bodyOf(out, "BOLT")).toContain("0\nLINE\n");
  });
});
