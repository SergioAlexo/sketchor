import { beforeEach, describe, expect, it } from "vitest";
import { useViewer } from "./viewerStore";

/**
 * Hiding parts one by one is how you dig into an assembly, and Shift+Y is the way back out. If the history and the
 * hidden set drift apart, the key brings back the wrong part, or does nothing while parts stay missing from view.
 */
const s = () => useViewer.getState();
const hidden = () => [...s().hidden].sort((a, b) => a - b);

describe("hide history", () => {
  beforeEach(() => {
    s().useModel("other");
    s().useModel("model");
  });

  it("brings parts back one per press, newest first, and stops when none is left", () => {
    s().hide(1);
    s().hide(2);
    s().hide(2);
    s().unhideLast();
    expect(hidden()).toEqual([1]);
    s().unhideLast();
    s().unhideLast();
    expect(hidden()).toEqual([]);
  });

  it("takes an isolate back in one step, hiding again what the isolate had brought back", () => {
    s().hide(1);
    s().isolate([1, 2], 5);
    expect(hidden()).toEqual([0, 3, 4]);
    s().unhideLast();
    expect(hidden()).toEqual([1]);
    s().unhideLast();
    expect(hidden()).toEqual([]);
  });

  it("returns to the first isolate from a second one", () => {
    s().isolate([1], 4);
    s().isolate([2], 4);
    s().unhideLast();
    expect(hidden()).toEqual([0, 2, 3]);
  });

  it("skips a part that was already shown by hand", () => {
    s().toggleHidden(1);
    s().hide(2);
    s().toggleHidden(2);
    s().unhideLast();
    expect(hidden()).toEqual([]);
  });

  it("starts over after Show all and in another model", () => {
    s().hide(1);
    s().showAll();
    s().hide(2);
    s().unhideLast();
    s().unhideLast();
    expect(hidden()).toEqual([]);
    s().hide(3);
    s().useModel("another");
    expect(s().hideLog).toEqual([]);
  });
});
