import { useEffect, useRef, useState } from "react";
import { getSessions, isModelSession, restoreRecoveredTab } from "../state/store";
import { ORPHAN_AFTER_MS, createAutosaver, indexedDbRecoveryStore, orphaned, type RecoverableTab, type RecoverySnapshot } from "./recovery";

/** How often a dirty tab is written (ms); also the heartbeat that tells a later launch this window is alive. */
const INTERVAL_MS = 10_000;

function tabs(): RecoverableTab[] {
  return getSessions().map((s) => ({
    id: s.id,
    name: s.name,
    dirty: s.dirty,
    // Nothing to keep for a 3D model; a block editor's changes reach its parent tab when saved.
    skip: isModelSession(s) || !!s.blockEdit,
    revision: s.doc.revision,
    entityCount: s.doc.all().length,
    toJSON: () => s.doc.toJSON(),
  }));
}

/**
 * QA-01: keeps unsaved tabs in IndexedDB while they are open and, at launch, offers back what a crash, a killed
 * process or a power cut left behind. Restored tabs are unsaved copies ("(recovered)"), never written over the file.
 */
export function RecoveryBanner() {
  const [found, setFound] = useState<RecoverySnapshot[]>([]);
  const owner = useRef(typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `w${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    const store = indexedDbRecoveryStore;
    const saver = createAutosaver({ store, owner: owner.current });
    let alive = true;
    const look = async () => {
      try {
        await store.beat(owner.current, Date.now()); // before looking, so a second window is never mistaken for a dead one
        const [all, beats] = await Promise.all([store.all(), store.beats()]);
        if (alive) setFound((prev) => (prev.length > 0 ? prev : orphaned(all, beats, owner.current, Date.now())));
      } catch {
        /* no IndexedDB (private mode, blocked): recovery is off */
      }
    };
    void look();
    // A window that crashed a moment ago still counts as alive; look once more after its grace period has passed.
    const again = window.setTimeout(() => void look(), ORPHAN_AFTER_MS + 5_000);
    const tick = () => void saver.tick(tabs());
    const timer = window.setInterval(tick, INTERVAL_MS);
    const onHide = () => document.visibilityState === "hidden" && tick();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.clearTimeout(again);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  if (found.length === 0) return null;
  const forget = async (list: readonly RecoverySnapshot[]) => {
    for (const s of list) await indexedDbRecoveryStore.delete(s.id).catch(() => undefined);
    setFound([]);
  };
  const restore = async () => {
    const failed: RecoverySnapshot[] = [];
    for (const s of found) if (!restoreRecoveredTab(`${s.name} (recovered)`, s.json)) failed.push(s);
    await forget(found.filter((s) => !failed.includes(s)));
    setFound(failed);
  };
  return (
    <div className="import-banner warn" data-testid="recovery-banner">
      <span className="import-banner-summary">
        {found.length === 1 ? `Unsaved changes to "${found[0].name}" were found from a session that did not close properly.` : `Unsaved changes to ${found.length} drawings were found from a session that did not close properly.`}
      </span>
      <button className="btn sm" data-testid="recovery-restore" onClick={() => void restore()}>
        Restore as new tab{found.length === 1 ? "" : "s"}
      </button>
      <button className="btn ghost sm" data-testid="recovery-discard" onClick={() => void forget(found)}>
        Discard
      </button>
    </div>
  );
}
