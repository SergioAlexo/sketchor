import { useEffect, useRef, useState } from "react";
import { PERMISSIONS, type Permission, type PluginManifest, type SignedBundle } from "@sketchor/core";
import { installBundle, uninstall, updateGrants, type InstallDecision, type InstallPromptInfo } from "./host/install";
import { listInstalled, onInstalledChange, type InstalledPlugin } from "./host/pluginStore";
import { BUILTIN_MANIFESTS } from "./builtins/manifests";
import { parseThemeFileText } from "../theme/themeFileInstall";
import { installThemeBundle, listInstalledThemes, onThemesChange, uninstallThemePlugin } from "../theme/installedThemes";
import { useTheme } from "../theme/themeStore";
import {
  fetchRegistry,
  installFromRegistry,
  withStatus,
  type RegistryEntry,
  type RegistryListing,
} from "./host/registry";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * The plugins manager: installed third-party plugins, the permissions each was
 * granted (revocable), uninstall, and "Install from file…". Installing routes
 * through {@link installBundle}, which refuses anything unsigned, tampered, or
 * version-incompatible before this panel ever shows its approval prompt.
 */

const permissionLabels = (): Record<Permission, string> => ({
  "read-document": t("plugins.perm.read"),
  "write-document": t("plugins.perm.write"),
  network: t("plugins.perm.network"),
  storage: t("plugins.perm.storage"),
  filesystem: t("plugins.perm.filesystem"),
});

interface PendingPrompt {
  info: InstallPromptInfo;
  resolve: (decision: InstallDecision) => void;
}

type PluginOrigin = "bundled" | "registry" | "file";

const originLabels = (): Record<PluginOrigin, string> => ({
  bundled: t("plugins.origin.bundled"),
  registry: t("plugins.origin.registry"),
  file: t("plugins.origin.file"),
});

interface PluginRow {
  manifest: PluginManifest;
  origin: PluginOrigin;
  granted: Permission[];
  /** Bundled first-party plugins can't be uninstalled or have grants revoked. */
  managed: boolean;
}

/** First-party bundled plugins followed by installed third-party ones, each tagged with its source. */
function buildRows(installed: InstalledPlugin[]): PluginRow[] {
  return [
    ...BUILTIN_MANIFESTS.map(
      (m): PluginRow => ({ manifest: m, origin: "bundled", granted: m.permissions ?? [], managed: false }),
    ),
    ...installed.map(
      (p): PluginRow => ({
        manifest: p.manifest,
        origin: p.origin ?? "file",
        granted: p.granted,
        managed: true,
      }),
    ),
  ];
}

