// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { loadViewPrefs, saveViewPrefs } from "./viewTo2d";

/**
 * The remembered choices behind "View to 2D". Projection angle is the one that
 * matters: a drawing laid out in the other angle than the shop reads is made
 * mirrored, so a stored choice must survive and rubbish must not become one.
 */
describe("view to 2D preferences", () => {
  beforeEach(() => localStorage.clear());

  it("starts with hidden lines in first angle and remembers a change", () => {
    expect(loadViewPrefs()).toEqual({ hiddenLines: true, angle: "first", sheet: "" });
    saveViewPrefs({ hiddenLines: false, angle: "third", sheet: "A3" });
    expect(loadViewPrefs()).toEqual({ hiddenLines: false, angle: "third", sheet: "A3" });
  });

  it.each(["", "null", "{", '{"angle":"second","sheet":"A99"}', "7"])("falls back on a damaged value %j", (v) => {
    localStorage.setItem("sketchor.viewTo2d.v1", v);
    expect(loadViewPrefs()).toEqual({ hiddenLines: true, angle: "first", sheet: "" });
  });
});
