/**
 * D-05, block content: detail bubbles, weld symbols and part tags drawn in AutoCAD are MULTILEADERs that show a block. If
 * this regresses they open as bare lines with the bubble and its number gone, or saving them once turns one object into
 * loose pieces for everybody else.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import type { BlockDefinition } from "../blocks/types";
import { pasteCommands, payloadFor } from "../clipboard";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import type { DimensionEntity, Entity, InsertEntity } from "../entities";
import { importCommands } from "../importDocument";
import { newLayout } from "../layouts/types";
import { entitiesToDxf2018 } from "./index";

const P = (x: number, y: number) => ({ x, y });
const TAG: BlockDefinition = {
  name: "TAG",
  basePoint: P(0, 0),
  entities: [{ id: "c", type: "circle", center: P(0, 0), radius: 5 }],
  attributeDefs: [{ tag: "NO", at: P(-1, -1), height: 2, rotation: 0, default: "?" }, { tag: "SHEET", at: P(-1, -3), height: 2, rotation: 0 }],
  explodable: true,
  scaleUniformly: false,
};
const leader = (over: Partial<DimensionEntity> = {}): DimensionEntity => ({ id: "ld", type: "dimension", kind: "leader", driving: false, defPoints: [P(0, 0), P(20, 20)], landing: 4, contentInsert: "tag", ...over });
const insert = (over: Partial<InsertEntity> = {}): InsertEntity => ({ id: "tag", type: "insert", block: "TAG", insert: P(30, 20), scale: P(2, 2), rotation: 0.25, attributes: { NO: "12", SHEET: "A-3" }, ...over });
/** The file as a program that knows nothing of Sketchor's own data would hand it back. */
const plain = (text: string) => text.replace(/SKETCHOR/g, "SOMEONE");
const parts = (list: readonly Entity[]) => ({ lead: list.find((e): e is DimensionEntity => e.type === "dimension")!, ins: list.find((e): e is InsertEntity => e.type === "insert")! });

