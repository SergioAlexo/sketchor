import { pickerAccept } from "../android/androidBridge";
import { useMemo, useRef, useState } from "react";
import {
  blocksFromFile,
  blockCountCsv,
  blockCountTable,
  blockPreviewEntities,
  instancesOf,
  planPurge,
  planReplaceBlock,
  purgeCandidates,
  entitiesToSvg,
  evaluateDynamic,
  instanceCounts,
  SHIPPED_CATEGORY,
  shippedLibrary,
  libraryEntry,
  planLibraryImport,
  type BlockDefinition,
  type Command,
  type LibraryEntry,
} from "@sketchor/core";
import { beginBlockEdit, bus, doc, isBlockBeingEdited, useApp } from "../state/store";
import { downloadText } from "./download";
import { addToLibrary, loadLibrary, removeFromLibrary, setLibraryTags } from "./libraryStore";
import { filterLibrary, libraryTags, parseTags } from "@sketchor/core";
import { installBlockPack, loadContributedBlocks } from "./packStore";
import { endBlockDrag, startBlockDrag, type DraggedBlock } from "./blockDrag";
import { BlockFolderView } from "./BlockFolderView";
import { t, tOr } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * The block library (B-06, Ctrl+3). "This drawing" lists the definitions with
 * thumbnails and instance counts; "Library" holds favourites that follow the
 * user across drawings (and files added from disk); "Folder" lists the
 * drawing files of a folder and favourite files. Clicking Insert activates
 * the Insert tool with that block, importing it first when it is not yet in
 * the drawing.
 */
const OTHER_CATEGORY = "Other";

