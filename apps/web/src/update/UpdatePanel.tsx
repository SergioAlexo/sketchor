import {
  applyUpdate,
  checkForUpdates,
  currentVersion,
  dismissUpdate,
  isTauri,
  resetUpdateState,
  setAutoUpdate,
  useUpdate,
} from "./updateService";
import { isAndroidApp } from "../android/androidBridge";
import { t } from "../i18n";
import { useGpuDrawing } from "../viewport/gpu/gpuDrawing";
import { isMetricsConfigured, setMetricsEnabled, useMetrics } from "../metrics/metrics";

/**
 * The update UI, in two pieces:
 *
 * - {@link UpdateButton} — a toolbar button that runs an explicit check and
 *   shows the result in a popover ("up to date", progress, errors).
 * - {@link UpdateBanner} — a strip under the toolbar that appears on its own
 *   when the silent start-up check finds something, so an available update is
 *   visible without hunting for it.
 *
 * Both drive the same {@link useUpdate} state, so starting a download from
 * one is reflected in the other.
 *
 * On the desktop the start-up check normally does all of this by itself, so
 * most of what's here is progress reporting for something already in motion.
 * The one state that needs the user is "downloaded": the update is on disk but
 * a tab is unsaved, so the restart is offered rather than taken.
 */

function formatMb(bytes: number): string {
  return t("update.mb", { size: (bytes / 1024 / 1024).toFixed(1) });
}

/** "12.4 MB of 31.0 MB (40%)" — degrades gracefully when there's no total. */
function progressText(received: number, total: number | null): string {
  if (!total) return formatMb(received);
  return t("update.progress", { received: formatMb(received), total: formatMb(total), percent: Math.round((received / total) * 100) });
}

