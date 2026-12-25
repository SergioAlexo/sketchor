// @vitest-environment jsdom
/**
 * Plugin panels are frames of code Sketchor did not write, and the window's `message` event is the one door between
 * them and their plugin. A message handed to the wrong plugin, or taken from a frame that belongs to none, would let
 * one plugin speak as another; a frame or listener that outlives its plugin keeps answering after it was removed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { hidePanel, isPanelOpen, listPanels, onPanelsChange, postToPanel, registerFrame, removePluginUi, showPanel, subscribeToPanel } from "./uiManager";

const frame = () => document.body.appendChild(document.createElement("iframe"));
const say = (from: HTMLIFrameElement | Window, data: unknown) =>
  window.dispatchEvent(new MessageEvent("message", { data, source: from instanceof HTMLIFrameElement ? from.contentWindow : from }));

afterEach(() => {
  for (const p of listPanels()) removePluginUi(p.pluginId);
  document.body.replaceChildren();
});

describe("plugin panels", () => {
  it("a message reaches only the plugin whose frame sent it", () => {
    const [a, b] = [frame(), frame()];
    const got: string[] = [];
    for (const [id, f] of [["a", a], ["b", b]] as const) {
      showPanel(id, "<p>", undefined);
      registerFrame(id, f);
      subscribeToPanel(id, (m) => got.push(`${id}:${String(m)}`));
    }
    say(a, { pluginMessage: "hi" });
    say(b, { pluginMessage: "yo" });
    expect(got).toEqual(["a:hi", "b:yo"]);
  });

  it("ignores a window that is no panel, and data that is no plugin message", () => {
    showPanel("a", "<p>", undefined);
    const f = frame();
    registerFrame("a", f);
    const heard = vi.fn();
    subscribeToPanel("a", heard);
    say(window, { pluginMessage: "forged" });
    say(frame(), { pluginMessage: "forged" });
    for (const junk of [null, undefined, 5, "x", {}, { other: 1 }]) say(f, junk);
    expect(heard).not.toHaveBeenCalled();
  });

  it("a removed plugin hears nothing more, and its frame gets nothing more", () => {
    showPanel("a", "<p>", undefined);
    const f = frame();
    registerFrame("a", f);
    const heard = vi.fn();
    subscribeToPanel("a", heard);
    const post = vi.spyOn(f.contentWindow!, "postMessage").mockImplementation(() => undefined);
    postToPanel("a", 1);
    expect(post).toHaveBeenCalledWith({ pluginMessage: 1 }, "*");
    removePluginUi("a");
    say(f, { pluginMessage: "late" });
    postToPanel("a", 2);
    expect([heard.mock.calls.length, post.mock.calls.length, isPanelOpen("a")]).toEqual([0, 1, false]);
  });

  it("the old frame of a remounted panel does not take the new one down with it", () => {
    showPanel("a", "<p>", undefined);
    const [old, fresh] = [frame(), frame()];
    const drop = registerFrame("a", old);
    registerFrame("a", fresh);
    drop();
    const post = vi.spyOn(fresh.contentWindow!, "postMessage").mockImplementation(() => undefined);
    postToPanel("a", "still here");
    expect(post).toHaveBeenCalledOnce();
  });

  it("opening, replacing and closing each redraw the panel area once; closing twice does not", () => {
    const changed = vi.fn();
    const off = onPanelsChange(changed);
    showPanel("a", "one", undefined);
    showPanel("a", "two", undefined);
    expect(listPanels().map((p) => p.html)).toEqual(["two"]);
    hidePanel("a");
    hidePanel("a");
    expect(changed).toHaveBeenCalledTimes(3);
    off();
    showPanel("a", "x", undefined);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("an unsubscribed listener stops, the plugin's others go on", () => {
    showPanel("a", "<p>", undefined);
    const f = frame();
    registerFrame("a", f);
    const [one, two] = [vi.fn(), vi.fn()];
    const off = subscribeToPanel("a", one);
    subscribeToPanel("a", two);
    off();
    say(f, { pluginMessage: 1 });
    expect([one.mock.calls.length, two.mock.calls.length]).toEqual([0, 1]);
  });
});
