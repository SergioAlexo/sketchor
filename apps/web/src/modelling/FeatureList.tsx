import { useEffect, useRef, useState } from "react";
import { featureList, FEATURES_TABLE, SKETCHES_TABLE, sketchList, type Command, type FeatureRecord } from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { bus, doc, useApp } from "../state/store";
import { BAR, moved, split, withBar } from "./featureOrder";
import { useExtrudeUi } from "./extrudeUi";
import { usePart } from "./partStore";

/**
 * MD-04b: the sketch and the features made from it, in the order they are built. It appears with the first extrude. Every change is
 * one command on the drawing; only the rollback bar is not, since it changes what is looked at and not the part.
 */
export function FeatureList() {
  useApp((s) => s.revision);
  const tab = useApp((s) => s.activeSessionId);
  const part = usePart((s) => s.parts[tab]);
  const show3d = usePart((s) => s.show3d);
  const setRollback = usePart((s) => s.setRollback);
  const [closed, setClosed] = useState(false);
  const [renaming, setRenaming] = useState<{ table: string; name: string } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  const [drag, setDrag] = useState<{ token: string; before: string | null } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    // In the capture phase, as the Structure panel's menu: the button pressed must still be there for its click.
    const close = (e: PointerEvent): void => {
      if (!(e.target instanceof Node && menuRef.current?.contains(e.target))) setMenu(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setMenu(null);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  const features = featureList(doc);
  const byId = new Map(features.map((f) => [f.id, f]));
  const rollback = part?.rollback ?? null;
  const tokens = withBar(features.map((f) => f.id), rollback);
  const states = new Map((part?.states ?? []).map((s) => [s.id, s]));

  const apply = (next: string[]): void => {
    const to = split(next);
    if (to.ids.some((id, i) => id !== features[i].id)) run({ type: "reorder-features", names: to.ids.map((id) => byId.get(id)!.name) });
    if (to.rollback !== rollback) setRollback(tab, to.rollback);
  };
  const run = (command: Command): void => bus.execute(command);
  const edit = (f: FeatureRecord): void => {
    if (f.type === "extrude") useExtrudeUi.getState().setOpen(true, f.name);
  };
  const remove = (f: FeatureRecord): void => {
    const next = tokens.filter((x) => x !== f.id);
    run({ type: "delete-feature", name: f.name });
    if (!bus.locked && rollback === f.id) setRollback(tab, split(next).rollback);
  };
  const rename = (table: string, from: string, typed: string): void => {
    setRenaming(null);
    const to = typed.trim();
    if (!to || to === from) return;
    if (doc.hasRecord(table, to)) {
      useApp.getState().setSaveNotice({ kind: "error", message: t("features.nameTaken", { name: to }), at: Date.now() });
      return;
    }
    if (doc.hasRecord(table, from)) run({ type: "rename-table-record", table, from, to });
    else run({ type: "put-table-record", table, record: { ...sketchList(doc)[0], name: to } });
  };

  const name = (table: string, value: string) =>
    renaming?.table === table && renaming.name === value ? (
      <input
        className="feature-rename"
        defaultValue={value}
        autoFocus
        aria-label={t("common.name")}
        data-testid="feature-rename"
        onFocus={(e) => e.target.select()}
        onBlur={(e) => rename(table, value, e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") setRenaming(null);
        }}
      />
    ) : (
      <span className="feature-name">{value}</span>
    );

  /** Dropping on the upper half of a row puts it in front of that row, on the lower half behind it. */
  const over = (e: React.DragEvent, token: string): void => {
    if (!drag) return;
    e.preventDefault();
    const box = e.currentTarget.getBoundingClientRect();
    const before = e.clientY < box.top + box.height / 2 ? token : (tokens[tokens.indexOf(token) + 1] ?? null);
    if (before !== drag.before) setDrag({ ...drag, before });
  };
  const dragging = (token: string) => ({
    draggable: renaming === null,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", "");
      setDrag({ token, before: token });
    },
    onDragEnd: () => setDrag(null),
    onDragOver: (e: React.DragEvent) => over(e, token),
  });
  const openMenu = (e: React.MouseEvent, id: string): void => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 190), y: Math.min(e.clientY, window.innerHeight - 250), id });
  };

  if (closed) {
    return (
      <aside className="featurelist closed">
        <button type="button" className="btn ghost sm" title={t("features.show")} aria-label={t("features.show")} data-testid="features-expand" onClick={() => setClosed(false)}>
          &#9656;
        </button>
      </aside>
    );
  }

  const picked = menu ? byId.get(menu.id) : undefined;
  const at = picked ? tokens.indexOf(picked.id) : -1;

  return (
    <aside className="featurelist" data-testid="feature-list" aria-label={t("features.heading")}>
      <div className="layerpanel-header">
        <span>{t("features.heading")}</span>
        <span className="featurelist-actions">
          <button type="button" className="btn ghost sm" title={t("extrude.open")} data-testid="features-extrude" onClick={() => useExtrudeUi.getState().setOpen(true)}>
            + {t("extrude.title")}
          </button>
          <button type="button" className={`btn ghost sm${show3d ? " active" : ""}`} aria-pressed={show3d} title={t("features.view3dTitle")} data-testid="features-3d" onClick={() => usePart.setState({ show3d: !show3d, focus: "drawing" })}>
            3D
          </button>
          <button type="button" className="btn ghost sm" title={t("common.hidePanel")} aria-label={t("common.hidePanel")} data-testid="features-collapse" onClick={() => setClosed(true)}>
            &#9666;
          </button>
        </span>
      </div>
      <div className={`featurelist-progress${part?.building ? " on" : ""}`} role="status" aria-label={part?.building ? t("features.building") : undefined} />
      {part?.error && (
        <p className="feature-error" role="alert" data-testid="features-error">
          {t("features.engineFailed", { error: part.error })}
        </p>
      )}
      <div
        className="featurelist-rows"
        onDrop={(e) => {
          e.preventDefault();
          if (drag) apply(moved(tokens, drag.token, drag.before));
          setDrag(null);
        }}
        onDragOver={(e) => drag && e.preventDefault()}
      >
        {sketchList(doc).map((s) => (
          <div key={s.id} className="feature-row sketch" data-testid="feature-sketch" title={t("features.sketchTitle")} onDoubleClick={() => setRenaming({ table: SKETCHES_TABLE, name: s.name })}>
            <span className="feature-icon" aria-hidden="true">
              &#9998;
            </span>
            {name(SKETCHES_TABLE, s.name)}
          </div>
        ))}
        {tokens.map((token, i) => {
          const mark = drag && drag.token !== token && drag.before === token ? " drop-before" : drag && drag.before === null && i === tokens.length - 1 ? " drop-after" : "";
          if (token === BAR)
            return (
              <div key={BAR} className={`feature-bar${mark}`} title={t("features.barTitle")} data-testid="feature-bar" {...dragging(BAR)}>
                {rollback !== null && (
                  <button type="button" className="btn ghost sm" data-testid="feature-bar-end" onClick={() => setRollback(tab, null)}>
                    {t("features.buildAll")}
                  </button>
                )}
              </div>
            );
          const f = byId.get(token)!;
          const state = states.get(token);
          const status = f.suppressed ? "suppressed" : (state?.status ?? "waiting");
          return (
            <div
              key={token}
              className={`feature-row ${status}${mark}`}
              data-testid="feature-row"
              data-status={status}
              title={t("features.rowTitle")}
              onDoubleClick={() => edit(f)}
              onContextMenu={(e) => openMenu(e, token)}
              {...dragging(token)}
            >
              <span className="feature-icon" aria-hidden="true">
                {status === "failed" || status === "unsupported" ? "!" : "▣"}
              </span>
              <span className="feature-text">
                {name(FEATURES_TABLE, f.name)}
                {status === "suppressed" && <small>{t("features.suppressed")}</small>}
                {state?.error && !f.suppressed && <small className="feature-why">{coreText(state.error)}</small>}
              </span>
              <button type="button" className="feature-more" aria-label={t("features.actionsFor", { name: f.name })} data-testid="feature-more" onClick={(e) => openMenu(e, token)} onDoubleClick={(e) => e.stopPropagation()}>
                &#8942;
              </button>
            </div>
          );
        })}
      </div>
      {menu && picked && (
        <div ref={menuRef} className="structure-menu" style={{ left: menu.x, top: menu.y }} data-testid="feature-menu">
          <div className="structure-menu-head">{picked.name}</div>
          <MenuItem testId="feature-menu-edit" label={t("common.edit")} act={() => edit(picked)} disabled={picked.type !== "extrude"} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-rename" label={t("common.rename")} act={() => setRenaming({ table: FEATURES_TABLE, name: picked.name })} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-suppress" label={picked.suppressed ? t("features.unsuppress") : t("features.suppress")} act={() => run({ type: "update-feature", name: picked.name, changes: { suppressed: !picked.suppressed } })} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-up" label={t("features.moveUp")} act={() => apply(moved(tokens, picked.id, tokens[at - 1]))} disabled={at <= 0} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-down" label={t("features.moveDown")} act={() => apply(moved(tokens, picked.id, tokens[at + 2] ?? null))} disabled={at >= tokens.length - 1} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-rollback" label={t("features.rollBack")} act={() => apply(moved(tokens, BAR, tokens[at + 1] ?? null))} disabled={tokens[at + 1] === BAR} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-delete" label={t("common.delete")} act={() => remove(picked)} close={() => setMenu(null)} />
        </div>
      )}
    </aside>
  );
}

function MenuItem({ testId, label, act, disabled, close }: { testId: string; label: string; act: () => void; disabled?: boolean; close: () => void }) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={disabled}
      onClick={() => {
        close();
        act();
      }}
    >
      {label}
    </button>
  );
}
