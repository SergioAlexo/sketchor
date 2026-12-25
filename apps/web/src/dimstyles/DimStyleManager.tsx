import { useMemo, useRef, useState } from "react";
import {
  DEFAULT_DIM_STYLE,
  DIM_STYLE_FIELDS,
  DIM_STYLE_PRESETS,
  DIM_STYLE_TABS,
  diffDimStyles,
  dimStyleOf,
  canvasFontFamily,
  dimRunColor,
  dimTextFillBox,
  drawnDimStyle,
  importStylesFromFile,
  layoutInStyle,
  stylesFromFile,
  newStyleCommand,
  presetCommand,
  styleUsage,
  withoutChildField,
  withStyleField,
  type DimensionEntity,
  type DimFamily,
  type DimStyleField,
  type DimStyleTab,
  type StyleScope,
  type TableRecord,
} from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { DimOverrides } from "./DimOverrides";
import { useDimStyleUi } from "./dimStyleUi";
import { useEscape } from "../useEscape";
import { pickerAccept } from "../android/androidBridge";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * The dimension style manager (D-03): the styles in the drawing, a live
 * preview of all nine dimension kinds drawn with the selected one, the form
 * grouped like AutoCAD's dialog, child styles per family, and a compare table.
 * Every edit is one `put-table-record`, i.e. one undo step that restyles every
 * dimension using the style.
 */

const families = (): { id: StyleScope; label: string }[] => [
  { id: "parent", label: t("dimstyles.parent") },
  { id: "angular", label: t("dimstyles.angular") },
  { id: "radial", label: t("dimstyles.radial") },
  { id: "diametric", label: t("dimstyles.diametric") },
  { id: "ordinate", label: t("dimstyles.ordinate") },
];

const dim = (kind: DimensionEntity["kind"], pts: [number, number][], extra: Partial<DimensionEntity> = {}): DimensionEntity => ({
  id: kind,
  type: "dimension",
  kind,
  defPoints: pts.map(([x, y]) => ({ x, y })),
  driving: false,
  ...extra,
});

/** One sample of every kind, laid out on a grid so a style change shows everywhere at once. */
const SAMPLES: DimensionEntity[] = [
  dim("linear", [[0, 0], [40, 0], [20, 9]], { angle: 0 }),
  dim("aligned", [[0, 30], [30, 45], [10, 50]]),
  dim("linear", [[55, 0], [55, 30], [70, 15]], { angle: Math.PI / 2 }),
  dim("angular3p", [[90, 0], [125, 0], [105, 30], [112, 18]]),
  dim("radial", [[20, 80], [32, 86]]),
  dim("diametric", [[70, 80], [82, 88]]),
  dim("arclength", [[110, 70], [124, 70], [110, 84], [118, 80]]),
  dim("ordinate", [[0, 60], [50, 66], [50, 76]], { axis: "x" }),
];

