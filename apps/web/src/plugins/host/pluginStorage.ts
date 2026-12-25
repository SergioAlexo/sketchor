/**
 * Plugin key/value storage: localStorage, one namespace per plugin.
 *
 * A manifest id may contain dots but never a slash (`ID_RE` in core's
 * `plugin/manifest.ts`), so a slash after the id is what keeps the namespaces
 * apart. The old layout, `sketchor.plugin.<id>.<key>`, did not: `com.a` could
 * read, change and delete everything `com.a.b` had stored.
 */
const PREFIX = "sketchor.pluginData/";
const LEGACY_PREFIX = "sketchor.plugin.";
/** Set once the old entries have been handed out. No slash after the prefix, so no plugin can reach it. */
const MIGRATED = "sketchor.pluginDataMigrated.v1";

function storageKey(pluginId: string, key: string): string {
  return `${PREFIX}${pluginId}/${key}`;
}

function keysWith(prefix: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(prefix)) out.push(k);
  }
  return out;
}

export function readStorage(pluginId: string, key: string): unknown {
  const raw = localStorage.getItem(storageKey(pluginId, key));
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function writeStorage(pluginId: string, key: string, value: unknown): void {
  localStorage.setItem(storageKey(pluginId, key), JSON.stringify(value ?? null));
}

export function deleteStorage(pluginId: string, key: string): void {
  localStorage.removeItem(storageKey(pluginId, key));
}

export function storageKeys(pluginId: string): string[] {
  const prefix = storageKey(pluginId, "");
  return keysWith(prefix).map((k) => k.slice(prefix.length));
}

/**
 * Moves entries from the old layout to the new one, once, before any plugin
 * runs. Where an old entry could belong to several known plugins the longest id
 * gets it (the shorter one was the one able to look into the other's data).
 * An entry of no known plugin stays where it is: nothing reads it, and a plugin
 * installed later cannot claim it by choosing a matching id.
 */
export function migratePluginStorage(knownIds: readonly string[]): void {
  try {
    if (localStorage.getItem(MIGRATED) !== null) return;
    const ids = [...knownIds].sort((a, b) => b.length - a.length);
    let complete = true;
    for (const old of keysWith(LEGACY_PREFIX)) {
      const rest = old.slice(LEGACY_PREFIX.length);
      const id = ids.find((i) => rest.startsWith(`${i}.`));
      if (id === undefined) continue;
      if (!moveEntry(old, storageKey(id, rest.slice(id.length + 1)))) complete = false;
    }
    // An entry that didn't fit is tried again next time.
    if (complete) localStorage.setItem(MIGRATED, "1");
  } catch (err) {
    console.error("[plugins] could not move stored plugin data:", err);
  }
}

/** Removes before writing, since a nearly full store has no room for two copies; puts the entry back if that fails. */
function moveEntry(from: string, to: string): boolean {
  const value = localStorage.getItem(from);
  if (value === null) return true;
  localStorage.removeItem(from);
  if (localStorage.getItem(to) !== null) return true; // already written in the new layout, which is newer
  try {
    localStorage.setItem(to, value);
    return true;
  } catch {
    localStorage.setItem(from, value);
    return false;
  }
}