export function PluginsPanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<"installed" | "browse">("installed");
  const [installed, setInstalled] = useState<InstalledPlugin[]>(() => listInstalled());
  const [pending, setPending] = useState<PendingPrompt | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [registry, setRegistry] = useState<RegistryEntry[] | null>(null);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [themes, setThemes] = useState(() => listInstalledThemes());
  const themeSetting = useTheme((s) => s.setting);
  const setThemeSetting = useTheme((s) => s.setSetting);

  useEffect(() => onInstalledChange(() => setInstalled(listInstalled())), []);
  useEffect(() => onThemesChange(() => setThemes(listInstalledThemes())), []);

  // Load the registry the first time the Browse tab is opened.
  useEffect(() => {
    if (tab !== "browse" || registry !== null) return;
    fetchRegistry()
      .then(setRegistry)
      .catch((err) => setRegistryError(err instanceof Error ? err.message : String(err)));
  }, [tab, registry]);

  const promptFor = (info: InstallPromptInfo) => new Promise<InstallDecision>((resolve) => setPending({ info, resolve }));

  const onPickFile = async (file: File) => {
    setNotice(null);
    let bundle: SignedBundle;
    try {
      const text = await file.text();
      const parsed: unknown = JSON.parse(text);
      const asTheme = parseThemeFileText(text);
      if (asTheme.ok || !asTheme.notATheme) {
        // Theme-only bundles carry no code, so they install unsigned (TH-02) — after an explicit confirm.
        if (!asTheme.ok) return setNotice(t("theme.notInstalled", { reason: asTheme.reason }));
        const names = asTheme.titles.join(", ");
        if (!window.confirm(t("plugins.confirmThemes", { names, count: asTheme.titles.length }))) {
          return setNotice(t("plugins.declined"));
        }
        installThemeBundle(asTheme.bundle);
        return setNotice(t("plugins.themeInstalled", { names }));
      }
      bundle = parsed as SignedBundle;
    } catch {
      setNotice(t("plugins.notABundle"));
      return;
    }
    const result = await installBundle(bundle, promptFor);
    setPending(null);
    setNotice(result.ok ? t("plugins.installedName", { name: result.pluginId }) : t("theme.notInstalled", { reason: result.reason }));
  };

  const onInstallFromRegistry = async (entry: RegistryEntry) => {
    setNotice(null);
    const result = await installFromRegistry(entry, promptFor);
    setPending(null);
    setNotice(result.ok ? t("plugins.installedName", { name: result.pluginId }) : t("theme.notInstalled", { reason: result.reason }));
  };

  const toggleGrant = (id: string, granted: Permission[], perm: Permission) => {
    const next = granted.includes(perm) ? granted.filter((p) => p !== perm) : [...granted, perm];
    void updateGrants(id, next);
  };

  const rows = buildRows(installed);

  return (
    <aside className="diagpanel dock-left" data-testid="plugins-panel">
      <div className="diagpanel-header">
        <span>{t("plugins.heading")}</span>
        <button className="btn ghost" onClick={onClose} title={t("common.hidePanel")}>
          ✕
        </button>
      </div>

      <div className="filexplorer-toolbar">
        <div className="filexplorer-toggle" role="group" aria-label={t("plugins.view")}>
          <button className={tab === "installed" ? "active" : ""} onClick={() => setTab("installed")} data-testid="plugins-tab-installed">
            {t("plugins.installed")}
          </button>
          <button className={tab === "browse" ? "active" : ""} onClick={() => setTab("browse")} data-testid="plugins-tab-browse">
            {t("plugins.browse")}
          </button>
        </div>
      </div>

      {tab === "installed" && (
        <div className="diagpanel-actions">
          <button className="btn primary" onClick={() => fileRef.current?.click()} data-testid="install-plugin">
            {t("plugins.installFile")}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onPickFile(f);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {notice && <div className="diagpanel-empty" data-testid="plugins-notice">{notice}</div>}

      {tab === "installed" && themes.length > 0 && (
        <div className="diagpanel-list" data-testid="installed-themes">
          {themes.map((theme) => (
            <div key={theme.key} className="plugin-row" data-testid={`theme-${theme.key}`}>
              <div className="plugin-row-head">
                <strong>{theme.title}</strong>
                <span className="plugin-origin origin-file" title={t("plugins.themeNote")}>{t("theme.unsigned")}</span>
                <button className="btn ghost sm" disabled={themeSetting === `custom:${theme.key}`} onClick={() => setThemeSetting(`custom:${theme.key}`)}>
                  {themeSetting === `custom:${theme.key}` ? t("plugins.inUse") : t("common.apply")}
                </button>
                <button
                  className="btn ghost sm"
                  onClick={() => {
                    if (themeSetting === `custom:${theme.key}`) setThemeSetting("system");
                    uninstallThemePlugin(theme.pluginId);
                  }}
                >
                  {t("common.remove")}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "installed" ? (
        <div className="diagpanel-list">
          {rows.map((row) => {
            const requested = row.manifest.permissions ?? [];
            return (
              <div key={row.manifest.id} className="plugin-row" data-testid={`plugin-${row.manifest.id}`}>
                <div className="plugin-row-head">
                  <strong>{coreText(row.manifest.name)}</strong>
                  <span className="plugin-row-ver">v{row.manifest.version}</span>
                  <span
                    className={`plugin-origin origin-${row.origin}`}
                    data-testid={`plugin-origin-${row.manifest.id}`}
                    title={
                      row.origin === "bundled"
                        ? t("plugins.fromBundled")
                        : row.origin === "registry"
                          ? t("plugins.fromRegistry")
                          : t("plugins.fromFile")
                    }
                  >
                    {originLabels()[row.origin]}
                  </span>
                  {row.managed && (
                    <button
                      className="btn ghost sm"
                      onClick={() => uninstall(row.manifest.id)}
                      data-testid={`uninstall-${row.manifest.id}`}
                    >
                      {t("plugins.uninstall")}
                    </button>
                  )}
                </div>
                {row.manifest.publisher && <div className="plugin-row-pub">{row.manifest.publisher}</div>}
                <div className="plugin-perms">
                  {requested.length === 0 ? (
                    <span className="plugin-perm-none">{t("plugins.noPermissions")}</span>
                  ) : (
                    requested.map((perm) => (
                      <label key={perm} className={`plugin-perm${row.managed ? "" : " disabled"}`}>
                        <input
                          type="checkbox"
                          checked={row.granted.includes(perm)}
                          disabled={!row.managed}
                          onChange={() => toggleGrant(row.manifest.id, row.granted, perm)}
                        />
                        {permissionLabels()[perm]}
                      </label>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <BrowseList
          entries={registry}
          error={registryError}
          onInstall={onInstallFromRegistry}
        />
      )}

      {pending && (
        <InstallPromptDialog
          info={pending.info}
          onDecision={(decision) => pending.resolve(decision)}
        />
      )}
    </aside>
  );
}

function BrowseList({
  entries,
  error,
  onInstall,
}: {
  entries: RegistryEntry[] | null;
  error: string | null;
  onInstall: (entry: RegistryEntry) => void;
}) {
  if (error) return <div className="diagpanel-empty">{t("plugins.registryFailed", { error })}</div>;
  if (entries === null) return <div className="diagpanel-empty">{t("plugins.registryLoading")}</div>;
  if (entries.length === 0) return <div className="diagpanel-empty">{t("plugins.registryEmpty")}</div>;

  const listings: RegistryListing[] = withStatus(entries);
  return (
    <div className="diagpanel-list">
      {listings.map((entry) => (
        <div key={entry.id} className="plugin-row" data-testid={`registry-${entry.id}`}>
          <div className="plugin-row-head">
            <strong>{entry.name}</strong>
            <span className="plugin-row-ver">v{entry.version}</span>
            {entry.updateAvailable ? (
              <button className="btn primary sm" onClick={() => onInstall(entry)} data-testid={`update-${entry.id}`}>
                {t("update.updateTo", { version: entry.version })}
              </button>
            ) : entry.installedVersion ? (
              <button className="btn ghost sm" disabled>
                {t("plugins.installed")}
              </button>
            ) : (
              <button className="btn primary sm" onClick={() => onInstall(entry)} data-testid={`install-${entry.id}`}>
                {t("plugins.install")}
              </button>
            )}
          </div>
          {entry.publisher && <div className="plugin-row-pub">{entry.publisher}</div>}
          {entry.description && <div className="plugin-row-desc">{entry.description}</div>}
        </div>
      ))}
    </div>
  );
}

function InstallPromptDialog({
  info,
  onDecision,
}: {
  info: InstallPromptInfo;
  onDecision: (decision: InstallDecision) => void;
}) {
  const [grants, setGrants] = useState<Permission[]>(info.permissions);

  const toggle = (perm: Permission) =>
    setGrants((g) => (g.includes(perm) ? g.filter((p) => p !== perm) : [...g, perm]));

  return (
    <div className="cmdpalette-backdrop" data-testid="install-prompt">
      <div className="install-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{t("plugins.confirmInstall", { name: info.manifest.name })}</h3>
        <div className="install-signer">
          <div>{info.manifest.publisher ?? t("plugins.unknownPublisher")}</div>
          <div className="install-fingerprint">
            {t("plugins.signedBy")}{" "}<code>{info.fingerprint}</code>
            {info.alreadyTrusted ? t("plugins.trusted") : t("plugins.newKey")}
          </div>
        </div>

        {info.permissions.length > 0 ? (
          <>
            <p className="install-perm-caption">{t("plugins.requesting")}</p>
            <div className="plugin-perms">
              {PERMISSIONS.filter((perm) => info.permissions.includes(perm)).map((perm) => (
                <label key={perm} className="plugin-perm">
                  <input type="checkbox" checked={grants.includes(perm)} onChange={() => toggle(perm)} />
                  {permissionLabels()[perm]}
                </label>
              ))}
            </div>
          </>
        ) : (
          <p className="install-perm-caption">{t("plugins.requestsNone")}</p>
        )}

        <div className="install-actions">
          <button className="btn ghost" onClick={() => onDecision({ approve: false, grantedPermissions: [] })}>
            {t("common.cancel")}
          </button>
          <button
            className="btn primary"
            data-testid="install-approve"
            onClick={() => onDecision({ approve: true, grantedPermissions: grants })}
          >
            {t("plugins.trustInstall")}
          </button>
        </div>
      </div>
    </div>
  );
}