export function BlockLibraryPanel({ onClose }: { onClose: () => void }) {
  const revision = useApp((s) => s.revision);
  const setTool = useApp((s) => s.setTool);
  const setInsert = useApp((s) => s.setInsertSettings);
  const [source, setSource] = useState<"drawing" | "library" | "folder" | "sketchor">("drawing");
  const [query, setQuery] = useState("");
  const [library, setLibrary] = useState<LibraryEntry[]>(() => loadLibrary());
  const [note, setNote] = useState("");
  const [showCount, setShowCount] = useState(false);
  const [replacing, setReplacing] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const blocks = useMemo(
    () => (doc.records("blocks") as BlockDefinition[]).filter((b) => b.name.toLowerCase().includes(query.toLowerCase())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision, query],
  );
  const counts = useMemo(() => instanceCounts(doc), [revision]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = query.toLowerCase();
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const libs = filterLibrary(library, q, tagFilter);
  const tagList = libraryTags(library);
  // B-23: the shipped library, grouped by category (a dynamic block's thumbnail is its default state).
  const [packVersion, setPackVersion] = useState(0);
  const packRef = useRef<HTMLInputElement>(null);
  // B-24: blocks contributed by installed plugin packs follow the shipped ones.
  const shipped = useMemo(
    () => [...shippedLibrary().map((e) => ({ entry: e, category: SHIPPED_CATEGORY[e.def.name] ?? OTHER_CATEGORY })), ...loadContributedBlocks().map((c) => ({ entry: c.entry, category: c.category }))],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [packVersion],
  );
  const installPack = async (f: File) => {
    const r = installBlockPack(await f.text());
    if (r.ok) {
      setPackVersion((v) => v + 1);
      setNote(t("blocks.installed", { count: r.count, id: r.id, warnings: r.warnings.length ? t("common.warningsFirst", { count: r.warnings.length, first: coreText(r.warnings[0]) }) : "" }));
    } else setNote(r.reason);
  };
  const shippedShown = shipped.filter((s) => `${s.entry.def.name} ${s.category} ${s.entry.def.description ?? ""}`.toLowerCase().includes(q));

  const thumb = (entities: ReturnType<typeof blockPreviewEntities>) => ({ __html: entitiesToSvg(entities, { size: 56 }) });
  // B-06: a thumbnail can be dragged straight onto the canvas.
  const draggable = (block: DraggedBlock) => ({
    draggable: true,
    title: t("blocks.drag"),
    onDragStart: (e: React.DragEvent) => startBlockDrag(e.dataTransfer, block),
    onDragEnd: endBlockDrag,
  });
  const place = (name: string) => {
    setInsert({ block: name, values: {} });
    setTool("insert");
  };

  const purge = () => {
    const c = purgeCandidates(doc);
    const plan = planPurge(doc);
    if (!plan) {
      setNote(t("blocks.nothingToPurge"));
      return;
    }
    const summary = Object.entries(c).filter(([, v]) => v.length > 0).map(([k, v]) => tOr(`purge.${k}`, `${v.length} ${k}`, { count: v.length })).join(", ");
    if (!window.confirm(t("blocks.confirmPurge", { items: summary }))) return;
    bus.execute({ type: "batch", commands: plan });
    setNote(t("blocks.purged", { items: summary }));
  };
  /** An open editor would lose the block it is about to save. */
  const beingEdited = (name: string): boolean => {
    if (!isBlockBeingEdited(name)) return false;
    setNote(t("blocks.finishEditing", { name }));
    return true;
  };
  const rename = (name: string) => {
    if (beingEdited(name)) return;
    const to = window.prompt(t("blocks.renamePrompt", { name }), name)?.trim();
    if (to && to !== name) bus.execute({ type: "rename-block", from: name, to });
  };
  const replace = (from: string, to: string) => {
    setReplacing(null);
    const plan = planReplaceBlock(doc, from, to);
    if (!plan) setNote(t("blocks.cannotReplace", { from, to }));
    else bus.execute({ type: "batch", commands: plan });
  };
  const countRows = showCount ? blockCountTable(doc) : [];

  const insertFromLibrary = (entry: LibraryEntry, redefine = false) => {
    const cmds: Command[] = planLibraryImport(doc, entry, redefine);
    if (cmds.length === 1) bus.execute(cmds[0]);
    else if (cmds.length > 1) bus.execute({ type: "batch", commands: cmds });
    place(entry.def.name);
  };

  const addFile = async (file: File) => {
    try {
      const text = await file.text();
      const { whole: entry } = blocksFromFile(file.name, text);
      if (!entry) {
        setNote(t("blocks.fileEmpty", { file: file.name }));
        return;
      }
      if (!addToLibrary(entry)) setNote(t("blocks.libraryFull"));
      else setNote(t("blocks.added", { name: entry.def.name }));
      setLibrary(loadLibrary());
      setSource("library");
    } catch {
      setNote(t("blocks.fileUnreadable", { file: file.name }));
    }
  };

  return (
    <aside className="propspanel" data-testid="block-library">
      <div className="layerpanel-header">
        <span>{t("blocks.heading")}</span>
        <button className="btn ghost sm" onClick={onClose} title={t("common.close")}>
          ✕
        </button>
      </div>
      <div className="fill-row" style={{ gap: 6, padding: "0 8px" }}>
        <button className={`btn ghost sm ${source === "drawing" ? "active" : ""}`} data-testid="blocklib-drawing" onClick={() => setSource("drawing")}>
          {t("blocks.thisDrawing")}
        </button>
        <button className={`btn ghost sm ${source === "library" ? "active" : ""}`} data-testid="blocklib-library" onClick={() => setSource("library")}>
          {t("blocks.library")}
        </button>
        <button className={`btn ghost sm ${source === "folder" ? "active" : ""}`} data-testid="blocklib-folder" onClick={() => setSource("folder")}>
          {t("blocks.folder")}
        </button>
        <button className={`btn ghost sm ${source === "sketchor" ? "active" : ""}`} data-testid="blocklib-sketchor" onClick={() => setSource("sketchor")}>
          {t("blocks.shipped")}
        </button>
      </div>
      <div style={{ padding: 8 }}>
        <input type="search" placeholder={t("common.search")} value={query} data-testid="blocklib-search" style={{ width: "100%" }} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {source === "library" && tagList.length > 0 && (
        <div style={{ display: "flex", gap: 4, padding: "0 8px 4px", flexWrap: "wrap" }} data-testid="blocklib-tags">
          {tagList.map(({ tag, count }) => (
            <button key={tag} className={`btn ghost sm ${tagFilter?.toLowerCase() === tag.toLowerCase() ? "active" : ""}`} data-testid={`blocklib-tag-${tag}`} onClick={() => setTagFilter(tagFilter?.toLowerCase() === tag.toLowerCase() ? null : tag)}>
              {tag} <span className="straighten-hint">{count}</span>
            </button>
          ))}
        </div>
      )}
      {source === "drawing" && (
        <div style={{ display: "flex", gap: 4, padding: "0 8px 4px", flexWrap: "wrap" }}>
          <button className="btn ghost sm" data-testid="blocklib-purge" title={t("blocks.purgeTitle")} onClick={purge}>{t("blocks.purge")}</button>
          <button className="btn ghost sm" data-testid="blocklib-count" onClick={() => setShowCount(!showCount)}>{t("blocks.countButton")}</button>
        </div>
      )}
      {showCount && (
        <div style={{ padding: "0 8px 8px" }} data-testid="blocklib-count-table">
          <table style={{ width: "100%" }}>
            <thead><tr><th align="left">{t("blocks.block")}</th><th>{t("blocks.placedColumn")}</th><th>{t("blocks.total")}</th></tr></thead>
            <tbody>{countRows.map((r) => <tr key={r.block}><td>{r.block}</td><td align="center">{r.placed}</td><td align="center">{r.total}</td></tr>)}</tbody>
          </table>
          <button className="btn ghost sm" onClick={() => downloadText("block-count.csv", blockCountCsv(countRows), "text/csv")}>{t("blocks.saveCsv")}</button>
        </div>
      )}
      {note && <div className="straighten-hint" style={{ padding: "0 8px" }}>{note}</div>}
      <div style={{ overflowY: "auto", flex: 1 }}>
        {source === "drawing" &&
          blocks.map((b) => (
            <div key={b.name} className="fill-row" data-testid={`blocklib-row-${b.name}`} style={{ padding: "4px 8px", alignItems: "center", gap: 8 }}>
              <div style={{ width: 56, height: 56, flex: "none", cursor: "grab" }} {...draggable({ name: b.name })} dangerouslySetInnerHTML={thumb(blockPreviewEntities(doc, b.name))} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{b.name}</div>
                <div className="straighten-hint">{t("blocks.placed", { count: counts.get(b.name) ?? 0, attributes: b.attributeDefs.length > 0 ? t("blocks.attributes", { count: b.attributeDefs.length }) : "" })}</div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  <button className="btn ghost sm" data-testid={`blocklib-insert-${b.name}`} onClick={() => place(b.name)}>{t("blocks.insert")}</button>
                  <button className="btn ghost sm" onClick={() => beginBlockEdit(b.name)}>{t("common.edit")}</button>
                  <button className="btn ghost sm" title={t("common.rename")} onClick={() => rename(b.name)}>{t("common.rename")}</button>
                  <button className="btn ghost sm" title={t("blocks.selectTitle")} onClick={() => useApp.getState().setSelection(instancesOf(doc, b.name))}>{t("common.select")}</button>
                  <button className="btn ghost sm" title={t("blocks.replaceTitle")} onClick={() => setReplacing(replacing === b.name ? null : b.name)}>{t("blocks.replace")}</button>
                  {replacing === b.name && (
                    <select value="" onChange={(e) => e.target.value && replace(b.name, e.target.value)}>
                      <option value="">{t("blocks.replaceWith")}</option>
                      {(doc.records("blocks") as BlockDefinition[]).filter((o) => o.name !== b.name).map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
                    </select>
                  )}
                  <button
                    className="btn ghost sm"
                    title={t("blocks.keep")}
                    onClick={() => {
                      const entry = libraryEntry(doc, b.name);
                      if (entry && addToLibrary(entry)) setLibrary(loadLibrary());
                    }}
                  >
                    ★
                  </button>
                  <button
                    className="btn ghost sm"
                    title={(counts.get(b.name) ?? 0) > 0 ? t("blocks.removeWithInstances") : t("blocks.remove")}
                    onClick={() => {
                      if (beingEdited(b.name)) return;
                      const used = (counts.get(b.name) ?? 0) > 0;
                      if (used && !window.confirm(t("blocks.confirmDelete", { name: b.name, count: counts.get(b.name) ?? 0 }))) return;
                      bus.execute({ type: "delete-block", name: b.name, purge: used });
                    }}
                  >
                    ✕
                  </button>
                </div>
              </div>
            </div>
          ))}
        {source === "drawing" && blocks.length === 0 && <div className="straighten-hint" style={{ padding: 8 }}>{t("blocks.none")}</div>}
        {source === "library" &&
          libs.map((e) => {
            const here = doc.hasRecord("blocks", e.def.name);
            return (
              <div key={e.def.name} className="fill-row" data-testid={`blocklib-lib-${e.def.name}`} style={{ padding: "4px 8px", alignItems: "center", gap: 8 }}>
                <div style={{ width: 56, height: 56, flex: "none", cursor: "grab" }} {...draggable({ name: e.def.name, entry: e })} dangerouslySetInnerHTML={{ __html: entitiesToSvg(e.def.entities.filter((x) => x.type !== "insert"), { size: 56 }) }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{e.def.name}</div>
                  {e.tags && e.tags.length > 0 && <div className="straighten-hint">{e.tags.join(", ")}</div>}
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <button className="btn ghost sm" onClick={() => insertFromLibrary(e)}>{t("blocks.insert")}</button>
                    <button
                      className="btn ghost sm"
                      title={t("blocks.tagsTitle")}
                      data-testid={`blocklib-edit-tags-${e.def.name}`}
                      onClick={() => {
                        const typed = window.prompt(t("blocks.tagsPrompt", { name: e.def.name }), (e.tags ?? []).join(", "));
                        if (typed === null) return;
                        if (!setLibraryTags(e.def.name, parseTags(typed))) setNote(t("blocks.libraryFull"));
                        setLibrary(loadLibrary());
                      }}
                    >
                      {t("blocks.tags")}
                    </button>
                    {here && (
                      <button className="btn ghost sm" title={t("blocks.redefineLibraryTitle")} onClick={() => insertFromLibrary(e, true)}>
                        {t("blocks.redefine")}
                      </button>
                    )}
                    <button
                      className="btn ghost sm"
                      title={t("blocks.removeFromLibrary")}
                      onClick={() => {
                        removeFromLibrary(e.def.name);
                        setLibrary(loadLibrary());
                      }}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        {source === "folder" && <BlockFolderView query={query} onInsert={insertFromLibrary} />}
        {source === "sketchor" &&
          shippedShown.map(({ entry: e, category }, i) => (
            <div key={e.def.name}>
              {(i === 0 || shippedShown[i - 1].category !== category) && <div className="straighten-hint" style={{ padding: "6px 8px 0" }}>{coreText(category)}</div>}
              <div className="fill-row" data-testid={`blocklib-sk-${e.def.name}`} style={{ padding: "4px 8px", alignItems: "center", gap: 8 }}>
                <div style={{ width: 56, height: 56, flex: "none", cursor: "grab" }} {...draggable({ name: e.def.name, entry: e })} dangerouslySetInnerHTML={{ __html: entitiesToSvg(evaluateDynamic(e.def, {}).filter((x) => x.type !== "insert"), { size: 56 }) }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis" }} title={e.def.description}>{e.def.name}</div>
                  <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    <button className="btn ghost sm" onClick={() => insertFromLibrary(e)}>{t("blocks.insert")}</button>
                    {doc.hasRecord("blocks", e.def.name) && (
                      <button className="btn ghost sm" title={t("blocks.redefineShippedTitle")} onClick={() => insertFromLibrary(e, true)}>
                        {t("blocks.redefine")}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ))}
        {source === "sketchor" && (
          <div style={{ padding: 8 }}>
            <input
              ref={packRef}
              type="file"
              accept=".json"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void installPack(f);
                e.target.value = "";
              }}
            />
            <button className="btn ghost sm" data-testid="blocklib-install-pack" onClick={() => packRef.current?.click()}>
              {t("blocks.installPack")}
            </button>
          </div>
        )}
        {source === "library" && (
          <div style={{ padding: 8 }}>
            <input
              ref={fileRef}
              type="file"
              accept={pickerAccept(".dxf,.sketchor")}
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void addFile(f);
                e.target.value = "";
              }}
            />
            <button className="btn ghost sm" data-testid="blocklib-add-file" onClick={() => fileRef.current?.click()}>
              {t("blocks.addFile")}
            </button>
            {libs.length === 0 && <div className="straighten-hint">{t("blocks.libraryEmpty")}</div>}
          </div>
        )}
      </div>
    </aside>
  );
}
