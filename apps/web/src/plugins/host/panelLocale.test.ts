// @vitest-environment node
/** UX-01: a panel shows the app's language only if this reaches it, and must take it from the app alone. */
import { describe, expect, it } from "vitest";
// @ts-expect-error jsdom ships no types and the repo has none installed
import { JSDOM } from "jsdom";
import { SHEET_NESTING_PANEL_HTML } from "../builtins/sheetNestingPanel";
import { panelLocaleHead, panelLocaleMessage } from "./panelLocale";

function open(html: string) {
  const win = new JSDOM(html, { runScripts: "dangerously" }).window;
  const post = (data: unknown, source: unknown) => win.dispatchEvent(new win.MessageEvent("message", { data, source }));
  return { win, post };
}

describe("panel language", () => {
  it("is known before the panel's script runs, and a change is announced", () => {
    const { win, post } = open(`<head>${panelLocaleHead("uk")}</head><body><script>var seen=[sketchorLocale];addEventListener("sketchorlocale",()=>seen.push(sketchorLocale))</script></body>`);
    post(panelLocaleMessage("es"), win.parent);
    expect([...win.seen]).toEqual(["uk", "es"]);
  });

  it("ignores other messages and other senders", () => {
    const { win, post } = open(`<head>${panelLocaleHead("uk")}</head>`);
    post({ sketchorLocale: 7 }, win.parent);
    post(null, win.parent);
    post(panelLocaleMessage("es"), null);
    expect(win.sketchorLocale).toBe("uk");
  });

  it("cannot be used to close the script element", () => {
    expect(panelLocaleHead("</script><b>")).toBe(panelLocaleHead("scriptb"));
  });

  it("Sheet Nesting's Automatic prefers it to the system language", () => {
    const { win, post } = open(SHEET_NESTING_PANEL_HTML.replace("<head>", `<head>${panelLocaleHead("es")}`));
    expect(win.document.documentElement.lang).toBe("es");
    post(panelLocaleMessage("uk"), win.parent);
    expect(win.document.documentElement.lang).toBe("uk");
  });
});
