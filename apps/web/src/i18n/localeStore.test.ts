// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** UX-01: the choice has to survive a reload, and "system" has to mean the browser's languages. */

const KEY = "sketchor.locale.v1";
const load = async (languages: string[]) => {
  vi.resetModules();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
  return import("./index");
};

describe("the language choice", () => {
  beforeEach(() => localStorage.clear());

  it("follows the browser by default", async () => {
    expect((await load(["en-GB", "uk"])).useLocale.getState()).toMatchObject({ setting: "system", locale: "en" });
    expect((await load(["uk-UA", "en"])).useLocale.getState()).toMatchObject({ setting: "system", locale: "uk" });
    expect(document.documentElement.lang).toBe("uk");
  });

  it("follows a change of the browser's list, but only while it is on system", async () => {
    const { useLocale } = await load(["en"]);
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["es-ES"]);
    window.dispatchEvent(new Event("languagechange"));
    expect(useLocale.getState().locale).toBe("es");
    useLocale.getState().setSetting("uk");
    window.dispatchEvent(new Event("languagechange"));
    expect(useLocale.getState().locale).toBe("uk");
  });

  it("is remembered, and a stored value that is no language is ignored", async () => {
    (await load(["en"])).useLocale.getState().setSetting("es");
    expect(localStorage.getItem(KEY)).toBe("es");
    expect((await load(["en"])).useLocale.getState()).toMatchObject({ setting: "es", locale: "es" });
    localStorage.setItem(KEY, "klingon");
    expect((await load(["en"])).useLocale.getState()).toMatchObject({ setting: "system", locale: "en" });
  });
});
