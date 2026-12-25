/**
 * D-03/D-10: arrow heads and text styles of dimensions in a DXF. Since R2000 they are named by handle, so a file that
 * only carries names shows closed arrows in every other program; and the block behind a head has to exist, at one unit
 * whatever the file's unit, or the arrows come out 25 times off. Read back with the Sketchor record hidden, i.e. from
 * what another program would see.
 */
import { describe, expect, it } from "vitest";
import { ARROW_KINDS, dimStyleOf } from "../dimensions/style";
import { parseDxf } from "../dxf";
import type { DimensionEntity, Entity } from "../entities";
import type { BlockDefinition } from "../blocks/types";
import type { TableRecord } from "../tables";
import { entitiesToDxf2018, type DxfWriteOptions2018 } from "./index";

const P = (x: number, y: number) => ({ x, y });
const dim = (extra: Partial<DimensionEntity> = {}): DimensionEntity => ({ id: "d", type: "dimension", kind: "linear", angle: 0, defPoints: [P(0, 0), P(40, 0), P(20, 10)], driving: false, style: "S", ...extra });
const leader = (extra: Partial<DimensionEntity> = {}) => dim({ kind: "leader", defPoints: [P(0, 0), P(9, 9)], textOverride: "A", angle: undefined, ...extra });
const BARB: BlockDefinition = { name: "BARB", basePoint: P(0, 0), attributeDefs: [], explodable: true, scaleUniformly: false, entities: [{ id: "a", type: "line", a: P(0, 0), b: P(-1, 0.5) }] };
const INCH = { insUnits: 1, scale: 1 / 25.4 };

const foreign = (entities: Entity[], opts: DxfWriteOptions2018) => parseDxf(entitiesToDxf2018(entities, opts).replace(/SKETCHOR_DATA/g, "OTHERAPP_DATA"));
const styleOf = (r: ReturnType<typeof parseDxf>, name = "S") => dimStyleOf(r.dimStyles.find((s) => s.name === name));
const S = (rec: object) => [{ name: "S", ...rec } as TableRecord];

describe("arrow heads by handle", () => {
  it.each(ARROW_KINDS.filter((k) => !["closedFilled30", "bar", "origin2"].includes(k)))("%s, in the style, one end, a leader and an override", (kind) => {
    const r = foreign([dim(), leader({ id: "l" }), dim({ id: "o", overrides: { arrow: kind } })], { dimStyles: S({ arrow: "open", arrow2: kind, leaderArrow: kind }) });
    const st = styleOf(r);
    expect([st.arrow1 || st.arrow, st.arrow2 || st.arrow]).toEqual(["open", kind]);
    const l = r.entities.find((e): e is DimensionEntity => e.type === "dimension" && e.kind === "leader")!;
    expect(l.overrides?.leaderArrow ?? st.arrow).toBe(kind);
    const whole = foreign([dim({ overrides: { arrow: kind } })], { dimStyles: S({ arrow: kind === "open" ? "dot" : "open" }) });
    const back = whole.entities.find((e): e is DimensionEntity => e.type === "dimension")!;
    expect(dimStyleOf(undefined, back.overrides).arrow).toBe(kind);
    expect(whole.blocks).toEqual([]); // the standard heads are kinds, not blocks of the drawing
  });

  it("an override back to one head for both ends, and to another end's head", () => {
    const back = (style: object, overrides: DimensionEntity["overrides"]) => {
      const r = foreign([dim({ overrides })], { dimStyles: S(style) });
      const st = dimStyleOf(r.dimStyles.find((s) => s.name === "S"), (r.entities[0] as DimensionEntity).overrides);
      return [st.arrow1 || st.arrow, st.arrow2 || st.arrow];
    };
    expect(back({ arrow: "dot", arrow1: "open" }, { arrow1: "" })).toEqual(["dot", "dot"]);
    expect(back({ arrow: "dot" }, { arrow2: "closed" })).toEqual(["dot", "closed"]);
    expect(back({ arrow: "tick" }, { arrow2: "dot" })).toEqual(["tick", "dot"]);
  });

  it("every handle in the file names a record", () => {
    const text = entitiesToDxf2018([dim({ overrides: { arrow: "dot", textStyle: "T" } })], { dimStyles: S({ arrow: "boxBlank", textStyle: "T" }), textStyles: [{ name: "T", font: "ttf:Georgia" } as never] });
    const lines = text.split("\n");
    const pairs: [string, string][] = [];
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i].trim(), lines[i + 1]]);
    const handles = new Set(pairs.filter(([c]) => c === "5" || c === "105").map(([, v]) => v));
    const refs = pairs.filter(([c]) => ["340", "341", "342", "343", "344", "1005"].includes(c)).map(([, v]) => v);
    expect(refs.length).toBeGreaterThanOrEqual(4);
    for (const h of refs) expect(handles).toContain(h);
  });
});

describe("text style", () => {
  it("of the style and of one dimension", () => {
    const textStyles = ["T", "U"].map((name) => ({ name, font: "ttf:Georgia", widthFactor: 1, height: 0, oblique: 0 })) as never;
    const r = foreign([dim({ overrides: { textStyle: "U" } })], { dimStyles: S({ textStyle: "T" }), textStyles });
    expect(styleOf(r).textStyle).toBe("T");
    expect((r.entities[0] as DimensionEntity).overrides).toEqual({ textStyle: "U" });
  });
});

describe("a block of the drawing as the head", () => {
  const near = (b: BlockDefinition) => (b.entities[0] as { b: { x: number } }).b.x;
  it.each([["mm", {}], ["inch", INCH]])("keeps its unit size in a file in %s", (_, unit) => {
    for (const read of [foreign, (e: Entity[], o: DxfWriteOptions2018) => parseDxf(entitiesToDxf2018(e, o))]) {
      const r = read([dim(), dim({ id: "o", overrides: { arrow1: "dot" } })], { dimStyles: S({ arrowBlock: "BARB" }), blocks: [BARB], ...unit });
      expect(styleOf(r).arrowBlock).toBe("BARB");
      expect(r.blocks.map((b) => b.name)).toEqual(["BARB"]);
      expect(near(r.blocks[0])).toBeCloseTo(-1, 6);
    }
    expect(entitiesToDxf2018([dim()], { dimStyles: S({ arrowBlock: "BARB" }), blocks: [BARB], ...unit })).toMatch(/\n11\n-1\.0\n/);
  });

  it("that is also placed keeps its size in an inch file, where other programs get the plain head", () => {
    const insert = { id: "i", type: "insert", block: "BARB", insert: P(0, 0), scale: P(1, 1), rotation: 0, attributes: {} } as Entity;
    const opts = { dimStyles: S({ arrowBlock: "BARB", arrow: "dot" }), blocks: [BARB], ...INCH };
    const r = foreign([dim(), insert], opts);
    expect([styleOf(r).arrowBlock, styleOf(r).arrow, near(r.blocks[0]).toFixed(4)]).toEqual(["", "dot", "-1.0000"]);
    const own = parseDxf(entitiesToDxf2018([dim(), insert], opts));
    expect([styleOf(own).arrowBlock, near(own.blocks[0]).toFixed(4)]).toEqual(["BARB", "-1.0000"]);
  });
});
