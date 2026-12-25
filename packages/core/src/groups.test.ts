/** What a click selects decides what the next command changes: a whole group, or one member of an opened one. */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { newGroupId, resolveSelection, wholeGroupSelected } from "./groups";

/** a, b in "inner"; inner + c in "outer"; d alone. */
function nested() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const id of ["a", "b", "c", "d"]) bus.execute({ type: "add-entity", entity: { id, type: "point", p: { x: 0, y: 0 } } });
  bus.execute({ type: "group-entities", groupId: "inner", ids: ["a", "b"], parent: "outer" });
  bus.execute({ type: "group-entities", groupId: "outer", ids: ["inner", "c"] });
  return doc;
}

describe("resolveSelection", () => {
  it("takes the whole outermost group, and a loose entity by itself", () => {
    expect(resolveSelection(nested(), "a", null).sort()).toEqual(["a", "b", "c"]);
    expect(resolveSelection(nested(), "d", null)).toEqual(["d"]);
  });

  it("takes one member of the group that was opened", () => {
    expect(resolveSelection(nested(), "a", "outer")).toEqual(["a"]);
    expect(resolveSelection(nested(), "a", "someone-else").sort()).toEqual(["a", "b", "c"]);
  });
});

describe("wholeGroupSelected", () => {
  it("names the group only when the selection is exactly its members", () => {
    const doc = nested();
    expect(wholeGroupSelected(doc, ["c", "a", "b"])).toBe("outer");
    for (const other of [[], ["a", "b"], ["a", "b", "c", "d"], ["a", "b", "d"], ["d"]]) expect(wholeGroupSelected(doc, other)).toBeNull();
  });
});

it("ids made in the same millisecond differ", () => {
  expect(new Set(Array.from({ length: 500 }, newGroupId)).size).toBe(500);
});
