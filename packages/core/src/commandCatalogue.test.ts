/**
 * AG-03: agents and plugins hand the drawing raw objects. One that lacks a
 * basic field must be refused by name, not stored and measured as NaN.
 */
import { describe, expect, it } from "vitest";
import { validateCommand } from "./commandCatalogue";

const add = (entity: object) => validateCommand({ type: "add-entity", entity });

describe("validateCommand on incomplete entities", () => {
  it("names the missing field", () => {
    const text = { id: "t", type: "text", at: { x: 0, y: 0 }, text: "Hi", height: 5 };
    expect(add(text)).toBe("command.entity.rotation is required");
    expect(add({ ...text, rotation: 0 })).toBeNull();
    expect(add({ id: "l", type: "line", a: { x: 0, y: 0 } })).toBe("command.entity.b is required");
    expect(add({ id: "p", type: "polyline", points: [] })).toBe("command.entity.closed is required");
  });

  it("covers block instances, hatches and splines too", () => {
    expect(add({ id: "i", type: "insert", block: "B", insert: { x: 0, y: 0 } })).toBe("command.entity.scale is required");
    expect(add({ id: "h", type: "hatch", loops: [] })).toBe("command.entity.paint is required");
    expect(add({ id: "s", type: "spline", degree: 1, controlPoints: [{ x: 0, y: 0 }, { x: 1, y: 1 }], knots: [0, 0, 1, 1] })).toBe("command.entity.closed is required");
  });
});

describe("validateCommand on block records", () => {
  const block = { name: "B", basePoint: { x: 0, y: 0 }, entities: [{ id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } }], attributeDefs: [], explodable: true, scaleUniformly: false };
  const put = (record: object, table = "blocks") => validateCommand({ type: "put-table-record", table, record });

  it("refuses a definition whose instances could not be drawn (it blanked the whole canvas)", () => {
    expect(put(block)).toBeNull();
    const { attributeDefs: _defs, ...noDefs } = block;
    expect(put(noDefs)).toBe("command.record.attributeDefs is required");
    expect(put({ ...block, entities: [{ id: "l", type: "line", a: { x: 0, y: 0 } }] })).toBe("command.record.entities[0].b is required");
    expect(put({ color: "#fff" }, "layers")).toBe("command.record.name must be a string");
  });

  it("checks only the fields an update-block changes", () => {
    const update = (changes: object) => validateCommand({ type: "update-block", name: "B", changes });
    expect(update({ description: "x" })).toBeNull();
    expect(update({ attributeDefs: undefined })).toBe("command.changes.attributeDefs must be an array");
  });
});
