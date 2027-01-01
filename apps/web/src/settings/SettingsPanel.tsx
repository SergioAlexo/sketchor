import { useEffect, useRef, type ReactNode } from "react";
import { isAndroidApp } from "../android/androidBridge";
import { LOCALES, t, useLocale, type LocaleSetting } from "../i18n";
import { isMetricsConfigured, setMetricsEnabled, useMetrics } from "../metrics/metrics";
import { useViewPrefs3d } from "../model3d/viewPrefs3d";
import { useApp } from "../state/store";
import { useThemeEntries } from "../theme/ThemePicker";
import { useTheme, type ThemeSetting } from "../theme/themeStore";
import type { DrawingMode } from "../tools/drawingMode";
import { POLAR_INCREMENTS, useTracking } from "../tools/tracking";
import { useTouchMode } from "../touchMode";
import { DISPLAY_UNITS, type DisplayUnit } from "../units";
import { isTauri, setAutoUpdate, useUpdate } from "../update/updateService";
import { useEscape } from "../useEscape";
import { useGpuDrawing } from "../viewport/gpu/gpuDrawing";

/**
 * ST-01: every preference in one place, opened by the gear in the corner. The panel keeps no state of its own: each row
 * reads and writes the store that the status bar, a menu or a shortcut also uses, so they always agree. A change acts
 * at once; there is nothing to save or cancel.
 */

interface RowProps {
  label: string;
  note?: string;
  testId: string;
}

