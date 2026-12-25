import { parseShx, parseTtf, registerShxFont, registerTtfFont } from "@sketchor/core";
import { t } from "../i18n";

/**
 * D-01: fonts the user loaded for text styles - TrueType (`ttf:<family>`) and SHX shape fonts (`shx:<file name>`).
 * Each is registered with core (so laser / CAM SVG and TXTEXP use the real lettering), a TrueType font is added to `document.fonts` (so the canvas draws
 * it even when the font is not installed), and all are kept in IndexedDB (key `ttf:` / `shx:` + name) so they are
 * there after a reload. Every call fails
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

function useShx(name: string, bytes: Uint8Array): { family: string } | { error: string } {
  const r = parseShx(bytes);
  if (!r.font) return { error: r.error };
  registerShxFont(name, r.font);
  return { family: name };
}

/** Reads a .ttf or .shx the user picked, makes it available and remembers it. `font` is the style value to use. */
export async function addFontFile(file: File): Promise<{ family: string; font: string } | { error: string }> {
  if (file.size > 32 * 1024 * 1024) return { error: t("textstyles.tooLarge") };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const shx = /\.shx$/i.test(file.name);
  const got = shx ? useShx(file.name.replace(/\.shx$/i, "").toLowerCase(), bytes) : use(bytes);
  if ("error" in got) return got;
  const key = `${shx ? "shx" : "ttf"}:${got.family.toLowerCase()}`;
  const db = await openDb();
  if (db) {
    try {
      db.transaction(STORE, "readwrite").objectStore(STORE).put(bytes, key);
    } catch {
      // Quota or a private window: the font works until reload.
    }
  }
  return { family: got.family, font: `${shx ? "shx" : "ttf"}:${got.family}` };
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
        const key = String(c.key);
        if (c.value instanceof Uint8Array) {
          if (key.startsWith("shx:")) useShx(key.slice(4), c.value);
          else use(c.value);
        }
        c.continue();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
