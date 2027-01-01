import { LOCALES, t, useLocale, type LocaleSetting } from "./index";

/** UX-01: the language choice at the foot of the theme menu in view mode. Elsewhere it is in the Settings panel. */
export function LanguagePicker() {
  const setting = useLocale((s) => s.setting);
  const locale = useLocale((s) => s.locale);
  const setSetting = useLocale((s) => s.setSetting);
  const unreviewed = LOCALES.some((l) => l.id === locale && !l.reviewed);
  return (
    <div className="theme-pair">
      <label title={t("language.unreviewed")}>
        {t("language.label")}
        <select data-testid="language-select" value={setting} onChange={(e) => setSetting(e.target.value as LocaleSetting)}>
          <option value="system">{t("language.system")}</option>
          {LOCALES.map((l) => (
            <option key={l.id} value={l.id} lang={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        {unreviewed && <span data-testid="language-unreviewed">{t("language.unreviewedNote")}</span>}
      </label>
    </div>
  );
}
