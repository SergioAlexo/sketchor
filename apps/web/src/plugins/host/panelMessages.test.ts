/**
 * Every plugin panel shares one window "message" listener. If a message is
 * credited to the wrong plugin, one plugin's panel can drive another plugin's
 * worker with that worker's permissions; if the envelope check is wrong, a
 * panel's buttons just stop working.
 */
import { describe, expect, it } from "vitest";
import { panelStateOf, pluginIdForSource, pluginMessageOf } from "./panelMessages";

describe("panelStateOf", () => {
  it("falls back to the plugin id as the title and leaves the size to the dock", () => {
    expect(panelStateOf("acme.nest", "<p>", undefined)).toEqual({ pluginId: "acme.nest", html: "<p>", title: "acme.nest", width: undefined, height: undefined });
    expect(panelStateOf("acme.nest", "<p>", { title: "Nest", width: 300, height: 200 })).toMatchObject({ title: "Nest", width: 300, height: 200 });
  });
});

describe("pluginIdForSource", () => {
  const winA = {}, winB = {};
  const frames = new Map([["a", { contentWindow: winA }], ["b", { contentWindow: winB }], ["closing", { contentWindow: null }]]);

  it("credits a message to the plugin whose frame sent it", () => {
    expect(pluginIdForSource(winA, frames)).toBe("a");
    expect(pluginIdForSource(winB, frames)).toBe("b");
  });

  it("credits nobody for an unknown window, and never matches a missing source to a detached frame", () => {
    expect(pluginIdForSource({}, frames)).toBeNull();
    expect(pluginIdForSource(null, frames)).toBeNull();
  });
});

describe("pluginMessageOf", () => {
  it("unwraps the envelope, including falsy messages", () => {
    expect(pluginMessageOf({ pluginMessage: { type: "ready" } })).toEqual({ message: { type: "ready" } });
    expect(pluginMessageOf({ pluginMessage: 0 })).toEqual({ message: 0 });
  });

  it("ignores anything without one", () => {
    for (const data of [null, undefined, "", {}, { type: "ready" }]) expect(pluginMessageOf(data)).toBeNull();
  });

  it("ignores a bare string or number instead of throwing in the window listener", () => {
    for (const data of ["ready", 1, true]) expect(pluginMessageOf(data)).toBeNull();
  });
});