function Switch({ label, note, testId, checked, onChange }: RowProps & { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="settings-row">
      <span className="settings-text">
        {label}
        {note && <small>{note}</small>}
      </span>
      <input type="checkbox" data-testid={testId} checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Choice({ label, note, testId, value, onChange, children }: RowProps & { value: string; onChange: (value: string) => void; children: ReactNode }) {
  return (
    <label className="settings-row">
      <span className="settings-text">
        {label}
        {note && <small>{note}</small>}
      </span>
      <select data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="shortcuts-group">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function General() {
  const { setting: language, locale, setSetting: setLanguage } = useLocale();
  const unreviewed = LOCALES.some((l) => l.id === locale && !l.reviewed);
  const themes = useThemeEntries();
  const theme = useTheme((s) => s.setting);
  const setTheme = useTheme((s) => s.setSetting);
  const unit = useApp((s) => s.displayUnit);
  const setUnit = useApp((s) => s.setDisplayUnit);
  const touch = useTouchMode();
  return (
    <Section title={t("settings.general")}>
      <Choice label={t("language.label")} note={unreviewed ? t("language.unreviewedNote") : undefined} testId="settings-language" value={language} onChange={(v) => setLanguage(v as LocaleSetting)}>
        <option value="system">{t("language.system")}</option>
        {LOCALES.map((l) => (
          <option key={l.id} value={l.id} lang={l.id}>
            {l.name}
          </option>
        ))}
      </Choice>
      <Choice label={t("settings.theme")} note={t("settings.themeNote")} testId="settings-theme" value={theme} onChange={(v) => setTheme(v as ThemeSetting)}>
        <option value="system">{t("theme.system")}</option>
        {themes.map((e) => (
          <option key={e.setting} value={e.setting}>
            {e.title}
          </option>
        ))}
      </Choice>
      <Choice label={t("status.unit")} testId="settings-unit" value={unit} onChange={(v) => setUnit(v as DisplayUnit)}>
        {DISPLAY_UNITS.map((u) => (
          <option key={u.id} value={u.id}>
            {u.label}
          </option>
        ))}
      </Choice>
      <Switch label={t("settings.touch")} note={t("settings.touchNote")} testId="settings-touch" checked={touch.enabled} onChange={touch.setEnabled} />
    </Section>
  );
}

function Drawing() {
  const tracking = useTracking();
  const mode = useApp((s) => s.drawingMode);
  const setMode = useApp((s) => s.setDrawingMode);
  const autoConstrain = useApp((s) => s.autoConstrain);
  const setAutoConstrain = useApp((s) => s.setAutoConstrain);
  const commandLine = useApp((s) => s.commandLine);
  const toggleCommandLine = useApp((s) => s.toggleCommandLine);
  return (
    <Section title={t("settings.drawing")}>
      <Choice label={t("settings.mode")} note={t("settings.modeNote")} testId="settings-mode" value={mode} onChange={(v) => setMode(v as DrawingMode)}>
        <option value="drafting">{t("settings.modeDrafting")}</option>
        <option value="sketch">{t("settings.modeSketch")}</option>
      </Choice>
      <Switch label={t("settings.autocon")} note={t("settings.autoconNote")} testId="settings-autocon" checked={autoConstrain} onChange={setAutoConstrain} />
      <Switch label={t("settings.ortho")} note={t("settings.orthoNote")} testId="settings-ortho" checked={tracking.ortho} onChange={tracking.toggleOrtho} />
      <Switch label={t("settings.polar")} note={t("settings.polarNote")} testId="settings-polar" checked={tracking.polar} onChange={tracking.togglePolar} />
      <Choice label={t("status.polarIncrement")} testId="settings-polar-increment" value={String(tracking.polarIncrement)} onChange={(v) => tracking.setPolarIncrement(Number(v))}>
        {POLAR_INCREMENTS.map((deg) => (
          <option key={deg} value={deg}>
            {deg}°
          </option>
        ))}
      </Choice>
      <Switch label={t("settings.track")} note={t("settings.trackNote")} testId="settings-otrack" checked={tracking.otrack} onChange={tracking.toggleOtrack} />
      {/* Opened from here it must not take the keyboard away from this panel. */}
      <Switch label={t("settings.cmd")} note={t("settings.cmdNote")} testId="settings-command-line" checked={commandLine} onChange={() => toggleCommandLine(false)} />
    </Section>
  );
}

function Viewer3d() {
  const { perspective, keepUp, toggle } = useViewPrefs3d();
  return (
    <Section title={t("settings.viewer3d")}>
      <Switch label={t("viewcube.perspective")} note={t("viewcube.perspectiveTitle")} testId="settings-perspective" checked={perspective} onChange={() => toggle("perspective")} />
      <Switch label={t("viewcube.keepUp")} note={t("viewcube.keepUpTitle")} testId="settings-keep-up" checked={keepUp} onChange={() => toggle("keepUp")} />
    </Section>
  );
}

function Performance() {
  const { enabled, failed, setEnabled } = useGpuDrawing();
  return (
    <Section title={t("settings.performance")}>
      <Switch label={t("gpu.label")} note={failed ? t("gpu.failed", { reason: failed }) : t("gpu.title")} testId="gpu-drawing" checked={enabled} onChange={setEnabled} />
    </Section>
  );
}

function Privacy() {
  const autoUpdate = useUpdate((s) => s.autoUpdate);
  const metrics = useMetrics((s) => s.enabled);
  // Only the desktop build can install anything by itself.
  const updates = isTauri() && !isAndroidApp();
  if (!updates && !isMetricsConfigured()) return null;
  return (
    <Section title={t(updates ? "settings.updatesPrivacy" : "settings.privacy")}>
      {updates && <Switch label={t("update.auto")} note={t("update.autoTitle")} testId="update-auto" checked={autoUpdate} onChange={setAutoUpdate} />}
      {isMetricsConfigured() && <Switch label={t("metrics.send")} note={t("metrics.title")} testId="metrics-enabled" checked={metrics} onChange={setMetricsEnabled} />}
    </Section>
  );
}

export function SettingsPanel({ open, onClose, onShortcuts }: { open: boolean; onClose: () => void; onShortcuts: () => void }) {
  return open ? <Panel onClose={onClose} onShortcuts={onShortcuts} /> : null;
}

function Panel({ onClose, onShortcuts }: { onClose: () => void; onShortcuts: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEscape(true, onClose);
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus({ preventScroll: true });
    return () => {
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, []);

  return (
    // Keys pressed in the panel stay in it: the drawing behind would take them as shortcuts.
    <div className="cmdpalette-backdrop settings-backdrop" onMouseDown={onClose} onKeyDown={(e) => e.stopPropagation()} data-testid="settings-panel">
      <div ref={box} className="shortcuts-panel settings-panel" role="dialog" aria-modal="true" aria-label={t("settings.title")} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-panel-head">
          <h2>{t("settings.title")}</h2>
          <button className="shortcuts-panel-close" onClick={onClose} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="shortcuts-panel-body">
          <General />
          <Drawing />
          <Viewer3d />
          <Performance />
          <Privacy />
          <Section title={t("shortcuts.title")}>
            <button className="btn" data-testid="settings-shortcuts" onClick={onShortcuts}>
              {t("settings.openShortcuts")}
            </button>
          </Section>
        </div>
      </div>
    </div>
  );
}
