import { useEffect, useRef, useState } from "react";
import {
  LAYOUTS_TABLE,
  STANDARD_SCALES,
  annotationScaleList,
  viewportAnnotationScale,
  currentAnnotationScale,
  setAnnotationScaleCommands,
  boundsOf,
  layoutEntities,
  layoutList,
  modelEntities,
  newEntityId,
  newLayout,
  parseScale,
  scaleLabel,
  standardScaleName,
  planFromTemplate,
  planTitleBlock,
  type LayoutTemplate,
  uniqueLayoutName,
  viewportPreset,
  type LayoutRecord,
} from "@sketchor/core";
import { printableRect } from "../viewport/sheetRender";
import { useTargetViewport } from "./targetViewport";
import { bus, doc, useApp } from "../state/store";
import { setActiveLayout, setMspace, useSpaceState } from "./layoutState";
import { PageSetupDialog } from "./PageSetupDialog";
import { SheetsDialog } from "./SheetsDialog";
import { LayoutWizard } from "./LayoutWizard";
import { publishLayouts, saveLayoutSvg } from "./publish";
import { loadContributedTemplates } from "./templateStore";
import { PublishDialog } from "./PublishDialog";
import { t } from "../i18n";

/**
 * L-02: the bottom strip of a drawing tab: Model | Layout1 | Layout2 | +.
 * Everything goes through layout commands, so renaming, deleting and
 * reordering are undoable; which tab is showing is UI state (layoutState.ts).
 */
