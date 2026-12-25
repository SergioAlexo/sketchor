/**
 * X-02: the AC1032 writer checked without Python. AutoCAD refuses a whole drawing over one duplicate handle or one
 * pointer to nothing, and ezdxf's audit (`npm run dxf:audit`) is a manual step, so the rules every file must obey are
 * asserted here on one drawing that uses every kind of record, next to a round trip and a pinned small file.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import type { BlockDefinition } from "../blocks/types";
import { DEFAULT_DIM_STYLE } from "../dimensions/style";
import { parseDxf } from "../dxf";
import type { DimensionEntity, Entity, HatchEntity } from "../entities";
import { newLayout, withSpace } from "../layouts/types";
import { newViewport } from "../layouts/viewport";
import { entitiesToDxf2018 } from "./index";

const P = (x: number, y: number) => ({ x, y });
const dim = (id: string, over: Partial<DimensionEntity>): Entity => ({ id, type: "dimension", kind: "aligned", driving: false, defPoints: [P(0, 0), P(50, 0), P(25, 12)], ...over }) as Entity;
const wheel: BlockDefinition = {
  name: "WHEEL",
  basePoint: P(0, 0),
  entities: [{ id: "w1", type: "circle", center: P(0, 0), radius: 5, color: "BYBLOCK", drawOrder: 2 }, { id: "w2", type: "line", a: P(-5, 0), b: P(5, 0) }],
  attributeDefs: [{ tag: "NO", at: P(0, 0), height: 2, rotation: 0, default: "1" }],
  explodable: true,
  scaleUniformly: false,
};
const hatch = (id: string, over: Partial<HatchEntity> = {}): Entity => ({ id, type: "hatch", loops: [{ edges: [{ type: "arc", center: P(0, 0), radius: 8, startAngle: 0, endAngle: Math.PI * 2, ccw: true }] }], paint: { kind: "solid", color: "#ff0000" }, style: "normal", ...over });
const model = (): Entity[] => [
  { id: "line", type: "line", name: "L1", a: P(0, 0), b: P(50, 25), layer: "Walls", color: "#5b96ff", linetype: "DASHED", lineweight: 0.35, linetypeScale: 2 },
  { id: "circle", type: "circle", center: P(0, 0), radius: 8, drawOrder: 3 },
  { id: "arc", type: "arc", center: P(5, 5), radius: 4, startAngle: 0.2, endAngle: 2, ccw: true },
  { id: "point", type: "point", p: P(1, 2) },
  { id: "poly", type: "polyline", points: [P(0, 0), P(10, 0), P(10, 10)], closed: true, bulges: [0, 0.5, 0] } as Entity,
  { id: "text", type: "text", at: P(3, 3), height: 2.5, rotation: 0.3, text: "Ø5 ± 0,1" },
  { id: "mtext", type: "mtext", at: P(0, 40), height: 3, width: 40, rotation: 0, text: "two\\Plines" } as Entity,
  { id: "ell", type: "ellipse", center: P(0, 0), majorAxis: P(9, 0), ratio: 0.5, start: 0, end: Math.PI * 2 },
  hatch("hatch", { associative: true, sources: ["circle"] } as Partial<HatchEntity>),
  dim("dim", { style: "ISO-25" }),
  dim("leader", { kind: "leader", defPoints: [P(0, 0), P(10, 10)], textOverride: "Note" }),
  dim("callout", { kind: "leader", defPoints: [P(0, 0), P(20, 20)], landing: 4, contentInsert: "tag" }),
  { id: "tag", type: "insert", block: "WHEEL", insert: P(30, 20), scale: P(1, 1), rotation: 0, attributes: { NO: "7" } },
  { id: "ins", type: "insert", block: "WHEEL", insert: P(80, 0), scale: P(2, 2), rotation: 0.5, attributes: { NO: "9" }, color: "#00ff00" },
];
const write = (insUnits = 4, scale = 1) =>
  entitiesToDxf2018(model(), {
    insUnits,
    scale,
    blocks: [wheel],
    dimStyles: [DEFAULT_DIM_STYLE],
    groups: [{ id: "g", name: "Pair", members: ["line", "arc"] }],
    layerRecords: [{ name: "Walls", visible: false, locked: true, color: "#a52019" }],
    colorNames: { "#a52019": "RAL CLASSIC$RAL 3001" },
    layouts: [{ layout: newLayout("Sheet"), entities: [newViewport({ x: 20, y: 30, w: 150, h: 100 }, { center: P(0, 0), scale: 0.5 }, { id: "vp", space: "Sheet" }), withSpace({ id: "p1", type: "line", a: P(0, 0), b: P(9, 9) }, "Sheet")] }],
  });

interface Rec {
  type: string;
  section: string;
  pairs: [number, string][];
}
function records(text: string): Rec[] {
  const rows = text.split("\n");
  const out: Rec[] = [];
  let section = "";
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number(rows[i]);
    expect(Number.isInteger(code), `group code at line ${i + 1}: ${rows[i]}`).toBe(true);
    if (code === 0) out.push({ type: rows[i + 1], section, pairs: [] });
    else {
      const last = out[out.length - 1];
      if (last.type === "SECTION" && code === 2) section = rows[i + 1];
      last.pairs.push([code, rows[i + 1]]);
    }
  }
  return out;
}
const handleOf = (r: Rec) => r.pairs.find(([c]) => c === (r.type === "DIMSTYLE" ? 105 : 5))?.[1];
/** Pointer groups by the DXF reference; 1005 is the handle of extended data. */
const isPointer = (code: number) => (code >= 320 && code <= 369) || (code >= 390 && code <= 399) || code === 1005;

