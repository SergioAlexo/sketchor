import { parseTtf, registerTtfFont } from "@sketchor/core";

/**
 * D-01: TrueType fonts the user loaded for text styles (`ttf:<family>`). Each is registered with core (so laser /
 * CAM SVG cuts that style's texts along the real letter outlines), added to `document.fonts` (so the canvas draws
 * it even when the font is not installed), and kept in IndexedDB so it is there after a reload. Every call fails
 * soft: a browser without IndexedDB just forgets the font at reload.
 */
const DB_NAME = "sketchor-fonts";
const STORE = "fonts";

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

function use(bytes: Uint8Array): { family: string } | { error: string } {
  const r = parseTtf(bytes);
  if (!r.font) return { error: r.error };
  registerTtfFont(r.font);
  try {
    const face = new FontFace(r.font.family, bytes.slice().buffer);
    void face.load().then((f) => document.fonts.add(f)).catch(() => undefined);
  } catch {
    // FontFace unavailable: the canvas falls back to the UI font; outlines still work.
  }
  return { family: r.font.family };
}

/** Reads a .ttf the user picked, makes it available and remembers it. */
export async function addFontFile(file: File): Promise<{ family: string } | { error: string }> {
  if (file.size > 32 * 1024 * 1024) return { error: "That font file is larger than 32 MB." };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const got = use(bytes);
  if ("error" in got) return got;
  const db = await openDb();
  if (db) {
    try {
      db.transaction(STORE, "readwrite").objectStore(STORE).put(bytes, got.family.toLowerCase());
    } catch {
      // Quota or a private window: the font works until reload.
    }
  }
  return got;
}

let loaded = false;

/** Registers every remembered font (once per page). */
export async function loadStoredFonts(): Promise<void> {
  if (loaded) return;
  loaded = true;
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return resolve();
        if (c.value instanceof Uint8Array) use(c.value);
        c.continue();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
