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
});
