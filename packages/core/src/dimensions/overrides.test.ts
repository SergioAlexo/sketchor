/**
 * D-03 style overrides: the list has to name exactly what looks different on the sheet, resetting must give the
 * style's look back, and saving to the style must leave this dimension looking as it did - including when a child
 * style, not the parent, is what it follows.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { DimensionEntity } from "../entities";
import { dimStyleFor } from "./resolve";
import { dimOverrideDiff, saveOverridesCommand, withoutOverride } from "./overrides";

const dim = (over: Partial<DimensionEntity> = {}): DimensionEntity => ({
  id: "d",
  type: "dimension",
  kind: "aligned",
  defPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 20, y: 8 }],
  driving: false,
  style: "Shop",
  overrides: { textHeight: 5, prefix: "~", decimals: 2 },
  ...over,
});
const shop = { name: "Shop", textHeight: 3, children: { radial: { textHeight: 4 } } };

function setup(d: DimensionEntity) {
  const doc = new SketchDocument();
  const bus = new CommandBus(doc);
  bus.execute({ type: "put-table-record", table: "dimStyles", record: shop });
  bus.execute({ type: "add-entity", entity: { ...dim({ id: "other", overrides: undefined }) } });
  bus.execute({ type: "add-entity", entity: d });
  const get = (id = "d") => doc.get(id) as DimensionEntity;
  return { doc, bus, get, record: () => doc.getRecord("dimStyles", "Shop") };
}

describe("dimension style overrides", () => {
  it("lists what differs, in the manager's order, and not an override equal to the style", () => {
    expect(dimOverrideDiff(dim(), shop).map((d) => [d.key, d.style, d.own])).toEqual([["textHeight", 3, 5], ["prefix", "", "~"]]);
    expect(dimOverrideDiff(dim(), shop)[0].label).toBe("Text height");
    expect(dimOverrideDiff(dim({ overrides: undefined }), shop)).toEqual([]);
    // A radius follows its child style.
    expect(dimOverrideDiff(dim({ kind: "radial", overrides: { textHeight: 4 } }), shop)).toEqual([]);
    // No such style in the drawing: compared with the defaults.
    expect(dimOverrideDiff(dim({ overrides: { textHeight: 2.5, gap: 1 } }), undefined).map((d) => d.key)).toEqual(["gap"]);
  });

  it("gives back one field or all of them, leaving no empty record behind", () => {
    expect(withoutOverride(dim(), "prefix").overrides).toEqual({ textHeight: 5, decimals: 2 });
    expect(withoutOverride(dim({ overrides: { prefix: "~" } }), "prefix")).not.toHaveProperty("overrides");
    expect(withoutOverride(dim())).not.toHaveProperty("overrides");
    const same = dim();
    expect(withoutOverride(same, "gap")).toBe(same);
  });

  it.each(["aligned", "radial"] as const)("saves into the style a %s dimension follows; its look stays, one undo restores both", (kind) => {
    const { doc, bus, get, record } = setup(dim({ kind }));
    const before = doc.toJSON();
    const look = dimStyleFor(get(), doc);
    bus.execute(saveOverridesCommand(get(), record())!);
    expect({ ...dimStyleFor(get(), doc), children: null }).toEqual({ ...look, children: null });
    expect(dimOverrideDiff(get(), record())).toEqual([]);
    // Text height: the parent's changes for everyone, the child's only for radii. The prefix has no child value.
    expect(dimStyleFor(get("other"), doc).textHeight).toBe(kind === "radial" ? 3 : 5);
    expect(dimStyleFor(get("other"), doc).prefix).toBe("~");
    bus.undo();
    expect(doc.toJSON()).toEqual(before);
  });

  it("has nothing to save without a style record or without a difference", () => {
    expect(saveOverridesCommand(dim(), undefined)).toBeNull();
    expect(saveOverridesCommand(dim({ overrides: { decimals: 2 } }), shop)).toBeNull();
  });
});
