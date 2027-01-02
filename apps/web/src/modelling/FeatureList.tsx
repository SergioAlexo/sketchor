import { useEffect, useRef, useState } from "react";
import {
  FEATURES_TABLE, movedAbove, modelList, newFeatureId, nextFeatureName, openSketchOf, orderProblem, reordered, samePlane, SKETCHES_TABLE, sketchIdOf, sketchList, splitLosses, withTheirDimensions,
  type Command, type EntityId, type FeatureRecord, type ModelItem, type SketchRecord,
} from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { bus, doc, useApp } from "../state/store";
import { BAR, moved, split, withBar } from "./featureOrder";
import { usePart } from "./partStore";
import { done, openSketch, sketchIsOpen, startExtrude, startSketch, useSketchUi } from "./sketchUi";

/**
 * MD-04b: the sketches and the features made from them, in the order they are built. It appears with the first extrude. Every change is
 * one command on the drawing; only the rollback bar is not, since it changes what is looked at and not the part.
 */
export function FeatureList() {
  useApp((s) => s.revision);
  const tab = useApp((s) => s.activeSessionId);
  const part = usePart((s) => s.parts[tab]);
  useSketchUi((s) => s.version);
  const selected = useApp((s) => s.selection);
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

  const items = modelList(doc);
  const byId = new Map(items.map((i) => [i.id, i]));
  const current = sketchIsOpen() ? openSketchOf(doc) : null;
  const rollback = part?.rollback ?? null;
  const tokens = withBar(items.map((i) => i.id), rollback);
  const states = new Map((part?.states ?? []).map((s) => [s.id, s]));

  const apply = (next: string[]): void => {
    const to = split(next);
    if (to.ids.some((id, i) => id !== items[i].id)) {
      const problem = orderProblem(doc, reordered(items, to.ids));
      if (problem) {
        complain(t("features.orderRefused", { name: problem.item.record.name, needs: problem.needs.record.name }));
        return;
      }
      run({ type: "reorder-features", ids: to.ids });
    }
    if (to.rollback !== rollback) setRollback(tab, to.rollback);
  };
  const run = (command: Command): void => bus.execute(command);
  const complain = (message: string): void => useApp.getState().setSaveNotice({ kind: "error", message, at: Date.now() });
  const edit = (item: ModelItem): void => {
    if (item.kind === "sketch") openSketch(item.id);
    else if (item.record.type === "extrude") startExtrude(item.record.name);
  };
  const remove = (item: ModelItem): void => {
    const next = tokens.filter((x) => x !== item.id);
    const gone = done(() => run({ type: item.kind === "sketch" ? "delete-sketch" : "delete-feature", name: item.record.name }));
    if (gone && rollback === item.id) setRollback(tab, split(next).rollback);
  };
  /** Shapes that go to another sketch leave behind what ties them to those that stay; said before it happens. */
  const agreed = (ids: readonly EntityId[]): boolean => {
    const { constraints, dimensions, groups } = splitLosses(doc, withTheirDimensions(doc, ids));
    return constraints.length + dimensions.length + groups.length === 0 || window.confirm(t("sketches.confirmLosses", { constraints: constraints.length, dimensions: dimensions.length, groups: groups.length }));
  };
  const moveTo = (sketch: SketchRecord, ids: readonly EntityId[], command: Command): void => {
    const user = movedAbove(doc, new Set(ids), sketch.id);
    if (user) complain(t("features.orderRefused", { name: user.record.name, needs: sketch.name }));
    else if (agreed(ids) && done(() => run(command))) openSketch(sketch.id);
  };
  /** The selected shapes in a sketch of their own on the same plane, right after the one they come from. */
  const splitOff = (from: SketchRecord): void => {
    if (!agreed(movable)) return;
    const sketch: SketchRecord = { name: nextFeatureName(doc, "Sketch"), id: newFeatureId(), order: 0, ...(from.plane ? { plane: from.plane } : {}) };
    const index = items.findIndex((i) => i.id === from.id) + 1;
    if (done(() => run({ type: "batch", commands: [{ type: "add-sketch", sketch, index }, { type: "move-to-sketch", ids: movable, sketch: sketch.id }] }))) openSketch(sketch.id);
  };
  const rename = (table: string, from: string, typed: string): void => {
    setRenaming(null);
    const to = typed.trim();
    if (!to || to === from) return;
    if (items.some((i) => i.record.name === to)) {
      complain(t("features.nameTaken", { name: to }));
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

  const movable = selected.filter((id) => doc.get(id) && !(doc.get(id) as { space?: string }).space);
  const picked = menu ? byId.get(menu.id) : undefined;
  const at = picked ? tokens.indexOf(picked.id) : -1;

  const sketchItems = (sketch: SketchRecord) => {
    const close = (): void => setMenu(null);
    const others = sketchList(doc).filter((s) => s.id !== sketch.id && samePlane(doc, s, sketch));
    const incoming = movable.filter((id) => sketchIdOf(doc.get(id)!) !== sketch.id);
    const own = movable.length > 0 && incoming.length === 0;
    return (
      <>
        <MenuItem testId="sketch-menu-plane" label={t("sketches.changePlane")} act={() => startSketch({ editing: sketch.name, take: [] })} close={close} />
        <MenuItem testId="sketch-menu-hide" label={sketch.hidden ? t("common.show") : t("common.hide")} act={() => run({ type: "update-sketch", name: sketch.name, changes: { hidden: !sketch.hidden } })} close={close} />
        {incoming.length > 0 && <MenuItem testId="sketch-menu-take" label={t("sketches.moveHere", { count: incoming.length })} act={() => moveTo(sketch, incoming, { type: "move-to-sketch", ids: incoming, sketch: sketch.id })} close={close} />}
        {own && <MenuItem testId="sketch-menu-split" label={t("sketches.splitOff", { count: movable.length })} act={() => splitOff(sketch)} close={close} />}
        {others.map((s) => {
          const ids = doc.all().filter((e) => !(e as { space?: string }).space && sketchIdOf(e) === sketch.id).map((e) => e.id);
          return <MenuItem key={s.id} testId="sketch-menu-merge" label={t("sketches.mergeInto", { name: s.name })} act={() => moveTo(s, ids, { type: "merge-sketches", from: sketch.name, into: s.name })} close={close} />;
        })}
      </>
    );
  };

  return (
    <aside className="featurelist" data-testid="feature-list" aria-label={t("features.heading")}>
      <div className="layerpanel-header">
        <span>{t("features.heading")}</span>
        <span className="featurelist-actions">
          <button type="button" className="btn ghost sm" title={t("sketches.newTitle")} data-testid="features-sketch" onClick={() => startSketch({ editing: null, take: [] })}>
            + {t("sketches.title")}
          </button>
          <button type="button" className="btn ghost sm" title={t("extrude.open")} data-testid="features-extrude" onClick={() => startExtrude()}>
            + {t("extrude.title")}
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
          const item = byId.get(token)!;
          const { record } = item;
          const state = states.get(token);
          const off = item.kind === "feature" && item.record.suppressed === true;
          const status = off ? "suppressed" : (state?.status ?? "waiting");
          const hidden = item.kind === "sketch" && item.record.hidden === true;
          const table = item.kind === "sketch" ? SKETCHES_TABLE : FEATURES_TABLE;
          return (
            <div
              key={token}
              className={`feature-row ${item.kind} ${status}${token === current ? " open" : ""}${hidden ? " unseen" : ""}${mark}`}
              data-testid={item.kind === "sketch" ? "feature-sketch" : "feature-row"}
              data-status={status}
              title={item.kind === "sketch" ? t("features.sketchTitle") : t("features.rowTitle")}
              onDoubleClick={() => edit(item)}
              onContextMenu={(e) => openMenu(e, token)}
              {...dragging(token)}
            >
              <span className="feature-icon" aria-hidden="true">
                {status === "failed" || status === "unsupported" ? "!" : item.kind === "sketch" ? "✎" : "▣"}
              </span>
              <span className="feature-text">
                {name(table, record.name)}
                {off && <small>{t("features.suppressed")}</small>}
                {hidden && <small>{t("sketches.hidden")}</small>}
                {state?.error && !off && <small className="feature-why">{coreText(state.error)}</small>}
              </span>
              <button type="button" className="feature-more" aria-label={t("features.actionsFor", { name: record.name })} data-testid="feature-more" onClick={(e) => openMenu(e, token)} onDoubleClick={(e) => e.stopPropagation()}>
                &#8942;
              </button>
            </div>
          );
        })}
      </div>
      {menu && picked && (
        <div ref={menuRef} className="structure-menu" style={{ left: menu.x, top: menu.y }} data-testid="feature-menu">
          <div className="structure-menu-head">{picked.record.name}</div>
          <MenuItem testId="feature-menu-edit" label={t("common.edit")} act={() => edit(picked)} disabled={picked.kind === "feature" && picked.record.type !== "extrude"} close={() => setMenu(null)} />
          {picked.kind === "sketch" && sketchItems(picked.record)}
          <MenuItem testId="feature-menu-rename" label={t("common.rename")} act={() => setRenaming({ table: picked.kind === "sketch" ? SKETCHES_TABLE : FEATURES_TABLE, name: picked.record.name })} close={() => setMenu(null)} />
          {picked.kind === "feature" && <MenuItem testId="feature-menu-suppress" label={picked.record.suppressed ? t("features.unsuppress") : t("features.suppress")} act={() => run({ type: "update-feature", name: picked.record.name, changes: { suppressed: !(picked.record as FeatureRecord).suppressed } })} close={() => setMenu(null)} />}
          <MenuItem testId="feature-menu-up" label={t("features.moveUp")} act={() => apply(moved(tokens, picked.id, tokens[at - 1]))} disabled={at <= 0} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-down" label={t("features.moveDown")} act={() => apply(moved(tokens, picked.id, tokens[at + 2] ?? null))} disabled={at >= tokens.length - 1} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-rollback" label={t("features.rollBack")} act={() => apply(moved(tokens, BAR, tokens[at + 1] ?? null))} disabled={tokens[at + 1] === BAR} close={() => setMenu(null)} />
          <MenuItem testId="feature-menu-delete" label={t("common.delete")} act={() => remove(picked)} disabled={picked.kind === "sketch" && sketchList(doc).length < 2} close={() => setMenu(null)} />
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
