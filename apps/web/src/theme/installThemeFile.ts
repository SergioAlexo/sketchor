import { useApp } from "../state/store";
import { installThemeBundle } from "./installedThemes";
import { parseThemeFile } from "./themeFileInstall";
import { useTheme } from "./themeStore";
import { t } from "../i18n";

/**
 * TH-05: installs a theme file that arrived from outside — dropped on the
 * window, or opened from the desktop by double-click or "Open with". It always
 * asks first: a theme can't run code, but it is still something the user
 * didn't type. Every outcome but "no" leaves a notice.
 */
export async function installThemeFile(f: File): Promise<void> {
  const notice = useApp.getState().setSaveNotice;
  const r = await parseThemeFile(f);
  if (!r.ok) {
    notice({ kind: "error", message: `${f.name}: ${r.reason}`, at: Date.now() });
    return;
  }
  const names = r.titles.join(", ");
  if (!window.confirm(t("theme.confirmUnsigned", { names }))) return;
  const res = installThemeBundle(r.bundle);
  if (!res.ok) {
    notice({ kind: "error", message: t("theme.notInstalled", { reason: res.reason }), at: Date.now() });
    return;
  }
  useTheme.getState().setSetting(`custom:${res.themes[0].key}`);
  notice({ kind: "saved", message: t("theme.installed", { names }), at: Date.now() });
}
