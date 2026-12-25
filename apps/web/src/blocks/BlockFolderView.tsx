import { useCallback, useEffect, useRef, useState } from "react";
import { blocksFromFile, entitiesToSvg, entryPreview, type FileBlocks, type LibraryEntry } from "@sketchor/core";
import { doc, useApp } from "../state/store";
import { AUTO_READ_BYTES, desktopInvoke, folderFromPath, listBlockFolder, loadRemembered, pickBlockFolder, readBlockFile, remember, toggleFavourite, type BlockFileRef, type BlockFolder, type Outcome } from "./blockFolder";
import { endBlockDrag, startBlockDrag } from "./blockDrag";
import { t } from "../i18n";

/** Rows beyond this wait for a narrower search: a parts folder can hold thousands of files. */
const MAX_ROWS = 200;
type Loaded = FileBlocks & { error?: string };

/**
 * B-06: the block library's "Folder" source. Lists the DXF / .sketchor files of one folder and the files starred as
 * favourites; each file offers the whole drawing as a block plus the blocks it defines. A file is read when its row
 * scrolls into view, never the whole folder up front.
 */
export function BlockFolderView({ query, onInsert }: { query: string; onInsert: (entry: LibraryEntry, redefine?: boolean) => void }) {
  const [folder, setFolder] = useState<BlockFolder | null>(null);
  const [favourites, setFavourites] = useState<BlockFileRef[]>([]);
  const [listing, setListing] = useState<Outcome<BlockFileRef[]> | null>(null);
  const [note, setNote] = useState("");
  const explorerDir = useApp((s) => s.fileBrowserDesktopDir);
  const [typed, setTyped] = useState("");
  const desktop = !!desktopInvoke();
  const canPick = typeof (window as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function";
  // Only the newest listing may land: a slow network folder must not overwrite the one chosen after it.
  const turn = useRef(0);

  const list = useCallback(async (f: BlockFolder, ask: boolean) => {
    const mine = ++turn.current;
    setListing(null);
    const r = await listBlockFolder(f, ask);
    if (mine === turn.current) setListing(r);
  }, []);

  useEffect(() => {
    let live = true;
    void loadRemembered().then((r) => {
      if (!live) return;
      setFavourites(r.favourites);
      if (r.folder) {
        setFolder(r.folder);
        void list(r.folder, false);
      }
    });
    return () => {
      live = false;
      turn.current++;
    };
  }, [list]);

  const choose = async (f: BlockFolder | null) => {
    if (!f) return;
    setFolder(f);
    void list(f, true);
    if (!(await remember("folder", f))) setNote(t("blockfolder.notRemembered"));
  };
  const star = async (file: BlockFileRef) => {
    const next = await toggleFavourite(favourites, file);
    setFavourites(next);
    if (!(await remember("favourites", next))) setNote(t("blockfolder.favouritesFailed"));
  };

  const q = query.trim().toLowerCase();
  const match = (f: BlockFileRef) => f.name.toLowerCase().includes(q);
  const files = listing?.ok ? listing.value.filter(match) : [];
  const favs = favourites.filter(match);
  const rows = (items: BlockFileRef[], group: string) =>
    items.slice(0, MAX_ROWS).map((f, i) => (
      <FileRow key={`${group}|${f.path ?? f.name}|${f.mtime ?? ""}|${f.path ? "" : i}`} file={f} favourite={group === "fav" || favourites.some((x) => (f.path !== undefined ? x.path === f.path : !!x.handle && x.name === f.name))} onStar={() => void star(f)} onInsert={onInsert} />
    ));

  return (
    <div data-testid="blocklib-folder-view">
      <div style={{ display: "flex", gap: 4, padding: "0 8px 4px", flexWrap: "wrap", alignItems: "center" }}>
        {canPick && (
          <button className="btn ghost sm" data-testid="blocklib-pick-folder" onClick={() => void pickBlockFolder().then(choose)}>
            {t("blockfolder.choose")}
          </button>
        )}
        {folder && (
          <button className="btn ghost sm" data-testid="blocklib-refresh-folder" title={folder.path ?? folder.name} onClick={() => void list(folder, true)}>
            {t("blockfolder.refresh")}
          </button>
        )}
      </div>
      {desktop && (
        <form
          style={{ display: "flex", gap: 4, padding: "0 8px 4px" }}
          onSubmit={(e) => {
            e.preventDefault();
            void choose(folderFromPath(typed || (explorerDir ?? "")));
          }}
        >
          <input value={typed} placeholder={explorerDir ?? t("blockfolder.path")} data-testid="blocklib-folder-path" style={{ flex: 1, minWidth: 0 }} onChange={(e) => setTyped(e.target.value)} />
          <button className="btn ghost sm" type="submit">{t("common.open")}</button>
        </form>
      )}
      {!canPick && !desktop && <div className="straighten-hint" style={{ padding: 8 }}>{t("blockfolder.unsupported")}</div>}
      {note && <div className="straighten-hint" style={{ padding: "0 8px" }}>{note}</div>}
      {favs.length > 0 && <div className="straighten-hint" style={{ padding: "6px 8px 0" }}>{t("blockfolder.favourites")}</div>}
      {rows(favs, "fav")}
      {folder && <div className="straighten-hint" style={{ padding: "6px 8px 0" }} title={folder.path}>{folder.name}</div>}
      {folder && !listing && <div className="straighten-hint" style={{ padding: 8 }}>{t("common.reading")}</div>}
      {folder && listing && !listing.ok && (
        <div className="straighten-hint" style={{ padding: 8 }} data-testid="blocklib-folder-problem">
          {listing.message}{" "}
          {listing.reason === "ask" && <button className="btn ghost sm" onClick={() => void list(folder, true)}>{t("blockfolder.allow")}</button>}
        </div>
      )}
      {listing?.ok && files.length === 0 && <div className="straighten-hint" style={{ padding: 8 }}>{q ? t("blockfolder.noMatch") : t("blockfolder.empty")}</div>}
      {rows(files, "dir")}
      {files.length > MAX_ROWS && <div className="straighten-hint" style={{ padding: 8 }}>{t("blockfolder.more", { count: files.length - MAX_ROWS })}</div>}
    </div>
  );
}

function FileRow({ file, favourite, onStar, onInsert }: { file: BlockFileRef; favourite: boolean; onStar: () => void; onInsert: (entry: LibraryEntry, redefine?: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ loaded?: Loaded; problem?: { reason: "ask" | "gone"; message: string } }>({});
  const [open, setOpen] = useState(false);

  const load = useCallback(
    async (ask: boolean) => {
      const r = await readBlockFile(file, ask ? { ask: true } : { maxBytes: AUTO_READ_BYTES });
      setState(r.ok ? { loaded: blocksFromFile(file.name, r.value) } : { problem: r });
    },
    // The row is keyed by the file, so its first `file` is the right one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      void load(false);
    });
    seen.observe(el);
    return () => seen.disconnect();
  }, [load]);

  const { loaded, problem } = state;
  const whole = loaded?.whole;
  const hint = problem?.message ?? loaded?.error ?? (loaded && !whole && loaded.blocks.length === 0 ? t("blocks.nothingToInsert") : "");
  return (
    <div ref={ref} data-testid={`blocklib-file-${file.name}`}>
      <div className="fill-row" style={{ padding: "4px 8px", alignItems: "center", gap: 8 }}>
        <Thumb entry={whole} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ overflow: "hidden", textOverflow: "ellipsis" }} title={file.path ?? file.name}>{file.name}</div>
          {hint && <div className="straighten-hint">{hint}</div>}
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {whole && <InsertButtons entry={whole} onInsert={onInsert} />}
            {problem?.reason === "ask" && <button className="btn ghost sm" onClick={() => void load(true)}>{t("blockfolder.read")}</button>}
            {loaded && loaded.blocks.length > 0 && (
              <button className="btn ghost sm" onClick={() => setOpen(!open)}>
                {open ? t("blockfolder.hideBlocks") : t("blocks.count", { count: loaded.blocks.length })}
              </button>
            )}
            <button className="btn ghost sm" title={favourite ? t("blockfolder.unstar") : t("blockfolder.star")} onClick={onStar}>
              {favourite ? "★" : "☆"}
            </button>
          </div>
        </div>
      </div>
      {open &&
        loaded?.blocks.map((b) => (
          <div key={b.def.name} className="fill-row" style={{ padding: "2px 8px 2px 24px", alignItems: "center", gap: 8 }}>
            <Thumb entry={b} />
            <div style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }} title={b.def.description}>{b.def.name}</div>
            <InsertButtons entry={b} onInsert={onInsert} />
          </div>
        ))}
    </div>
  );
}

