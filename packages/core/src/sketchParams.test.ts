import { describe, expect, it } from "vitest";
import "./kinds/builtin";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { diffToCommands, parseCode, toCode } from "./sketchtext";
import { paramCodeLines } from "./sketchParams";

/**
 * T-45: sketch code is how an AI (or a person) edits variables. A lost or mis-ordered parameter moves every
 * dimension driven by it; a snippet without parameters must never delete them.
 */
function setup() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  const apply = (code: string) => {
    const r = parseCode(code);
    if (r.errors.length) return r.errors;
    const commands = diffToCommands(doc, r.entities, r.params);
    if (commands.length) bus.execute({ type: "batch", commands });
    return [];
  };
  const params = () => Object.fromEntries(doc.records("params").map((p) => [p.name, p.expression]));
  return { doc, bus, apply, params };
}

describe("parameters in sketch code", () => {
  it("round-trips, listing each after the ones it uses", () => {
    const { doc, bus, apply, params } = setup();
    bus.execute({ type: "put-param", name: "w", expression: "40" });
    bus.execute({ type: "put-param", name: "h", expression: "10", comment: "height" });
    bus.execute({ type: "put-param", name: "w", expression: "h * 4" });
    expect(paramCodeLines(doc.records("params"))).toEqual(["param h = 10  # height", "param w = h * 4"]);
    const code = toCode(doc);
    expect(apply(code)).toEqual([]);
    expect(diffToCommands(doc, parseCode(code).entities, parseCode(code).params)).toEqual([]);
    expect(params()).toEqual({ w: "h * 4", h: "10" });
  });

  it("adds in any written order, redefines and removes, as one undo step", () => {
    const { bus, apply, params } = setup();
    expect(apply("param b = a * 2\nparam a = 5")).toEqual([]);
    expect(params()).toEqual({ a: "5", b: "a * 2" });
    expect(apply("param c = 7\nparam b = c + 1")).toEqual([]);
    expect(params()).toEqual({ b: "c + 1", c: "7" });
    bus.undo();
    expect(params()).toEqual({ a: "5", b: "a * 2" });
  });

  it("leaves parameters alone when the code names none", () => {
    const { apply, params } = setup();
    apply("param a = 5");
    expect(apply("line L1 from (0, 0) to (1, 1)")).toEqual([]);
    expect(params()).toEqual({ a: "5" });
  });

  it("reports bad lines with their numbers and applies nothing", () => {
    const { apply, params } = setup();
    const errors = apply("param a = 1\nparam b = missing + 1\nparam a = 2\nparam 3 = 4\nparam pi = 3\nparam c =");
    expect(errors.map((e) => e.line).sort()).toEqual([2, 3, 4, 5, 6]);
    expect(params()).toEqual({});
    expect(apply("param x = y\nparam y = x").map((e) => e.line)).toEqual([1, 2]);
  });
});
