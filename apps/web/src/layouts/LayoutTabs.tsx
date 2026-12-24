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

/**
 * L-02: the bottom strip of a drawing tab: Model | Layout1 | Layout2 | +.
 * Everything goes through layout commands, so renaming, deleting and
 * reordering are undoable; which tab is showing is UI state (layoutState.ts).
 */
export function LayoutTabs() {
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
    if (layoutEntities(doc, name).length > 0 && !window.confirm(`Delete layout "${name}" and everything drawn on it?`)) return;
    bus.execute({ type: "delete-layout", name });
  };

  return (
    <div className="layout-tabs" data-testid="layout-tabs">
      <button className={`layout-tab ${space.layout === null ? "active" : ""}`} data-testid="layout-tab-model" onClick={() => setActiveLayout(null)}>
        Model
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
      <button className="layout-tab add" data-testid="layout-tab-add" onClick={add} title="New layout">
        +
      </button>
      <button className="layout-tab" data-testid="layout-from-model" onClick={() => setDialog({ kind: "wizard" })} title="Create a layout from the model: paper, title block, scale or fit, one viewport">
        From model...
      </button>
      {space.layout === null && (
        <select
          className="layout-select"
          data-testid="annotation-scale"
          title="Annotation scale: annotative text, dimensions and hatches are drawn at this scale in model space"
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
          title="Insert a border and a title block (fields: sheet, scale, date, project...)"
          onClick={() => {
            const cmds = planTitleBlock(doc, space.layout!);
            if (cmds) bus.execute({ type: "batch", commands: cmds });
            else window.alert("The printable area is too small for the title block.");
          }}
        >
          Title block
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-sheets" title="Edit project, client, drawn by... for every sheet at once" onClick={() => setDialog({ kind: "sheets" })}>
          Sheets...
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-plot" title="Plot this layout to PDF at its paper size (1:1)" onClick={() => publishLayouts([space.layout!])}>
          Plot
        </button>
      )}
      {space.layout && (
        <button className="layout-tab" data-testid="layout-svg" title="Save this layout as an SVG sheet at its paper size (1:1)" onClick={() => void saveLayoutSvg(space.layout!)}>
          SVG
        </button>
      )}
      {layouts.length > 1 && (
        <button className="layout-tab" data-testid="layout-publish" title="Publish chosen layouts as the pages of one PDF" onClick={() => setDialog({ kind: "publish" })}>
          Publish...
        </button>
      )}
      {space.layout && (
        <button className="layout-tab setup" data-testid="layout-page-setup" onClick={() => setDialog({ kind: "setup", name: space.layout! })} title="Page setup">
          Page setup
        </button>
      )}
      {space.layout && <ViewportControls layout={space.layout} />}
      {menu && (
        <div className="layout-menu" style={{ left: menu.x, bottom: window.innerHeight - menu.y + 4 }} onPointerDown={(e) => e.stopPropagation()}>
          <button onClick={() => { setRenaming(menu.name); setMenu(null); }}>Rename</button>
          <button onClick={() => { duplicate(menu.name); setMenu(null); }}>Duplicate</button>
          <button onClick={() => { move(menu.name, -1); setMenu(null); }}>Move left</button>
          <button onClick={() => { move(menu.name, 1); setMenu(null); }}>Move right</button>
          <button onClick={() => { setDialog({ kind: "setup", name: menu.name }); setMenu(null); }}>Page setup...</button>
          <button onClick={() => { remove(menu.name); setMenu(null); }}>Delete</button>
          {/* L-02 / L-09: an installed sheet template in one click, or the wizard to choose, preview and install templates. */}
          {loadContributedTemplates().slice(0, 8).map((t, i) => (
            <button key={`${t.title}:${i}`} data-testid={`layout-menu-template-${i}`} onClick={() => { addFromTemplate(t); setMenu(null); }}>
              New from template: {t.title}
            </button>
          ))}
          <button data-testid="layout-menu-template" onClick={() => { setDialog({ kind: "template" }); setMenu(null); }}>From template...</button>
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
      <button className="layout-tab" data-testid="layout-viewport-tool" title="Draw a viewport (rectangle / polygon / from object)" onClick={() => useApp.getState().setTool("viewport")}>
        Viewport
      </button>
      <select className="layout-select" value="" data-testid="layout-vp-preset" title="Tile the sheet with 1-4 viewports" onChange={(e) => preset(Number(e.target.value))}>
        <option value="">Viewports...</option>
        {[1, 2, 3, 4].map((n) => (
          <option key={n} value={n}>{n} viewport{n > 1 ? "s" : ""}</option>
        ))}
      </select>
      {vp && (
        <>
          <select
            className="layout-select"
            value={current}
            data-testid="layout-vp-scale"
            title="Scale of the viewport (paper : model)"
            disabled={!!vp.locked}
            onChange={(e) => {
              if (e.target.value === "custom") {
                const text = window.prompt("Scale (paper:model), e.g. 1:75", current);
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
            <option value="custom">Custom...</option>
          </select>
          <select
            className="layout-select"
            value={vp.annotationScale ?? ""}
            data-testid="layout-vp-annoscale"
            title="Annotation scale of the viewport: annotative objects are drawn at this scale (default: the viewport's own scale)"
            onChange={(e) => {
              const { annotationScale: _a, ...rest } = vp;
              bus.execute({ type: "update-entity", entity: e.target.value ? { ...rest, annotationScale: e.target.value } : rest });
            }}
          >
            <option value="">Annotation: {viewportAnnotationScale({ scale: vp.scale })} (view)</option>
            {annotationScaleList(doc.settings).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <button
            className={`layout-tab ${doc.settings.annoAllVisible ? "active" : ""}`}
            data-testid="layout-anno-all"
            title="Show annotative objects that do not support the viewport's scale (ANNOALLVISIBLE)"
            onClick={() => bus.execute({ type: "set-settings", patch: { annoAllVisible: doc.settings.annoAllVisible ? null : true } as never })}
          >
            All annotative
          </button>
          <button className={`layout-tab ${vp.locked ? "active" : ""}`} data-testid="layout-vp-lock" title="Lock the viewport's pan/zoom" onClick={() => update({ locked: !vp.locked })}>
            {vp.locked ? "Locked" : "Lock"}
          </button>
          <button className={`layout-tab ${space.mspace ? "active" : ""}`} data-testid="layout-mspace" title="Work on the model through the viewport (double-click inside it) / back to the sheet (double-click outside)" onClick={() => setMspace(space.mspace ? null : vp.id)}>
            {space.mspace ? "Model (MS)" : "Paper (PS)"}
          </button>
        </>
      )}
    </div>
  );
}
