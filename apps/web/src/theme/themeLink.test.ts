import { describe, expect, it } from "vitest";
import { downloadTheme, followThemeLink, MAX_THEME_DOWNLOAD, themeLinkTarget, type ThemeLinkActions } from "./themeLink";

/**
 * Why: a `sketchor:` link works from every page the user visits. It may ask
 * for one theme, over https, and nothing may happen - no switch, no request -
 * before the user agrees.
 */
const link = (theme: string) => "sketchor://theme?theme=" + encodeURIComponent(theme);
const URL_ = "https://x.example/t/ocean.sketchor-theme.json";

describe("themeLinkTarget", () => {
  it("takes a shipped theme by id and a theme file by https address", () => {
    expect(themeLinkTarget(link("blueprint"))).toEqual({ kind: "setting", setting: "builtin:blueprint", name: "Blueprint" });
    expect(themeLinkTarget("SKETCHOR://theme/?theme=dark")).toMatchObject({ setting: "dark" });
    expect(themeLinkTarget(link(URL_))).toEqual({ kind: "url", url: URL_, name: "ocean.sketchor-theme.json" });
  });

  it("refuses any other path, address or addition", () => {
    const bad = [
      "",
      "sketchor://theme",
      "sketchor://theme?",
      "sketchor://open?theme=dark",
      "sketchor://theme/install?theme=dark",
      "sketchor://theme@evil.example?theme=dark",
      "https://theme?theme=dark",
      "sketchor://theme?theme=dark&run=1",
      "sketchor://theme?theme=dark&theme=light",
      "sketchor://theme?url=dark",
      "sketchor://theme?theme=dark#x",
      "sketchor://theme?theme=dark extra",
      link("nope"),
      link("http://x.example/a.json"),
      link("https://user:pw@x.example/a.json"),
      link("/themes/community/ocean.sketchor-theme.json"),
      link("//evil.example/a.json"),
      link("file:///C:/a.json"),
      link("javascript:alert(1)//a.json"),
      link("https://x.example/a.exe"),
      link("https://x.example/" + "a".repeat(2100) + ".json"),
    ];
    for (const b of bad) expect(themeLinkTarget(b), b).toBeNull();
  });

  it("shows a file name that cannot rewrite the question", () => {
    const t = themeLinkTarget(link("https://x.example/" + encodeURIComponent("ok.json\n\nPress OK\u202e") + "z.json"));
    expect(t?.name).toMatch(/^[\x21-\x7e]{1,80}$/);
  });
});

describe("followThemeLink", () => {
  function app(answers: boolean) {
    const log: string[] = [];
    const say = (what: string) => (...args: unknown[]) => void log.push([what, ...args.map((a) => (typeof a === "object" ? "" : String(a)))].join(" ").trim());
    const actions: ThemeLinkActions = {
      refuse: say("refuse"),
      confirmSwitch: (n) => (say("ask-switch")(n), answers),
      switchTo: say("switch"),
      confirmDownload: (f, h) => (say("ask-download")(f, h), answers),
      download: async (u) => (say("download")(u), "{}"),
      install: async (text, file) => say("install")(text, file),
      failed: say("failed"),
    };
    return { log, actions };
  }

  it("does nothing on no", async () => {
    for (const l of [link("dark"), link(URL_)]) {
      const { log, actions } = app(false);
      await followThemeLink(l, actions);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatch(/^ask-/);
    }
  });

  it("asks before the switch, and before the request", async () => {
    const a = app(true);
    await followThemeLink(link("dark"), a.actions);
    expect(a.log).toEqual(["ask-switch Dark", "switch"]);
    const b = app(true);
    await followThemeLink(link(URL_), b.actions);
    expect(b.log).toEqual(["ask-download ocean.sketchor-theme.json x.example", `download ${URL_}`, "install {} ocean.sketchor-theme.json"]);
  });

  it("refuses without asking, and reports a failed download", async () => {
    const a = app(true);
    await followThemeLink("sketchor://open?file=a.dxf", a.actions);
    expect(a.log).toEqual(["refuse"]);
    const b = app(true);
    await followThemeLink(link(URL_), { ...b.actions, download: () => Promise.reject(new Error("HTTP 404")) });
    expect(b.log.at(-1)).toBe("failed x.example HTTP 404");
  });
});

describe("downloadTheme", () => {
  it("returns the text, sends nothing about the user and refuses redirects", async () => {
    let init: RequestInit | undefined;
    const text = await downloadTheme(URL_, async (_, i) => ((init = i), new Response("Тема")));
    expect(text).toBe("Тема");
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
  });

  it("stops reading a body that is too long, whatever its headers say", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({ pull: (c) => void c.enqueue(new Uint8Array((sent += 65536) && 65536)) });
    await expect(downloadTheme(URL_, async () => new Response(endless))).rejects.toThrow("KB");
    expect(sent).toBeLessThan(MAX_THEME_DOWNLOAD * 2);
  });

  it("fails on an error page", async () => {
    await expect(downloadTheme(URL_, async () => new Response("no", { status: 404 }))).rejects.toThrow("HTTP 404");
  });
});