export function LayoutTabs({ viewOnly = false }: { viewOnly?: boolean }) {
  useApp((s) => s.revision);
  const space = useSpaceState();
  const layouts = layoutList(doc);
  const [menu, setMenu] = useState<{ x: number; y: number; name: string } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  // One dialog at a time: they sit over each other and have no backdrop.
  const [dialog, setDialog] = useState<{ kind: "setup"; name: string } | { kind: "sheets" | "wizard" | "template" | "publish" } | null>(null);
  const closeDialog = () => setDialog(null);
  useEffect(() => {
    if (!dialog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setDialog(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dialog]);

  // A layout can disappear under the user (delete, undo of its creation): fall back to Model.
  const gone = space.layout !== null && !doc.hasRecord(LAYOUTS_TABLE, space.layout);
  useEffect(() => {
    if (gone) setActiveLayout(null);
  }, [gone]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menu]);

  const addFromTemplate = (template: LayoutTemplate) => {
    const plan = planFromTemplate(doc, template);
    if (!plan) return;
    bus.execute(plan.commands[0]);
    setActiveLayout(plan.layoutNames[0]);
  };

  const add = () => {
    const name = uniqueLayoutName(doc);
    bus.execute({ type: "add-layout", layout: newLayout(name) });
    setActiveLayout(name);
  };

  const duplicate = (name: string) => {
    const src = layouts.find((l) => l.name === name);
    if (!src) return;
    let n = 2;
    while (doc.hasRecord(LAYOUTS_TABLE, `${name} (${n})`)) n++;
    const finalName = `${name} (${n})`;
    const idMap = new Map<string, string>();
    const copies = layoutEntities(doc, name).map((e) => {
      const id = newEntityId();
      idMap.set(e.id, id);
      return { ...e, id, space: finalName };
    });
    bus.execute({
      type: "batch",
      commands: [{ type: "add-layout", layout: { ...src, name: finalName } as LayoutRecord }, ...copies.map((entity) => ({ type: "add-entity" as const, entity }))],
    });
    setActiveLayout(finalName);
  };

  const move = (name: string, delta: number) => {
    const names = layouts.map((l) => l.name);
    const i = names.indexOf(name);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= names.length) return;
    [names[i], names[j]] = [names[j], names[i]];
    bus.execute({ type: "reorder-layouts", names });
  };

  const remove = (name: string) => {
    if (layoutEntities(doc, name).length > 0 && !window.confirm(t("layouts.confirmDelete", { name }))) return;
    bus.execute({ type: "delete-layout", name });
  };

  // View mode: switching sheets is all there is, and with none there is nothing to switch.
  if (viewOnly) {
    if (layouts.length === 0) return null;
    return (
      <div className="layout-tabs" data-testid="layout-tabs">
        {[null, ...layouts.map((l) => l.name)].map((name) => (
          <button key={name ?? ""} className={`layout-tab ${space.layout === name ? "active" : ""}`} data-testid={`layout-tab-${name ?? "model"}`} onClick={() => setActiveLayout(name)}>
            {name ?? t("layouts.model")}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="layout-tabs" data-testid="layout-tabs">
      <button className={`layout-tab ${space.layout === null ? "active" : ""}`} data-testid="layout-tab-model" onClick={() => setActiveLayout(null)}>
        {t("layouts.model")}
      </button>
      {layouts.map((l) =>
        renaming === l.name ? (
          <RenameInput
            key={l.name}
            initial={l.name}
            onDone={(to) => {
              setRenaming(null);
              if (to && to !== l.name && !doc.hasRecord(LAYOUTS_TABLE, to)) {
                bus.execute({ type: "rename-layout", from: l.name, to });
                if (space.layout === l.name) setActiveLayout(to);
              }
            }}
          />
        ) : (
          <button
            key={l.name}
            className={`layout-tab ${space.layout === l.name ? "active" : ""}`}
            data-testid={`layout-tab-${l.name}`}
            onClick={() => setActiveLayout(l.name)}
            onDoubleClick={() => setRenaming(l.name)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, name: l.name });
            }}
            title={`${l.paper.size} ${l.paper.orientation} - ${Math.round(l.paper.w * 10) / 10} x ${Math.round(l.paper.h * 10) / 10} ${l.paper.units}`}
          >
            {l.name}
          </button>
        ),
      )}
      <button className="layout-tab add" data-testid="layout-tab-add" onClick={add} title={t("layouts.new")}>
        +
      </button>
      <button className="layout-tab" data-testid="layout-from-model" onClick={() => setDialog({ kind: "wizard" })} title={t("layouts.fromModelTitle")}>
        {t("layouts.fromModel")}
      </button>
      {space.layout === null && (
        <select
          className="layout-select"
          data-testid="annotation-scale"
          title={t("layouts.annoScaleTitle")}
          value={currentAnnotationScale(doc.settings)}
          onChange={(e) => {
            const cmds = setAnnotationScaleCommands(doc, e.target.value);
            if (cmds.length) bus.execute({ type: "batch", commands: cmds });
          }}
        >
          {[...new Set([currentAnnotationScale(doc.settings), ...annotationScaleList(doc.settings)])].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      )}
      {space.layout && (
        <button
          className="layout-tab"
          data-testid="layout-title-block"
          title={t("layouts.titleBlockTitle")}
          onClick={() => {
            const cmds = planTitleBlock(doc, space.layout!);
            if (cmds) bus.execute({ type: "batch", commands: cmds });
            else window.alert(t("layouts.titleBlockTooSmall"));
          }}
        >
          {t("layouts.titleBlock")}
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-sheets" title={t("layouts.sheetsTitle")} onClick={() => setDialog({ kind: "sheets" })}>
          {t("layouts.sheets")}
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-plot" title={t("layouts.plotTitle")} onClick={() => publishLayouts([space.layout!])}>
          {t("layouts.plot")}
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-svg" title={t("layouts.svgTitle")} onClick={() => void saveLayoutSvg(space.layout!)}>
          SVG
        </button>
      )}
      {layouts.length > 1 && (
        <button className="layout-tab" data-testid="layout-publish" title={t("layouts.publishTitle")} onClick={() => setDialog({ kind: "publish" })}>
          {t("layouts.publish")}
        </button>
      )}
      {space.layout && (
        <button className="layout-tab setup" data-testid="layout-page-setup" onClick={() => setDialog({ kind: "setup", name: space.layout! })} title={t("layouts.pageSetup")}>
          {t("layouts.pageSetup")}
        </button>
      )}
      {space.layout && <ViewportControls layout={space.layout} />}
      {menu && (
        <div className="layout-menu" style={{ left: menu.x, bottom: window.innerHeight - menu.y + 4 }} onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => { setRenaming(menu.name); setMenu(null); }}>{t("common.rename")}</button>
          <button onClick={() => { duplicate(menu.name); setMenu(null); }}>{t("common.duplicate")}</button>
          <button onClick={() => { move(menu.name, -1); setMenu(null); }}>{t("layouts.moveLeft")}</button>
          <button onClick={() => { move(menu.name, 1); setMenu(null); }}>{t("layouts.moveRight")}</button>
          <button onClick={() => { setDialog({ kind: "setup", name: menu.name }); setMenu(null); }}>{t("layouts.pageSetupMenu")}</button>
          <button onClick={() => { remove(menu.name); setMenu(null); }}>{t("common.delete")}</button>
          {/* L-02 / L-09: an installed sheet template in one click, or the wizard to choose, preview and install templates. */}
          {loadContributedTemplates().slice(0, 8).map((tpl, i) => (
            <button key={`${tpl.title}:${i}`} data-testid={`layout-menu-template-${i}`} onClick={() => { addFromTemplate(tpl); setMenu(null); }}>
              {t("layouts.newFromTemplate", { template: tpl.title })}
            </button>
          ))}
          <button data-testid="layout-menu-template" onClick={() => { setDialog({ kind: "template" }); setMenu(null); }}>{t("layouts.fromTemplate")}</button>
        </div>
      )}
      {dialog?.kind === "publish" && <PublishDialog current={space.layout} onClose={closeDialog} />}
      {dialog?.kind === "wizard" && <LayoutWizard onClose={closeDialog} />}
      {dialog?.kind === "template" && <LayoutWizard fromTemplate onClose={closeDialog} />}
      {dialog?.kind === "sheets" && <SheetsDialog onClose={closeDialog} />}
      {dialog?.kind === "setup" && <PageSetupDialog key={dialog.name} name={dialog.name} onClose={closeDialog} />}
    </div>
  );
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (value: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [v, setV] = useState(initial);
  useEffect(() => {
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="layout-rename"
      value={v}
      data-testid="layout-rename"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onDone(v.trim() || null);
        if (e.key === "Escape") onDone(null);
      }}
    />
  );
}

/** L-03: the status-bar controls of a layout: viewport tool and presets, scale, lock and the MSPACE/PSPACE toggle. */
function ViewportControls({ layout }: { layout: string }) {
  const vp = useTargetViewport();
  const space = useSpaceState();
  const rec = layoutList(doc).find((l) => l.name === layout);
  const update = (patch: { scale?: number; locked?: boolean }) => {
    if (!vp) return;
    const { locked: _l, annotationScale: _a, ...rest } = vp;
    const next = { ...rest, ...(patch.scale !== undefined ? { scale: patch.scale } : {}), ...((patch.locked ?? vp.locked) ? { locked: true } : {}), ...(patch.scale === undefined && vp.annotationScale ? { annotationScale: vp.annotationScale } : {}) };
    bus.execute({ type: "update-entity", entity: next });
  };
  const preset = (n: number) => {
    if (!rec || n < 1 || n > 4) return;
    const a = printableRect(rec);
    const area = { x: a.x + 5, y: a.y + 5, w: Math.max(10, a.w - 10), h: Math.max(10, a.h - 10) };
    const vps = viewportPreset(n as 1 | 2 | 3 | 4, area, boundsOf(modelEntities(doc)), { space: layout });
    bus.execute({ type: "batch", commands: vps.map((entity) => ({ type: "add-entity" as const, entity })) });
  };
  const current = vp ? (standardScaleName(vp.scale) ?? scaleLabel(vp.scale)) : "";
  return (
    <div className="layout-vpbar" data-testid="layout-vpbar">
      <button className="layout-tab" data-testid="layout-viewport-tool" title={t("layouts.viewportTitle")} onClick={() => useApp.getState().setTool("viewport")}>
        {t("layouts.viewport")}
      </button>
      <select className="layout-select" value="" data-testid="layout-vp-preset" title={t("layouts.presetTitle")} onChange={(e) => preset(Number(e.target.value))}>
        <option value="">{t("layouts.viewports")}</option>
        {[1, 2, 3, 4].map((n) => (
          <option key={n} value={n}>{t("layouts.viewportCount", { count: n })}</option>
        ))}
      </select>
      {vp && (
        <>
          <select
            className="layout-select"
            value={current}
            data-testid="layout-vp-scale"
            title={t("layouts.vpScaleTitle")}
            disabled={!!vp.locked}
            onChange={(e) => {
              if (e.target.value === "custom") {
                const text = window.prompt(t("layouts.vpScalePrompt"), current);
                const v = text ? parseScale(text) : null;
                if (v) update({ scale: v });
              } else {
                const v = parseScale(e.target.value);
                if (v) update({ scale: v });
              }
            }}
          >
            {!standardScaleName(vp.scale) && <option value={current}>{current}</option>}
            {STANDARD_SCALES.map((s) => (
              <option key={s}>{s}</option>
            ))}
            <option value="custom">{t("layouts.vpScaleCustom")}</option>
          </select>
          <select
            className="layout-select"
            value={vp.annotationScale ?? ""}
            data-testid="layout-vp-annoscale"
            title={t("layouts.vpAnnoTitle")}
            onChange={(e) => {
              const { annotationScale: _a, ...rest } = vp;
              bus.execute({ type: "update-entity", entity: e.target.value ? { ...rest, annotationScale: e.target.value } : rest });
            }}
          >
            <option value="">{t("layouts.vpAnno", { scale: viewportAnnotationScale({ scale: vp.scale }) })}</option>
            {annotationScaleList(doc.settings).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <button
            className={`layout-tab ${doc.settings.annoAllVisible ? "active" : ""}`}
            data-testid="layout-anno-all"
            title={t("layouts.annoAllTitle")}
            onClick={() => bus.execute({ type: "set-settings", patch: { annoAllVisible: doc.settings.annoAllVisible ? null : true } as never })}
          >
            {t("layouts.annoAll")}
          </button>
          <button className={`layout-tab ${vp.locked ? "active" : ""}`} data-testid="layout-vp-lock" title={t("layouts.vpLockTitle")} onClick={() => update({ locked: !vp.locked })}>
            {vp.locked ? t("layouts.vpLocked") : t("layouts.vpLock")}
          </button>
          <button className={`layout-tab ${space.mspace ? "active" : ""}`} data-testid="layout-mspace" title={t("layouts.mspaceTitle")} onClick={() => setMspace(space.mspace ? null : vp.id)}>
            {space.mspace ? t("layouts.mspace") : t("layouts.pspace")}
          </button>
        </>
      )}
    </div>
  );
}
