/**
 * Where an Inventor assembly's part files come from: the folder beside it on the desktop, a folder the user picks, or
 * files dropped together. Only the names are collected here; a file is read when the assembly turns out to use it.
 */
import { isAndroidApp } from "../android/androidBridge";

export interface PartFolder {
  /** Paths below the folder, with "/" between folders. */
  files: string[];
  read(file: string): Promise<ArrayBuffer>;
}

export const isInventorPart = (name: string): boolean => /\.(ipt|iam)$/i.test(name);

/** Enough for any real project, small enough that picking a whole disk by mistake ends. */
const MAX_FILES = 50_000;

export interface FolderHandle {
  values(): AsyncIterable<{ kind: string; name: string }>;
}

/** Files with the path each has inside what was picked or dropped. */
export function folderOfFiles(files: readonly { path: string; file: () => Promise<Blob> | Blob }[]): PartFolder {
  const byPath = new Map(files.filter((f) => isInventorPart(f.path)).map((f) => [f.path, f.file]));
  return {
    files: [...byPath.keys()],
    read: async (path) => (await byPath.get(path)!()).arrayBuffer(),
  };
}

const ofPicked = (files: Iterable<File>): PartFolder => folderOfFiles([...files].map((f) => ({ path: f.webkitRelativePath || f.name, file: () => f })));

/** The Inventor files below a folder the user has opened. */
export async function folderOfHandle(root: FolderHandle): Promise<PartFolder> {
  const out: { path: string; file: () => Promise<Blob> }[] = [];
  const walk = async (dir: FolderHandle, prefix: string): Promise<void> => {
    for await (const item of dir.values()) {
      if (out.length >= MAX_FILES) return;
      if (item.kind === "directory") await walk(item as unknown as FolderHandle, `${prefix}${item.name}/`);
      else if (isInventorPart(item.name)) out.push({ path: prefix + item.name, file: () => (item as unknown as FileSystemFileHandle).getFile() });
    }
  };
  await walk(root, "");
  return folderOfFiles(out);
}

interface Invoke {
  core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
}
const tauri = (): Invoke | undefined => (window as unknown as { __TAURI__?: Invoke }).__TAURI__;

/** Desktop: the folder a file is in, with its subfolders. Null on the web, or when the folder cannot be listed. */
export async function folderBeside(path: string): Promise<PartFolder | null> {
  const app = tauri();
  const dir = /^(.*)[\\/][^\\/]*$/.exec(path)?.[1];
  if (!app || !dir) return null;
  try {
    const files = (await app.core.invoke("list_inventor_files_below", { dir })) as string[];
    return { files, read: async (file) => (await app.core.invoke("read_file_bytes", { path: `${dir}/${file}` })) as ArrayBuffer };
  } catch {
    return null;
  }
}

/** Asks for the folder with the parts (on Android, which has no folder picker, for the files). Null when cancelled. Call it from a click. */
export async function pickPartFolder(): Promise<PartFolder | null> {
  const pick = (window as unknown as { showDirectoryPicker?: (o: { mode: "read" }) => Promise<FolderHandle> }).showDirectoryPicker;
  if (pick && !isAndroidApp()) {
    try {
      return await folderOfHandle(await pick.call(window, { mode: "read" }));
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return null;
      throw err;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (!isAndroidApp() && "webkitdirectory" in input) input.webkitdirectory = true;
    input.onchange = () => resolve(input.files?.length ? ofPicked(input.files) : null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Everything in a drop, folders opened. Call it inside the drop event: the browser forgets the items right after. */
export function droppedFiles(data: DataTransfer): Promise<{ path: string; file: File }[]> {
  const entries = [...(data.items ?? [])].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
  const out: { path: string; file: File }[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (out.length >= MAX_FILES) return;
    if (entry.isFile) {
      if (prefix && !isInventorPart(entry.name)) return;
      const file = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no));
      out.push({ path: prefix + entry.name, file });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // `readEntries` hands over at most a hundred at a time.
    for (;;) {
      const some = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no));
      if (some.length === 0) return;
      for (const inner of some) await walk(inner, `${prefix}${entry.name}/`);
    }
  };
  const plain = [...data.files].map((file) => ({ path: file.name, file }));
  return entries.some((e) => e.isDirectory) ? Promise.all(entries.map((e) => walk(e, ""))).then(() => out) : Promise.resolve(plain);
}
