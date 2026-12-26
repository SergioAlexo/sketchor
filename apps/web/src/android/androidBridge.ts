import { formatOf } from "../io/formats";
import { t } from "../i18n";

/**
 * Android only: the web half of `MainActivity.kt`, which exposes
 * `window.SketchorAndroid`. Things a WebView cannot do by itself:
 *
 *  - receive a file from "Open with" / "Share" (the activity copies it into the
 *    app cache; we read it and load it like a dropped file, so every format
 *    the app reads works);
 *  - save one (`<a download>` does nothing in a WebView, so bytes go to the
 *    system's "Save to..." dialog).
 *
 * `window.print()` does nothing there either; `printPage` covers that.
 *
 * On every other platform the global is absent and all of this is inert.
 */

export interface SketchorAndroid {
  /** JSON `[{name, path}]` of files waiting to be opened; each is returned once. */
  takeOpenedFiles(): string;
  saveFile(id: string, name: string, mime: string, base64: string): void;
  print(jobName: string): void;
}

type AndroidWindow = Window & {
  SketchorAndroid?: SketchorAndroid;
  __sketchorSaved?: (id: string, savedName: string | null) => void;
};

const bridge = (): SketchorAndroid | undefined =>
  typeof window === "undefined" ? undefined : (window as AndroidWindow).SketchorAndroid;

export const isAndroidApp = (): boolean => bridge() !== undefined;

/**
 * `accept` for a file input. Android filters by MIME type and knows none for
 * .dxf, .dwg, .step..., which would grey those files out, so it filters nothing.
 */
export const pickerAccept = (accept: string): string => (isAndroidApp() ? "" : accept);

/** Prints the current page: the system dialog on Android, `window.print()` elsewhere. */
export function printPage(jobName: string): void {
  const api = bridge();
  if (api) api.print(jobName);
  else window.print();
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const waiting = new Map<string, (savedName: string | null) => void>();
let nextId = 0;

/** Opens the system save dialog. Resolves to the saved file's name, or null if cancelled or failed. */
export async function androidSave(name: string, data: Blob | Uint8Array | string): Promise<string | null> {
  const api = bridge();
  if (!api) return null;
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart]);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  (window as AndroidWindow).__sketchorSaved = (id, savedName) => {
    waiting.get(id)?.(savedName);
    waiting.delete(id);
  };
  const id = String(++nextId);
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    api.saveFile(id, name, blob.type || "application/octet-stream", toBase64(bytes));
  });
}

/**
 * Exports all over the app (images, themes, patterns, plugin files) save with
 * `<a download href="blob:...">`. Rather than change each, route those clicks here.
 * The blob is remembered at creation because callers revoke the URL right away.
 */
function routeDownloads(): void {
  const blobs = new Map<string, Blob>();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    const url = create(obj);
    if (obj instanceof Blob) blobs.set(url, obj);
    return url;
  };
  URL.revokeObjectURL = (url: string) => {
    blobs.delete(url);
    revoke(url);
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    const data = this.download ? blobs.get(this.href) : undefined;
    if (data) void androidSave(this.download, data);
    else if (this.download && this.href.startsWith("data:")) {
      const name = this.download;
      void fetch(this.href).then((r) => r.blob()).then((b) => androidSave(name, b));
    } else click.call(this);
  };
}

export interface OpenedFile {
  name: string;
  path: string;
}

/** Loads whatever the activity has waiting. `open` and `fail` are injected so this tests without the app. */
export async function openWaitingFiles(
  read: (path: string) => Promise<ArrayBuffer>,
  open: (name: string, file: File) => Promise<void>,
  fail: (message: string) => void,
): Promise<void> {
  const api = bridge();
  if (!api) return;
  for (const { name, path } of JSON.parse(api.takeOpenedFiles()) as OpenedFile[]) {
    if (!formatOf(name)) {
      fail(t("notice.unknownFormat", { name }));
      continue;
    }
    try {
      await open(name, new File([await read(path)], name));
    } catch (err) {
      fail(t("notice.couldNotOpen", { name, error: (err as Error).message ?? err }));
    }
  }
}

export function initAndroid(): void {
  if (!isAndroidApp()) return;
  // Newer WebViews expose these, but the activity implements none of them. Without
  // them every open and save takes the fallback that works here.
  for (const name of ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"]) {
    Object.defineProperty(window, name, { value: undefined, configurable: true });
  }
  routeDownloads();
  // The Back button asks this first (MainActivity.kt); false lets it leave the app.
  void import("../viewer/viewerBack").then(({ viewerBack }) => Object.assign(window, { __sketchorBack: viewerBack }));
  const run = async () => {
    const [{ invoke }, { loadDrawingFile }, { useApp }] = await Promise.all([
      import("@tauri-apps/api/core"),
      import("../io/drawingFile"),
      import("../state/store"),
    ]);
    await openWaitingFiles(
      (path) => invoke<ArrayBuffer>("read_file_bytes", { path }),
      loadDrawingFile,
      (message) => useApp.getState().setSaveNotice({ kind: "error", message, at: Date.now() }),
    );
  };
  // Fired by the activity when a file arrives while the app is already running.
  window.addEventListener("sketchor-open", () => void run());
  void run();
}