describe("MULTILEADER with block content", () => {
  it("is one record naming the block and its attributes, with no INSERT beside it", () => {
    const text = entitiesToDxf2018([leader(), insert()], { blocks: [TAG] });
    expect(text.match(/\n0\nMULTILEADER\n/g)).toHaveLength(1);
    expect(text).not.toContain("\n0\nINSERT\n");
    const record = /BLOCK_RECORD\n5\n(\w+)\n(?:.*\n){7}TAG\n/.exec(text)![1];
    expect(text).toContain(`\n296\n1\n341\n${record}\n`);
    expect(text).toContain(`\n344\n${record}\n`);
    expect(text).toContain("\n302\nA-3\n");
  });

  it("another program's opens as the leader and the block, tied together and grouped", () => {
    const r = parseDxf(plain(entitiesToDxf2018([leader(), insert()], { blocks: [TAG], insUnits: 1, scale: 1 / 25.4 })));
    const { lead, ins } = parts(r.entities);
    expect(r.entities).toHaveLength(2);
    expect(lead.contentInsert).toBe(ins.id);
    expect(lead.textOverride).toBeUndefined();
    expect(ins).toMatchObject({ block: "TAG", attributes: { NO: "12", SHEET: "A-3" } });
    expect(ins.insert.x).toBeCloseTo(30, 4);
    expect(ins.scale.x).toBeCloseTo(2, 5);
    expect(ins.rotation).toBeCloseTo(0.25, 5);
    expect(r.groups.map((g) => g.members)).toEqual([[lead.id, ins.id]]);
    // ...and saving that again still makes one MULTILEADER of it.
    const again = entitiesToDxf2018(r.entities, { blocks: r.blocks, groups: r.groups });
    expect(again).toContain("\n0\nMULTILEADER\n");
    expect(again).not.toContain("\n0\nINSERT\n");
  });

  it("our own file restores ids, names and groups, on a sheet too", () => {
    const groups = [{ id: "g1", name: "Mine", members: ["ld", "tag"] }];
    const layouts = [{ layout: newLayout("S"), entities: [leader({ id: "pl", contentInsert: "pt" }), insert({ id: "pt" })].map((e) => ({ ...e, space: "S" }) as unknown as Entity) }];
    const r = parseDxf(entitiesToDxf2018([leader(), insert({ name: "Bubble", layer: "Tags" })], { blocks: [TAG], groups, layouts, insUnits: 1, scale: 1 / 25.4 }));
    const { lead, ins } = parts(r.entities);
    expect(lead).toMatchObject({ id: "ld", contentInsert: "tag" });
    expect(ins).toMatchObject({ id: "tag", name: "Bubble", layer: "Tags" });
    expect(r.groups).toEqual(groups);
    const paper = parts(r.paperEntities);
    expect(paper.ins).toMatchObject({ id: "pt", space: "S" });
    expect(paper.ins.insert.x).toBeCloseTo(30, 4);
    expect(paper.ins.scale.x).toBeCloseTo(2, 5);
  });

  it("a value or place changed in another program wins over the stored one", () => {
    const text = entitiesToDxf2018([leader(), insert()], { blocks: [TAG] }).replace("\n302\n12\n", "\n302\n13\n").replace("\n15\n30.0\n", "\n15\n44.0\n");
    const { ins } = parts(parseDxf(text).entities);
    expect(ins.attributes.NO).toBe("13");
    expect(ins.insert.x).toBe(44);
  });

  it("an insert the record cannot hold stays an INSERT, and a leader whose block is gone keeps its line", () => {
    const array = entitiesToDxf2018([leader(), insert({ array: { cols: 2, rows: 1, colSpacing: 9, rowSpacing: 0 } })], { blocks: [TAG] });
    expect(array).toContain("\n0\nINSERT\n");
    expect(parts(parseDxf(array).entities).lead.contentInsert).toBe("tag");
    const alone = parseDxf(entitiesToDxf2018([leader()], { blocks: [TAG] })).entities;
    expect(alone).toHaveLength(1);
    expect((alone[0] as DimensionEntity).contentInsert).toBeUndefined();
  });

  it("an unknown block handle and a cut-off record never throw", () => {
    const text = plain(entitiesToDxf2018([leader(), insert()], { blocks: [TAG] }));
    const r = parseDxf(text.replace(/\n296\n1\n341\n\w+\n/, "\n296\n1\n341\nFFFF\n"));
    expect(r.entities).toHaveLength(1);
    expect(r.warnings.join()).toContain("block the file does not have");
    for (const cut of [0.6, 0.7, 0.8, 0.9]) expect(() => parseDxf(text.slice(0, Math.floor(text.length * cut)))).not.toThrow();
  });

  it("copies and added files stay tied to their own block and boundary, not the original's", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const circle: Entity = { id: "c1", type: "circle", center: P(0, 0), radius: 5 };
    const hatch: Entity = { id: "h1", type: "hatch", loops: [{ edges: [{ type: "arc", center: P(0, 0), radius: 5, startAngle: 0, endAngle: Math.PI * 2, ccw: true }] }], paint: { kind: "solid", color: "#ff0000" }, style: "normal", associative: true, sources: ["c1"] };
    const all = [leader(), insert(), circle, hatch];
    bus.execute({ type: "batch", commands: [{ type: "put-table-record", table: "blocks", record: TAG }, ...all.map((entity) => ({ type: "add-entity" as const, entity }))] });
    const check = (ids: readonly string[]) => {
      const made = ids.map((id) => doc.get(id)!);
      const { lead, ins } = parts(made);
      expect(lead.contentInsert).toBe(ins.id);
      expect(ins.id).not.toBe("tag");
      const h = made.find((e) => e.type === "hatch")!;
      expect(h.type === "hatch" && h.sources).toEqual([made.find((e) => e.type === "circle")!.id]);
    };
    const paste = pasteCommands(payloadFor(doc, all.map((e) => e.id)), P(5, 5), doc);
    bus.execute({ type: "batch", commands: paste.commands });
    check(paste.ids);
    const file = parseDxf(entitiesToDxf2018(all, { blocks: [TAG] }));
    const added = importCommands(doc, file.entities, false, file.blocks);
    bus.execute({ type: "batch", commands: added.commands });
    check(added.added);
    // A hatch copied without its boundary is an ordinary hatch.
    const lone = pasteCommands(payloadFor(doc, ["h1"]), P(1, 1), doc);
    bus.execute({ type: "batch", commands: lone.commands });
    expect(doc.get(lone.ids[0])).not.toHaveProperty("sources");
  });
});
