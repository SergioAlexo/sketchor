/**
 * "What you saw is what you get": accepting a proposal must do exactly what the preview showed, as one undo step, or
 * refuse. If this regresses, a click on Accept overwrites edits made while the assistant was thinking.
 */
import { describe, expect, it } from "vitest";
import { CommandBus, type Command } from "../commands";
import { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { acceptProposal, buildProposal, diffDocuments, isEmptyDiff, sameData } from "./proposal";
import { copyDocument } from "./scratch";

const line = (id: string, x = 0): Entity => ({ id, type: "line", a: { x, y: 0 }, b: { x: x + 10, y: 0 } }) as Entity;
const state = (doc: SketchDocument) => {
  const { entities, constraints, groups, tables, settings } = doc.toJSON();
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return { entities: [...entities].sort(byId), constraints: [...constraints].sort(byId), groups, tables, settings };
};

function drawing() {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  for (const [i, id] of ["a", "b", "c", "d"].entries()) bus.execute({ type: "add-entity", entity: line(id, i * 20) });
  return { doc, bus };
}

const edits: Command[] = [
  { type: "add-entity", entity: line("new", 200) },
  { type: "move-entities", ids: ["a"], dx: 0, dy: 5 },
  { type: "delete-entities", ids: ["b"] },
  { type: "put-table-record", table: "layers", record: { name: "HOLES", visible: true } },
];

describe("a proposal", () => {
  it("tells added, changed, removed and other changes apart", () => {
    const { doc } = drawing();
    const { diff } = buildProposal(doc, edits, null)!;
    expect(diff.added.map((e) => e.id)).toEqual(["new"]);
    expect(diff.changed.map((c) => [c.before.id, (c.after as { a: { y: number } }).a.y])).toEqual([["a", 5]]);
    expect(diff.removed.map((e) => e.id)).toEqual(["b"]);
    expect(diff.records).toEqual([{ where: "layers", name: "HOLES", after: { name: "HOLES", visible: true } }]);
  });

  it("is nothing when the commands cancel out", () => {
    const { doc } = drawing();
    expect(buildProposal(doc, [], null)).toBeNull();
    expect(buildProposal(doc, [{ type: "add-entity", entity: line("x") }, { type: "delete-entities", ids: ["x"] }], null)).toBeNull();
  });

  it("is accepted as one undo step that gives exactly the previewed drawing", () => {
    const { doc, bus } = drawing();
    const before = state(doc);
    const proposal = buildProposal(doc, edits, null)!;
    expect(state(doc)).toEqual(before);
    expect(acceptProposal(proposal, bus)).toBe("applied");
    expect(isEmptyDiff(diffDocuments(proposal.result, doc))).toBe(true);
    bus.undo();
    expect(state(doc)).toEqual(before);
  });

  it("previews where the solver puts things, not where the command said", () => {
    const { doc, bus } = drawing();
    const tilted = { ...line("t"), b: { x: 10, y: 3 } } as Entity;
    const proposal = buildProposal(doc, [{ type: "add-entity", entity: tilted }, { type: "add-constraint", constraint: { id: "k", type: "horizontal", entityId: "t" } }], null)!;
    const shown = proposal.diff.added[0] as { a: { y: number }; b: { y: number } };
    expect(shown.a.y).toBeCloseTo(shown.b.y, 6);
    expect(acceptProposal(proposal, bus)).toBe("applied");
    expect(sameData(doc.get("t"), proposal.diff.added[0])).toBe(true);
  });

  it("still applies after an edit somewhere else", () => {
    const { doc, bus } = drawing();
    const proposal = buildProposal(doc, edits, null)!;
    bus.execute({ type: "move-entities", ids: ["d"], dx: 1, dy: 1 });
    expect(acceptProposal(proposal, bus)).toBe("applied");
  });

  it.each([
    ["moved what it changes", { type: "move-entities", ids: ["a"], dx: 1, dy: 0 }],
    ["deleted what it changes", { type: "delete-entities", ids: ["a"] }],
    ["edited what it deletes", { type: "move-entities", ids: ["b"], dx: 1, dy: 0 }],
    ["took the id it adds", { type: "add-entity", entity: line("new", 7) }],
    ["changed the layer it changes", { type: "put-table-record", table: "layers", record: { name: "HOLES", visible: false } }],
  ] as [string, Command][])("is refused when the user meanwhile %s", (_, edit) => {
    const { doc, bus } = drawing();
    const proposal = buildProposal(doc, edits, null)!;
    bus.execute(edit);
    const now = state(doc);
    expect(acceptProposal(proposal, bus)).toBe("stale");
    expect(state(doc)).toEqual(now);
  });

  it("is refused while the drawing is view-only", () => {
    const { doc, bus } = drawing();
    const proposal = buildProposal(doc, edits, null)!;
    bus.locked = true;
    expect(acceptProposal(proposal, bus)).toBe("locked");
    expect(doc.has("new")).toBe(false);
  });

  it("goes on the sheet it was made for, whichever tab is showing", () => {
    const { doc, bus } = drawing();
    const proposal = buildProposal(doc, edits, null)!;
    bus.activeSpace = "Sheet";
    expect(acceptProposal(proposal, bus)).toBe("applied");
    expect(doc.get("new")).not.toHaveProperty("space");
    expect(bus.activeSpace).toBe("Sheet");
  });
});

it("a copy shares nothing with the original", () => {
  const { doc } = drawing();
  const copy = copyDocument(doc);
  (copy.get("a") as { a: { x: number } }).a.x = 999;
  expect((doc.get("a") as { a: { x: number } }).a.x).toBe(0);
});