export function UpdateButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { phase, version, notes, channel, received, total, message, autoUpdate } = useUpdate();
  const metricsEnabled = useMetrics((s) => s.enabled);
  const { enabled: gpuOn, failed: gpuFailed, setEnabled: setGpuOn } = useGpuDrawing();
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  const downloaded = phase === "downloaded";

  return (
    <div className="action-menu-wrap">
      <button
        className={`action action-labeled ${phase === "available" || downloaded ? "update-ready" : ""}`}
        title={
          downloaded
            ? t("update.downloaded", { version: version ?? "" })
            : phase === "available"
              ? t("update.available", { version: version ?? "" })
              : t("update.check", { version: currentVersion() })
        }
        data-testid="check-updates"
        onClick={() => {
          resetUpdateState();
          onToggle();
        }}
      >
        <svg viewBox="0 0 24 24" width="18" height="18">
          <path
            d="M12 3v11m0 0l-4-4m4 4l4-4"
            stroke="currentColor"
            strokeWidth="2"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" />
        </svg>
        {/* Spelled out rather than icon-only: an update button nobody can find
            is an update nobody installs. */}
        <span className="action-label">
          {busy
            ? phase === "checking"
              ? t("update.checking")
              : t("update.updating")
            : downloaded
              ? t("update.restart", { version: version ?? "" })
              : phase === "available"
                ? t("update.updateTo", { version: version ?? "" })
                : t("update.checkLabel")}
        </span>
        {(phase === "available" || downloaded) && <span className="update-dot" />}
      </button>

      {open && (
        <div className="action-menu update-menu" data-testid="update-menu">
          <div className="update-version">Sketchor {currentVersion()}</div>

          {phase === "available" ? (
            <>
              <div className="update-headline">{t("update.versionAvailable", { version: version ?? "" })}</div>
              {notes && <div className="update-notes">{notes}</div>}
              <button
                className="update-primary"
                data-testid="update-now"
                onClick={() => void applyUpdate()}
              >
                {channel === "install" ? t("update.now") : t("update.openPage")}
              </button>
              {channel === "install" && (
                <div className="update-sub">{t("update.nowNote")}</div>
              )}
            </>
          ) : phase === "downloading" ? (
            <>
              <div className="update-headline">{t("update.downloading", { version: version ?? "" })}</div>
              <div className="update-progress">
                <div
                  className="update-progress-fill"
                  style={{ width: total ? `${Math.min(100, (received / total) * 100)}%` : "100%" }}
                />
              </div>
              <div className="update-sub">{progressText(received, total)}</div>
            </>
          ) : downloaded ? (
            <>
              <div className="update-headline">{t("update.versionReady", { version: version ?? "" })}</div>
              <button className="update-primary" data-testid="update-restart" onClick={() => void applyUpdate()}>
                {t("update.restartNow")}
              </button>
              {/* It got this far unattended and then stopped, which only happens
                  when a tab is unsaved — say why rather than looking stalled. */}
              <div className="update-sub">
                {t("update.waiting")}
              </div>
            </>
          ) : phase === "installing" || phase === "ready" ? (
            <>
              <div className="update-headline">{t("update.installing", { version: version ?? "" })}</div>
              <div className="update-sub">{t("update.willRestart")}</div>
            </>
          ) : phase === "checking" ? (
            <div className="update-headline">{t("update.checkingUpdates")}</div>
          ) : phase === "up-to-date" ? (
            <div className="update-headline" data-testid="update-uptodate">
              {t("update.upToDate")}
            </div>
          ) : phase === "error" ? (
            <>
              <div className="update-headline">{t("update.checkFailed")}</div>
              <div className="update-sub">{message}</div>
              <button className="update-primary" onClick={() => void checkForUpdates()}>
                {t("update.tryAgain")}
              </button>
            </>
          ) : (
            <button
              className="update-primary"
              data-testid="update-check"
              onClick={() => void checkForUpdates()}
              disabled={busy}
            >
              {t("update.checkLabel")}
            </button>
          )}

          {/* Only the desktop build can install anything by itself. */}
          {isTauri() && !isAndroidApp() && (
            <label className="update-auto" title={t("update.autoTitle")}>
              <input
                type="checkbox"
                data-testid="update-auto"
                checked={autoUpdate}
                onChange={(e) => setAutoUpdate(e.target.checked)}
              />
              {t("update.auto")}
            </label>
          )}

          <label className="update-auto" title={gpuFailed ? t("gpu.failed", { reason: gpuFailed }) : t("gpu.title")}>
            <input
              type="checkbox"
              data-testid="gpu-drawing"
              checked={gpuOn}
              onChange={(e) => setGpuOn(e.target.checked)}
            />
            {gpuFailed ? t("gpu.unavailable") : t("gpu.label")}
          </label>

          {/* The usage-statistics switch lives here because this popover is
              the closest thing to a settings panel; see metrics/metrics.ts. */}
          {isMetricsConfigured() && (
            <label
              className="update-auto"
              title={t("metrics.title")}
            >
              <input
                type="checkbox"
                data-testid="metrics-enabled"
                checked={metricsEnabled}
                onChange={(e) => setMetricsEnabled(e.target.checked)}
              />
              {t("metrics.send")}
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export function UpdateBanner() {
  const { phase, version, channel, received, total, dismissed } = useUpdate();
  const busy = phase === "downloading" || phase === "installing" || phase === "ready";
  const downloaded = phase === "downloaded";
  if (dismissed || (phase !== "available" && !busy && !downloaded)) return null;

  // An update that downloaded itself and then stopped is waiting on unsaved
  // work — the banner is where the user gets told, and gets the restart.
  if (downloaded) {
    return (
      <div className="update-banner" data-testid="update-banner">
        <span className="update-banner-text">
          {t("update.bannerDownloaded", { version: version ?? "" })}
        </span>
        <button className="update-primary" data-testid="banner-restart" onClick={() => void applyUpdate()}>
          {t("update.restartNow")}
        </button>
        <button className="update-later" onClick={dismissUpdate}>
          {t("update.later")}
        </button>
      </div>
    );
  }

  return (
    <div className="update-banner" data-testid="update-banner">
      {busy ? (
        <span className="update-banner-text">
          {phase === "downloading"
            ? t("update.bannerDownloading", { version: version ?? "", progress: progressText(received, total) })
            : t("update.bannerInstalling", { version: version ?? "" })}
        </span>
      ) : (
        <>
          <span className="update-banner-text">
            {t("update.bannerAvailable", { version: version ?? "", current: currentVersion() })}
          </span>
          <button className="update-primary" data-testid="banner-update-now" onClick={() => void applyUpdate()}>
            {channel === "install" ? t("update.now") : t("update.download")}
          </button>
          <button className="update-later" onClick={dismissUpdate}>
            {t("update.later")}
          </button>
        </>
      )}
    </div>
  );
}