function Preview({ style, revision }: { style: ReturnType<typeof dimStyleOf>; revision: number }) {
  const parts = useMemo(() => {
    const out: { key: string; d: string; fill: boolean; color: string; box?: boolean }[] = [];
    const texts: { key: string; x: number; y: number; rot: number; h: number; s: string; color: string; font: string; wide: number }[] = [];
    // Circles / arcs the radial kinds measure.
    const circles: { cx: number; cy: number; r: number }[] = [{ cx: 20, cy: 80, r: 12 }, { cx: 70, cy: 80, r: 12 }];
    SAMPLES.forEach((e, i) => {
      const geo = e.kind === "radial" ? { pts: e.defPoints, circle: { center: e.defPoints[0], radius: 12 } } : e.kind === "diametric" ? { pts: e.defPoints, circle: { center: e.defPoints[0], radius: 12 } } : { pts: e.defPoints };
      const st = dimStyleOf(style, undefined, e.kind);
      const l = layoutInStyle(e, st, geo, doc);
      const own = "currentColor";
      const look = l.textStyle ? doc.getRecord("textStyles", l.textStyle) : undefined;
      l.lines.forEach((p, j) => out.push({ key: `l${i}.${j}`, d: "M" + p.map((q) => `${q.x} ${q.y}`).join("L"), fill: false, color: dimRunColor(l, j) ?? own }));
      l.fills.forEach((p, j) => out.push({ key: `f${i}.${j}`, d: "M" + p.map((q) => `${q.x} ${q.y}`).join("L") + "Z", fill: true, color: dimRunColor(l, -1) ?? own }));
      (l.text ? [l.text, ...(l.more ?? [])] : []).forEach((x, j) => {
        if (l.textFill) out.push({ key: `b${i}.${j}`, d: "M" + dimTextFillBox(x, l.textFill.pad).map((q) => `${q.x} ${q.y}`).join("L") + "Z", fill: true, box: true, color: l.textFill.color === "background" ? "var(--panel)" : l.textFill.color });
        texts.push({ key: `t${i}.${j}`, x: x.at.x, y: x.at.y, rot: x.rotation, h: x.height, s: x.text, color: l.colors?.text ?? own, font: canvasFontFamily(String(look?.font ?? "")), wide: drawnDimStyle(st, doc).textAspect ?? 1 });
      });
    });
    return { out, texts, circles };
  }, [style, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <svg viewBox="-12 -12 160 112" className="dimstyle-preview" data-testid="dimstyle-preview">
      <g transform="translate(0 88) scale(1 -1)" fill="none" stroke="currentColor" strokeWidth="0.25">
        {parts.circles.map((c, i) => (
          <circle key={i} cx={c.cx} cy={c.cy} r={c.r} />
        ))}
        <path d="M122 70 A12 12 0 0 1 110 82" />
        {parts.out.map((p) => (
          <path key={p.key} d={p.d} fill={p.fill ? p.color : "none"} stroke={p.box ? "none" : p.color} />
        ))}
      </g>
      <g transform="translate(0 88) scale(1 -1)" fill="currentColor" stroke="none">
        {parts.texts.map((t) => (
          <text key={t.key} transform={`translate(${t.x} ${t.y}) scale(1 -1) rotate(${(-t.rot * 180) / Math.PI}) scale(${t.wide} 1)`} fontSize={t.h} fontFamily={t.font} fill={t.color} textAnchor="middle" dominantBaseline="central">
            {t.s}
          </text>
        ))}
      </g>
    </svg>
  );
}

function FieldInput({ f, value, onChange }: { f: DimStyleField; value: unknown; onChange: (v: unknown) => void }) {
  const id = `dimstyle-${f.key}`;
  if (f.type === "boolean")
    return <input id={id} data-testid={id} type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
  if (f.type === "enum")
    return (
      <select id={id} data-testid={id} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
        {f.options.map((o) => (
          <option key={o} value={o}>
            {o === "" ? t("dimstyles.same") : coreText(o)}
          </option>
        ))}
      </select>
    );
  if (f.type === "number")
    return (
      <input
        id={id}
        data-testid={id}
        type="number"
        min={f.min}
        max={f.max}
        step={f.step ?? "any"}
        defaultValue={Number(value)}
        key={String(value)}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n !== value) onChange(n);
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
    );
  // A text style or an arrow block is a record of the drawing: offer the ones there are.
  const names = f.key === "arrowBlock" ? doc.records("blocks") : f.key === "textStyle" ? [{ name: "Standard" }, ...doc.records("textStyles").filter((r) => r.name !== "Standard")] : null;
  if (names)
    return (
      <select id={id} data-testid={id} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
        {[...new Set([...(f.key === "arrowBlock" ? [""] : []), String(value ?? ""), ...names.map((r) => r.name)])].map((o) => (
          <option key={o} value={o}>
            {o === "" ? t("dimstyles.compareNone") : o}
          </option>
        ))}
      </select>
    );
  return (
    <input
      id={id}
      data-testid={id}
      type="text"
      defaultValue={String(value ?? "")}
      key={String(value)}
      onBlur={(e) => e.target.value !== value && onChange(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function DimStyleManager() {
  const open = useDimStyleUi((s) => s.open);
  const setOpen = useDimStyleUi((s) => s.setOpen);
  const revision = useApp((s) => s.revision);
  const [selected, setSelected] = useState<string>("");
  const [tab, setTab] = useState<DimStyleTab>("Lines");
  const [scope, setScope] = useState<StyleScope>("parent");
  const [newName, setNewName] = useState("");
  const [compareWith, setCompareWith] = useState("");
  const [note, setNote] = useState("");

  const records = useMemo<TableRecord[]>(() => doc.records("dimStyles"), [revision, open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Every hook stays above the early return: one below it crashes the app the moment the manager opens.
  const importRef = useRef<HTMLInputElement>(null);
  useEscape(open, () => setOpen(false));
  if (!open) return null;

  const current = doc.settings.currentDimStyle ?? "";
  const name = records.some((r) => r.name === selected) ? selected : (records.find((r) => r.name === current) ?? records[0])?.name ?? "";
  const record = records.find((r) => r.name === name);
  const family = scope === "parent" ? null : (scope as DimFamily);
  const style = dimStyleOf(record ?? { name: "Standard" });
  const effective = dimStyleOf(record ?? { name: "Standard" }, undefined, family === "angular" ? "angular2l" : family === "radial" ? "radial" : family === "diametric" ? "diametric" : family === "ordinate" ? "ordinate" : undefined);
  const childOverrides = family ? ((record?.children as Record<string, Record<string, unknown>> | undefined)?.[family] ?? {}) : {};
  const fields = DIM_STYLE_FIELDS.filter((f) => f.tab === tab);
  const used = record ? styleUsage(doc.all(), record.name) : 0;
  const other = records.find((r) => r.name === compareWith);
  const diffs = record && other ? diffDimStyles(dimStyleOf(record), dimStyleOf(other)) : [];

  // D-03: dimension styles from another drawing (a company template, DXF or .sketchor); existing names are never overwritten.
  const importFrom = async (file: File) => {
    try {
      const r = importStylesFromFile(doc, stylesFromFile(file.name, new Uint8Array(await file.arrayBuffer())));
      if (r.command) bus.execute(r.command);
      setNote(r.added.length ? t("dimstyles.imported", { names: r.added.join(", "), kept: r.skipped.length ? t("dimstyles.kept", { names: r.skipped.join(", ") }) : "" }) : r.skipped.length ? t("dimstyles.nothingNew", { names: r.skipped.join(", ") }) : t("dimstyles.noneInFile"));
    } catch (err) {
      setNote(t("common.couldNotRead", { file: file.name, error: (err as Error).message }));
    }
  };
  const run = (cmd: ReturnType<typeof newStyleCommand>, ok: string): boolean => {
    if (!cmd) {
      setNote(t("dimstyles.nameTaken"));
      return false;
    }
    bus.execute(cmd);
    setNote(ok);
    return true;
  };

  const edit = (key: string, value: unknown) => {
    if (!record) return;
    bus.execute({ type: "put-table-record", table: "dimStyles", record: withStyleField(record, key, value, scope) });
  };

  return (
    <div className="cmdpalette-backdrop" onMouseDown={() => setOpen(false)} data-testid="dimstyle-manager">
      <div className="shortcuts-panel dimstyle-panel" onMouseDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-panel-head">
          <h2>{t("dimstyles.heading")}</h2>
          <button className="shortcuts-panel-close" onClick={() => setOpen(false)} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="dimstyle-body">
          <div className="dimstyle-list">
            {records.length === 0 && <div className="shortcuts-desc">{t("dimstyles.none")}</div>}
            {records.map((r) => (
              <button key={r.name} className={`dimstyle-item ${r.name === name ? "on" : ""}`} onClick={() => setSelected(r.name)} data-testid={`dimstyle-item-${r.name}`}>
                {r.name}
                {r.name === current && <span className="dimstyle-current">{" "}{t("styles.current")}</span>}
              </button>
            ))}
            <div className="dimstyle-actions">
              <select value="" onChange={(e) => e.target.value && run(presetCommand(records, e.target.value), t("dimstyles.added", { name: e.target.value }))} data-testid="dimstyle-add-preset">
                <option value="">{t("dimstyles.addPreset")}</option>
                {DIM_STYLE_PRESETS.filter((p) => !records.some((r) => r.name === p.name)).map((p) => (
                  <option key={p.name}>{p.name}</option>
                ))}
              </select>
              <input placeholder={t("styles.newName")} value={newName} onChange={(e) => setNewName(e.target.value)} data-testid="dimstyle-new-name" />
              <button
                onClick={() => run(newStyleCommand(records, record, newName), t("dimstyles.created", { name: newName.trim(), base: name || t("dimstyles.defaults") })) && (setSelected(newName.trim()), setNewName(""))}
                data-testid="dimstyle-new"
              >
                {t("styles.newFrom")}
              </button>
              <button onClick={() => importRef.current?.click()} title={t("dimstyles.importTitle")} data-testid="dimstyle-import">
                {t("dimstyles.import")}
              </button>
              <input
                ref={importRef}
                type="file"
                accept={pickerAccept(".dxf,.sketchor")}
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void importFrom(f);
                  e.target.value = "";
                }}
              />
              <button disabled={!record || name === current} onClick={() => bus.execute({ type: "set-settings", patch: { currentDimStyle: name } })} data-testid="dimstyle-set-current">
                {t("styles.setCurrent")}
              </button>
              <button
                disabled={!record || used > 0 || name === current}
                title={used > 0 ? t("dimstyles.used", { count: used }) : name === current ? t("dimstyles.isCurrent") : t("dimstyles.deleteTitle")}
                onClick={() => bus.execute({ type: "delete-table-record", table: "dimStyles", name })}
                data-testid="dimstyle-delete"
              >
                {t("common.delete")}
              </button>
            </div>
            {note && <div className="shortcuts-desc">{note}</div>}
          </div>
          <div className="dimstyle-main">
            <Preview style={effective} revision={revision} />
            <DimOverrides />
            <div className="dimstyle-scope">
              <span className="shortcuts-desc">{t("dimstyles.edit")}</span>
              {families().map((f) => (
                <button key={f.id} className={scope === f.id ? "on" : ""} onClick={() => setScope(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            <div className="dimstyle-tabs">
              {DIM_STYLE_TABS.map((id) => (
                <button key={id} className={tab === id ? "on" : ""} onClick={() => setTab(id)} data-testid={`dimstyle-tab-${id}`}>
                  {coreText(id)}
                </button>
              ))}
            </div>
            {record ? (
              <div className="dimstyle-form">
                {fields.map((f) => {
                  const overridden = family ? f.key in childOverrides : false;
                  return (
                    <label key={f.key} className="dimstyle-row" title={f.dxf}>
                      <span>
                        {coreText(f.label)}
                        {family && overridden && (
                          <button className="dimstyle-reset" title={t("dimstyles.useParent")} onClick={() => bus.execute({ type: "put-table-record", table: "dimStyles", record: withoutChildField(record, f.key, family) })}>
                            &#8635;
                          </button>
                        )}
                      </span>
                      <FieldInput f={f} value={effective[f.key]} onChange={(v) => edit(f.key, v)} />
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="shortcuts-desc">{t("dimstyles.selectToEdit")}</div>
            )}
            <div className="dimstyle-compare">
              <span className="shortcuts-desc">{t("dimstyles.compare")}</span>
              <select value={compareWith} onChange={(e) => setCompareWith(e.target.value)} data-testid="dimstyle-compare">
                <option value="">{t("dimstyles.compareNone")}</option>
                {records.filter((r) => r.name !== name).map((r) => (
                  <option key={r.name}>{r.name}</option>
                ))}
              </select>
              {other && diffs.length === 0 && <span className="shortcuts-desc">{t("dimstyles.identical")}</span>}
              {diffs.length > 0 && (
                <table className="dimstyle-diff" data-testid="dimstyle-diff">
                  <thead>
                    <tr>
                      <th>{t("dimstyles.setting")}</th>
                      <th>{name}</th>
                      <th>{other?.name}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffs.map((d) => (
                      <tr key={d.key}>
                        <td>{coreText(DIM_STYLE_FIELDS.find((f) => f.key === d.key)?.label ?? d.key)}</td>
                        <td>{String(d.a)}</td>
                        <td>{String(d.b)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="shortcuts-desc">
              {t("dimstyles.footer", { count: used, height: DEFAULT_DIM_STYLE.textHeight })} {style.name}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
