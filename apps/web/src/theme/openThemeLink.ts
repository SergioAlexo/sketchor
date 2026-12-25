import { useApp } from "../state/store";
import { t } from "../i18n";
import { installThemeFile } from "./installThemeFile";
import { downloadTheme, followThemeLink } from "./themeLink";
import { useTheme } from "./themeStore";

let busy = false;

/** TH-05: a `sketchor://theme?…` link handed over by the desktop shell. One at a time: a page can fire many. */
export async function openThemeLink(link: string): Promise<void> {
  if (busy) return;
  busy = true;
  const notice = (kind: "saved" | "error", message: string) => useApp.getState().setSaveNotice({ kind, message, at: Date.now() });
  try {
    await followThemeLink(link, {
      refuse: () => notice("error", t("theme.linkRefused")),
      confirmSwitch: (name) => window.confirm(t("theme.confirmLinkSwitch", { name })),
      switchTo: (target) => {
        useTheme.getState().setSetting(target.setting);
        notice("saved", t("theme.switched", { name: target.name }));
      },
      confirmDownload: (file, host) => window.confirm(t("theme.confirmLinkDownload", { file, host })),
      download: (url) => downloadTheme(url),
      install: (text, file) => installThemeFile(new File([text], file)),
      failed: (host, error) => notice("error", t("theme.installFromFailed", { host, error })),
    });
  } finally {
    busy = false;
  }
}
