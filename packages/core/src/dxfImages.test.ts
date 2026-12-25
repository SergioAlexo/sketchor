import { describe, expect, it } from "vitest";
import { entitiesToDxf2018 } from "./dxfw/index";
import { parseDxf } from "./dxf";
import { newLayout, paperSpec, withSpace } from "./layouts/types";
import type { BlockDefinition } from "./blocks/types";
import type { Entity, ImageEntity } from "./entities";

/**
 * A picture traced over, a logo on a title block: saving the drawing as DXF
 * used to leave an empty box labelled "[image]", and the picture was gone the
 * next time the file was opened.
 */

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const image = (id: string, extra: Partial<ImageEntity> = {}): ImageEntity => ({ id, type: "image", layer: "0", insert: { x: 10, y: 20 }, width: 80, height: 50, rotation: 0, dataUrl: PNG, ...extra });
const same = (got: Entity | undefined, want: ImageEntity) => {
  expect(got).toMatchObject({ id: want.id, type: "image", dataUrl: want.dataUrl });
  const g = got as ImageEntity;
  for (const [a, b] of [[g.insert.x, want.insert.x], [g.insert.y, want.insert.y], [g.width, want.width], [g.height, want.height], [g.rotation, want.rotation]]) expect(a).toBeCloseTo(b, 4);
};

describe("pictures in a DXF", () => {
  it("come back as they were, turned or not, in a millimetre and an inch file", () => {
    const list = [image("i1", { name: "Logo", drawOrder: -2 }), image("i2", { rotation: 0.7, layer: "photos" })];
    for (const options of [{}, { insUnits: 1, scale: 1 / 25.4 }]) {
      const back = parseDxf(entitiesToDxf2018(list, options)).entities;
      expect(back).toHaveLength(2);
      list.forEach((want) => same(back.find((e) => e.id === want.id), want));
      expect(back.find((e) => e.id === "i1")).toMatchObject({ name: "Logo", drawOrder: -2 });
    }
  });

  it("come back inside a block and on a sheet, and one picture is stored once", () => {
    const block: BlockDefinition = { name: "TITLE", basePoint: { x: 0, y: 0 }, entities: [image("b1")], attributeDefs: [], explodable: true, scaleUniformly: false };
    const layout = newLayout("A4", paperSpec("A4", "landscape"));
    const text = entitiesToDxf2018([image("i1")], { blocks: [block], layouts: [{ layout, entities: [withSpace(image("p1"), "A4")] }] });
    const back = parseDxf(text);
    same(back.blocks.find((b) => b.name === "TITLE")!.entities[0], image("b1"));
    expect(back.blocks.find((b) => b.name === "TITLE")!.entities).toHaveLength(1);
    same(back.paperEntities[0], image("p1"));
    expect(back.paperEntities[0]).toMatchObject({ space: "A4" });
    expect(text.split("iVBORw0KGgo")).toHaveLength(2);
  });

  it("follow the box when another program moved it; a box bent out of shape stays a box", () => {
    const text = entitiesToDxf2018([image("i1")]);
    // X of the four corners, wherever the file writes them.
    const cornerX = (from: number, to: number) => (t: string) => t.replace(new RegExp(`(\\n10\\n)${from}(\\.0+)?(?=\\n)`, "g"), `$1${to}`);
    same(parseDxf(cornerX(90, 190)(cornerX(10, 110)(text))).entities[0], image("i1", { insert: { x: 110, y: 20 } }));
    const bent = parseDxf(text.replace(/(AcDbPolyline[\s\S]*?\n10\n)90(\.0+)?(?=\n)/, (_m, code: string) => `${code}95`)).entities;
    expect(bent.map((e) => e.type).sort()).toEqual(["polyline", "text"]);
  });

  it("a damaged record leaves the box and its label", () => {
    const text = entitiesToDxf2018([image("i1")]);
    for (const [a, b] of [['"images":{"i1":0}', '"images":{"i1":7}'], ["data:image/png", "javascript:xx"], ['"images":{"i1":0}', '"images":null    ']]) {
      expect(text).toContain(a);
      expect(parseDxf(text.replace(a, b)).entities.map((e) => e.type).sort()).toEqual(["polyline", "text"]);
    }
  });
});
