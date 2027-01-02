import { describe, expect, it } from "vitest";
import { BAR, moved, split, withBar } from "./featureOrder";

/** The bar decides what is built: if it slid along with a dragged feature, half the part would vanish without a word. */
describe("the feature list's order", () => {
  it("keeps the bar where it is when a feature is dragged past it", () => {
    const list = withBar(["a", "b", "c", "d"], "c");
    expect(list).toEqual(["a", "b", BAR, "c", "d"]);
    expect(split(moved(list, "c", "a"))).toEqual({ ids: ["c", "a", "b", "d"], rollback: "d" });
    expect(split(moved(list, "a", null))).toEqual({ ids: ["b", "c", "d", "a"], rollback: "c" });
  });
  it("moves the bar alone, and reads it at the end as 'build everything'", () => {
    const list = withBar(["a", "b"], null);
    expect(split(list)).toEqual({ ids: ["a", "b"], rollback: null });
    expect(split(moved(list, BAR, "a"))).toEqual({ ids: ["a", "b"], rollback: "a" });
    expect(withBar(["a", "b"], "gone")).toEqual(["a", "b", BAR]);
  });
  it("leaves the list alone when a feature is dropped on itself", () => {
    const list = withBar(["a", "b"], null);
    expect(moved(list, "a", "a")).toEqual(list);
    expect(moved(list, "gone", "a")).toEqual(list);
  });
});