describe("every AC1032 file obeys the rules a strict reader checks", () => {
  for (const [insUnits, scale] of [[4, 1], [1, 1 / 25.4]]) {
    const text = write(insUnits, scale);
    const recs = records(text);
    const body = recs.filter((r) => ["TABLES", "BLOCKS", "ENTITIES", "OBJECTS"].includes(r.section) && !["SECTION", "ENDSEC", "EOF"].includes(r.type));
    const handles = body.filter((r) => r.type !== "ENDTAB").map(handleOf);
    const known = new Set(handles);

    it(`has its sections in order and ends once (unit ${insUnits})`, () => {
      expect(recs.filter((r) => r.type === "SECTION").map((r) => r.pairs[0][1])).toEqual(["HEADER", "CLASSES", "TABLES", "BLOCKS", "ENTITIES", "OBJECTS"]);
      expect(recs.filter((r) => r.type === "EOF")).toHaveLength(1);
      expect(recs[recs.length - 1].type).toBe("EOF");
    });

    it(`gives every record its own handle, all below HANDSEED (unit ${insUnits})`, () => {
      expect(body.filter((r) => r.type !== "ENDTAB" && !/^[0-9A-F]+$/.test(handleOf(r) ?? "")).map((r) => `${r.section} ${r.type}`)).toEqual([]);
      expect(known.size).toBe(handles.length);
      const seed = parseInt(/\$HANDSEED\n5\n(\w+)/.exec(text)![1], 16);
      expect(Math.max(...handles.map((h) => parseInt(h!, 16)))).toBeLessThan(seed);
    });

    it(`never points at a record that is not there (unit ${insUnits})`, () => {
      const dangling = body.flatMap((r) => r.pairs.filter(([c, v]) => isPointer(c) && v !== "0" && !known.has(v)).map(([c, v]) => `${r.type} ${c} ${v}`));
      expect(dangling).toEqual([]);
    });

    it(`declares every layer, linetype, block and application it uses, and only finite numbers (unit ${insUnits})`, () => {
      const names = (type: string) => new Set(body.filter((r) => r.section === "TABLES" && r.type === type).map((r) => r.pairs.find(([c]) => c === 2)![1].toUpperCase()));
      const drawn = body.filter((r) => r.section === "ENTITIES" || r.section === "BLOCKS");
      const used = (code: number, only?: string) => [...new Set(drawn.filter((r) => !only || r.type === only).flatMap((r) => r.pairs.filter(([c]) => c === code).map(([, v]) => v.toUpperCase())))];
      expect(used(8).filter((n) => !names("LAYER").has(n))).toEqual([]);
      expect(used(6).filter((n) => !names("LTYPE").has(n))).toEqual([]);
      expect(used(1001).filter((n) => !names("APPID").has(n))).toEqual([]);
      expect(used(2, "INSERT").filter((n) => !names("BLOCK_RECORD").has(n))).toEqual([]);
      const blocks = body.filter((r) => r.type === "BLOCK").map((r) => r.pairs.find(([c]) => c === 2)![1].toUpperCase());
      expect(new Set(blocks)).toEqual(names("BLOCK_RECORD"));
      expect(blocks).toHaveLength(names("BLOCK_RECORD").size);
      expect(text).not.toMatch(/\n(NaN|-?Infinity|undefined|null)\n/);
      expect(text).not.toContain("\u0001");
    });

    it(`reads back as the drawing it was, and again after a second save (unit ${insUnits})`, () => {
      const r = parseDxf(text);
      expect(r.warnings).toEqual([]);
      const key = (list: readonly { id: string; type: string }[]) => list.map((e) => `${e.id} ${e.type}`).sort();
      expect(key(r.entities)).toEqual(key(model()));
      expect(key(r.paperEntities)).toEqual(["p1 line", "vp viewport"]);
      expect(r.groups).toEqual([{ id: "g", name: "Pair", members: ["line", "arc"] }]);
      const again = parseDxf(entitiesToDxf2018(r.entities, { insUnits, scale, blocks: r.blocks, dimStyles: r.dimStyles, groups: r.groups, layerRecords: r.layers, colorNames: r.colorNames }));
      const round = (list: readonly Entity[]) => JSON.parse(JSON.stringify([...list].sort((a, b) => (a.id < b.id ? -1 : 1)), (_k, v) => (typeof v === "number" ? Math.round(v * 1e3) / 1e3 + 0 : v)));
      expect(round(again.entities)).toEqual(round(r.entities));
    });
  }
});

it("a small drawing's entities are written exactly like this", () => {
  const text = entitiesToDxf2018([model()[0], model()[1]], { insUnits: 4 });
  const body = text.slice(text.indexOf("2\nENTITIES\n"), text.indexOf("2\nOBJECTS\n"));
  // Handles depend on how many tables come first; they are checked above.
  expect(body.replace(/\n(5|330)\n[0-9A-F]+(?=\n)/g, "\n$1\n#").split("\n").join(" ")).toMatchInlineSnapshot(`"2 ENTITIES 0 LINE 5 # 330 # 100 AcDbEntity 8 Walls 62 161 420 6002431 6 DASHED 370 35 48 2.0 100 AcDbLine 10 0.0 20 0.0 30 0.0 11 50.0 21 25.0 31 0.0 1001 SKETCHOR 1000 L1 1000 id=line 0 CIRCLE 5 # 330 # 100 AcDbEntity 8 0 100 AcDbCircle 10 0.0 20 0.0 30 0.0 40 8.0 1001 SKETCHOR 1000 id=circle 1000 draworder=3 0 ENDSEC 0 SECTION "`);
});
