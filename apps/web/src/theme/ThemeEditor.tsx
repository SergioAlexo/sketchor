import { useEffect, useMemo, useRef, useState } from "react";
import {
  checkTheme,
  isSafeColor,
  parseColor,
  resolveTheme,
  themeBundleFor,
  themeBundleToZip,
  themeFromTokens,
  themeTokenKeys,
  toHex,
  validateTheme,
  type ThemeMode,
  type ThemeTokens,
} from "@sketchor/core";
import { installThemeBundle } from "./installedThemes";
import { useTheme } from "./themeStore";
import { t } from "../i18n";
import { useKeepOnScreen } from "../keepOnScreen";
import { coreText } from "../i18n/coreText";

/**
 * TH-04: the theme editor. Starts from whatever theme is showing, edits colours
 * live on the real app (`previewTokens`, never saved until asked), and shows the
 * WCAG ratio for every pair that has one — below 4.5:1 for text or 3:1 for
 * geometry is flagged. Saving installs it as an unsigned theme-only plugin;
 * Export downloads the same theme as a `.sketchor-theme.json` file.
 */

type Group = "ui" | "canvas" | "model3d" | "code";
const GROUPS: Group[] = ["ui", "canvas", "model3d", "code"];

function download(name: string, text: string | Uint8Array, type = "application/json"): void {
  const url = URL.createObjectURL(new Blob([typeof text === "string" ? text : new Uint8Array(text)], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ThemeEditor({ onClose }: { onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useKeepOnScreen(box);
  const start = useTheme.getState();
  const [tokens, setTokens] = useState<ThemeTokens>(() => structuredClone(start.tokens));
  const [base, setBase] = useState<ThemeMode>(start.resolved);
  const [name, setName] = useState(() => t("themeedit.newName"));
  const [author, setAuthor] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const keys = useMemo(() => themeTokenKeys(), []);
  const previewTokens = useTheme((s) => s.previewTokens);
  const setSetting = useTheme((s) => s.setSetting);

  useEffect(() => {
    previewTokens(tokens);
  }, [tokens, previewTokens]);
  // Whatever way the editor closes, the unsaved colours must not stay applied.
  useEffect(() => () => useTheme.getState().previewTokens(null), []);

  const results = useMemo(() => checkTheme(tokens), [tokens]);
  const failing = results.filter((r) => !r.ok);
  const byToken = useMemo(() => {
    const m = new Map<string, typeof results>();
    for (const r of results) for (const path of [r.fg, r.bg]) m.set(path, [...(m.get(path) ?? []), r]);
    return m;
  }, [results]);

  const set = (g: Group, k: string, v: string) =>
    setTokens((prev) => ({ ...prev, [g]: { ...prev[g], [k]: v } }) as ThemeTokens);

  const file = () => themeFromTokens(tokens, base, { name, author });

  const valid = () => {
    const f = file();
    const r = validateTheme(f);
    if (!r.ok) {
      setMessage({ ok: false, text: r.issues.map((i) => `${i.path} ${i.message}`).join("; ") });
      return null;
    }
    return f;
  };

  const save = () => {
    const f = valid();
    if (!f) return;
    const r = installThemeBundle(themeBundleFor(f));
    if (!r.ok) return setMessage({ ok: false, text: r.reason });
    const theme = r.themes.find((x) => x.id === f.id) ?? r.themes[0];
    setSetting(`custom:${theme.key}`);
    onClose();
  };

  const exportFile = () => {
    const f = valid();
    if (f) download(`${f.id}.sketchor-theme.json`, JSON.stringify(f, null, 2));
  };

  // TH-04: the installable package (manifest + theme) as one file to share; dropping it on Sketchor installs it.
  const exportZip = async () => {
    const f = valid();
    if (f) download(`${f.id}.sketchor-theme.zip`, await themeBundleToZip(themeBundleFor(f)), "application/zip");
  };

  const reset = (mode: ThemeMode) => {
    setBase(mode);
    setTokens(structuredClone(resolveTheme({ id: "x", name: "x", base: mode, tokens: {} })));
  };

  return (
    <div ref={box} className="theme-editor" data-testid="theme-editor">
      <div className="theme-editor-head">
        <strong>{t("themeedit.title")}</strong>
        <button className="btn ghost" onClick={onClose} title={t("themeedit.closeTitle")} data-testid="theme-editor-close">
          ✕
        </button>
      </div>
      <div className="theme-editor-meta">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("themeedit.name")} data-testid="theme-editor-name" />
        <input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder={t("themeedit.author")} />
        <select value={base} onChange={(e) => reset(e.target.value as ThemeMode)} title={t("themeedit.baseTitle")}>
          <option value="dark">{t("themeedit.baseDark")}</option>
          <option value="light">{t("themeedit.baseLight")}</option>
        </select>
      </div>
      <div className={`theme-editor-summary ${failing.length ? "theme-editor-warn" : "theme-editor-pass"}`} data-testid="theme-editor-summary">
        {failing.length === 0
          ? t("themeedit.pass")
          : t("themeedit.failing", { count: failing.length, names: failing.map((f) => coreText(f.label)).join(", ") })}
      </div>
      <div className="theme-editor-list">
        {GROUPS.map((g) => (
          <section key={g}>
            <h4>{t(`themeedit.group.${g}`)}</h4>
            {keys[g].map((k) => {
              const value = (tokens[g] as unknown as Record<string, string>)[k];
              const parsed = parseColor(value);
              const bad = !isSafeColor(value);
              const checks = byToken.get(`${g}.${k}`) ?? [];
              return (
                <div className="theme-editor-row" key={k} data-testid={`theme-token-${g}-${k}`}>
                  <label>{k}</label>
                  <input
                    type="color"
                    value={parsed ? toHex(parsed) : "#000000"}
                    onChange={(e) => set(g, k, e.target.value)}
                    title={t("themeedit.pick")}
                  />
                  <input
                    className={bad ? "theme-editor-invalid" : ""}
                    value={value}
                    spellCheck={false}
                    onChange={(e) => set(g, k, e.target.value)}
                  />
                  <span className="theme-editor-ratios">
                    {checks.map((c) => (
                      <span
                        key={c.id}
                        className={c.ok ? "ratio-ok" : "ratio-bad"}
                        title={t("themeedit.ratio", { label: coreText(c.label), ratio: c.ratio?.toFixed(2) ?? "?", min: c.min })}
                      >
                        {c.ratio ? c.ratio.toFixed(1) : "?"}
                      </span>
                    ))}
                  </span>
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {message && <div className={message.ok ? "theme-editor-pass" : "theme-editor-warn"}>{message.text}</div>}
      <div className="theme-editor-actions">
        <button className="btn" onClick={save} data-testid="theme-editor-save" title={t("themeedit.saveTitle")}>
          {t("themeedit.save")}
        </button>
        <button className="btn ghost" onClick={exportFile} data-testid="theme-editor-export">
          {t("themeedit.exportJson")}
        </button>
        <button className="btn ghost" onClick={() => void exportZip()} data-testid="theme-editor-export-zip" title={t("themeedit.exportZipTitle")}>
          {t("themeedit.exportZip")}
        </button>
      </div>
    </div>
  );
}
