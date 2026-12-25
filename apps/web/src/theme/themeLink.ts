import { themeTarget, type ThemeTarget } from "./themeTarget";

/**
 * TH-05: `sketchor://theme?theme=<id | https URL>`, the desktop twin of the
 * web app's `/app?theme=`. Any page can offer such a link, so nothing happens
 * without the user saying yes: not the switch, not even the download. This
 * module holds the rules; `openThemeLink.ts` connects them to the app.
 */

export const MAX_LINK_LENGTH = 2048;
/** Far above any theme (64 KB each), far below anything that could hurt. */
export const MAX_THEME_DOWNLOAD = 1_000_000;
const TIMEOUT_MS = 15_000;

/** What the link asks for, or null when it is anything but one theme by id or https address. */
export function themeLinkTarget(link: string): ThemeTarget | null {
  if (link.length > MAX_LINK_LENGTH) return null;
  const query = /^sketchor:\/\/theme\/?\?([^#\s"\\]+)$/i.exec(link)?.[1];
  if (!query) return null;
  const params = new URLSearchParams(query);
  if ([...params.keys()].join() !== "theme") return null;
  // A path means "on this site" on the web; the desktop app has no site.
  if (params.get("theme")!.trim().startsWith("/")) return null;
  const target = themeTarget(`?${query}`, "https://sketchor.invalid");
  if (target?.kind !== "url") return target;
  const url = new URL(target.url);
  if (url.protocol !== "https:" || url.username || url.password) return null;
  // The name goes into a question the user has to trust: keep it percent-encoded and short.
  return { ...target, name: url.pathname.split("/").pop()!.slice(-80) };
}

/** The text at `url`; throws past {@link MAX_THEME_DOWNLOAD}, on a redirect, and on anything but a 2xx answer. */
export async function downloadTheme(url: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn(url, {
    mode: "cors",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    // The user agreed to one host; a redirect would leave it.
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_THEME_DOWNLOAD) {
      await reader.cancel();
      throw new Error(`> ${MAX_THEME_DOWNLOAD / 1000} KB`);
    }
    text += decoder.decode(value, { stream: true });
  }
}

export interface ThemeLinkActions {
  /** The link is not one Sketchor follows. */
  refuse(): void;
  confirmSwitch(name: string): boolean;
  switchTo(target: Extract<ThemeTarget, { kind: "setting" }>): void;
  confirmDownload(file: string, host: string): boolean;
  download(url: string): Promise<string>;
  /** Checks the file and asks again, now naming the theme, before installing it. */
  install(text: string, file: string): Promise<void>;
  failed(host: string, error: string): void;
}

export async function followThemeLink(link: string, app: ThemeLinkActions): Promise<void> {
  const target = themeLinkTarget(link);
  if (!target) return app.refuse();
  if (target.kind === "setting") {
    if (app.confirmSwitch(target.name)) app.switchTo(target);
    return;
  }
  const host = new URL(target.url).host;
  if (!app.confirmDownload(target.name, host)) return;
  try {
    await app.install(await app.download(target.url), target.name);
  } catch (err) {
    app.failed(host, err instanceof Error ? err.message : String(err));
  }
}