/** Insert keeps the drawing's own block of that name; Redefine brings in the file's version. */
function InsertButtons({ entry, onInsert }: { entry: LibraryEntry; onInsert: (entry: LibraryEntry, redefine?: boolean) => void }) {
  useApp((s) => s.revision);
  return (
    <>
      <button className="btn ghost sm" onClick={() => onInsert(entry)}>{t("blocks.insert")}</button>
      {doc.hasRecord("blocks", entry.def.name) && (
        <button className="btn ghost sm" title={t("blockfolder.redefineTitle")} onClick={() => onInsert(entry, true)}>
          {t("blocks.redefine")}
        </button>
      )}
    </>
  );
}

function Thumb({ entry }: { entry?: LibraryEntry }) {
  const box = { width: 56, height: 56, flex: "none" } as const;
  const [svg, setSvg] = useState("");
  useEffect(() => setSvg(entry ? entitiesToSvg(entryPreview(entry), { size: 56 }) : ""), [entry]);
  if (!entry) return <div style={box} />;
  return (
    <div
      style={{ ...box, cursor: "grab" }}
      draggable
      title={t("blocks.drag")}
      onDragStart={(e) => startBlockDrag(e.dataTransfer, { name: entry.def.name, entry })}
      onDragEnd={endBlockDrag}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
