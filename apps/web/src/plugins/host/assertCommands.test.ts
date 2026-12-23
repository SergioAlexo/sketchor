/**
 * AG-03: commands from the plugin sandbox are untrusted - a missing field or a
 * NaN coordinate must be refused at the boundary, not stored in the drawing.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/store", () => ({ bus: {}, doc: {}, openNamedTab: () => {}, useApp: { getState: () => ({}) } }));

import { assertCommands } from "./hostMethods";

const line = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 1, y: 1 } };

describe("plugin command validation", () => {
  it("accepts a well-formed batch and names what is wrong with a bad one", () => {
    expect(() => assertCommands([{ type: "batch", commands: [{ type: "add-entity", entity: line }] }])).not.toThrow();
    expect(() => assertCommands([{ type: "add-entity", entity: { ...line, b: { x: Number.NaN, y: 0 } } }])).toThrow(/entity/);
    expect(() => assertCommands([{ type: "move-entities", ids: ["l"], dx: 1 }])).toThrow(/dy is required/);
    expect(() => assertCommands([{ type: "no-such-command" }])).toThrow(/invalid command/);
  });
});
