import { useMemo, useState } from "react";
import { GRADIENT_NAMES, PALETTE, PATTERN_CATEGORIES, fillToHatch, lookupPattern, newEntityId, registeredPatterns, type Command, type HatchEntity } from "@sketchor/core";
import { bus, doc, useApp, type HatchSettings } from "../state/store";
import { paintFromSettings } from "../tools/hatchTool";
import { PatternSwatch } from "./PatternSwatch";
import { PatternLibrary } from "./PatternLibrary";
import { loadUserPatterns } from "./userLibrary";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

loadUserPatterns();

/**
 * Floating panel of the Hatch tool (H-04, replaces the old FillPanel): paint
 * kind (pattern / solid / gradient), pattern picker with a live swatch drawn by
 * the same engine as the canvas, scale, angle, island style, gap tolerance and
 * the three pick modes. "Convert fills" upgrades legacy colour fills to solid
 * hatches in one undo step.
 */

function Swatch({ s }: { s: HatchSettings }) {
  return <PatternSwatch paint={paintFromSettings(s)} />;
}

function convertFills(): number {
  const commands: Command[] = [];
  for (const e of doc.all()) {
    const h: HatchEntity | null = fillToHatch(e, newEntityId());
    if (!h) continue;
    const bare = { ...e } as Record<string, unknown>;
    delete bare.fill;
    commands.push({ type: "update-entity", entity: bare as unknown as typeof e }, { type: "add-entity", entity: h });
  }
  if (commands.length) bus.execute(commands.length === 1 ? commands[0] : { type: "batch", commands });
  return commands.length / 2;
}

/** Writes the panel's settings onto the hatch being edited (H-08), keeping its origin / double / own line families when the pattern is unchanged. */
function applyToHatch(id: string, s: HatchSettings): void {
  const h = doc.get(id);
  if (!h || h.type !== "hatch") return;
  let paint = paintFromSettings(s);
  const old = h.paint;
  if (paint.kind === "pattern" && old.kind === "pattern") {
    paint = { ...paint, ...(old.origin ? { origin: old.origin } : {}), ...(old.double ? { double: true } : {}) };
    if (old.name.toUpperCase() === paint.name.toUpperCase() && old.def) paint.def = old.def;
  }
  const { transparency: _t, backgroundColor: _b, ...rest } = h;
  void _t;
  void _b;
  bus.execute({
    type: "update-entity",
    entity: { ...rest, paint, style: s.style, ...(s.transparency > 0 ? { transparency: s.transparency } : {}), ...(s.backgroundColor && paint.kind === "pattern" ? { backgroundColor: s.backgroundColor } : {}) },
  });
}

const OTHER_CATEGORY = "Other";

export function HatchPanel() {
  const s = useApp((st) => st.hatchSettings);
  const set = useApp((st) => st.setHatchSettings);
  const revision = useApp((st) => st.revision);
  const [showLib, setShowLib] = useState(false);
  const edit = useApp((st) => st.hatchEdit);
  const setEdit = useApp((st) => st.setHatchEdit);
  const byCategory = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const p of registeredPatterns()) {
      const c = p.category ?? OTHER_CATEGORY;
      m.set(c, [...(m.get(c) ?? []), p.name]);
    }
    return [...m.entries()].sort((a, b) => (PATTERN_CATEGORIES.indexOf(a[0]) + 99) % 99 - (PATTERN_CATEGORIES.indexOf(b[0]) + 99) % 99);
  }, [revision, showLib]);
  const def = lookupPattern(s.pattern);
  const filledCount = doc.all().filter((e) => "fill" in e && e.fill).length;

  return (
    <div className="fill-panel" data-testid="hatch-panel" data-revision={revision} style={{ minWidth: 320 }}>
      {edit && (
        <div className="fill-row" data-testid="hatch-edit-bar">
          <strong>{t("hatchpanel.editing")}</strong>
          <button className="btn ghost" data-testid="hatch-edit-apply" onClick={() => applyToHatch(edit.id, s)}>{t("common.apply")}</button>
          <button className={`btn ghost ${edit.pickOrigin ? "active" : ""}`} data-testid="hatch-edit-origin" disabled={s.kind !== "pattern"} onClick={() => setEdit({ id: edit.id, pickOrigin: true })}>{t("hatchpanel.setOrigin")}</button>
          <button className="btn ghost" data-testid="hatch-edit-done" onClick={() => setEdit(null)}>{t("common.done")}</button>
        </div>
      )}
      <div className="fill-row">
        {(["pattern", "solid", "gradient"] as const).map((k) => (
          <button key={k} className={`btn ghost ${s.kind === k ? "active" : ""}`} data-testid={`hatch-kind-${k}`} onClick={() => set({ kind: k })}>
            {k === "pattern" ? t("hatchpanel.pattern") : k === "solid" ? t("hatchpanel.solid") : t("hatchpanel.gradient")}
          </button>
        ))}
        <span style={{ flex: 1 }} />
        {(["point", "objects", "match"] as const).map((m) => (
          <button key={m} className={`btn ghost ${s.mode === m ? "active" : ""}`} data-testid={`hatch-mode-${m}`} onClick={() => set({ mode: m })} title={m === "point" ? t("hatchpanel.pointTitle") : m === "objects" ? t("hatchpanel.objectsTitle") : t("hatchpanel.matchTitle")}>
            {m === "point" ? t("hatchpanel.points") : m === "objects" ? t("hatchpanel.objects") : t("hatchpanel.match")}
          </button>
        ))}
      </div>
      {s.kind === "pattern" && (
        <div className="fill-row">
          <Swatch s={s} />
          <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
            <select value={s.pattern} data-testid="hatch-pattern" onChange={(e) => set({ pattern: e.target.value, scale: lookupPattern(e.target.value)?.defaultScale?.mm ?? 1 })}>
              {!def && <option value={s.pattern}>{t("hatchpanel.notInLibrary", { name: s.pattern })}</option>}
              {byCategory.map(([cat, names]) => (
                <optgroup key={cat} label={coreText(cat)}>
                  {names.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <span className="straighten-hint" data-testid="hatch-desc">{coreText(def?.description ?? "")}</span>
            <button className={`btn ghost ${showLib ? "active" : ""}`} data-testid="hatch-library" onClick={() => setShowLib(!showLib)}>{t("hatchpanel.library")}</button>
          </div>
        </div>
      )}
      {s.kind === "pattern" && showLib && <PatternLibrary current={s.pattern} onPick={(p) => set({ pattern: p.name, scale: p.defaultScale?.mm ?? 1 })} />}
      {s.kind === "pattern" && (
        <div className="fill-row">
          <label>
            {t("common.scale")}{" "}
            <input type="number" min={0.001} step="any" value={s.scale} style={{ width: 70 }} data-testid="hatch-scale" onChange={(e) => Number(e.target.value) > 0 && set({ scale: Number(e.target.value) })} />
          </label>
          <label>
            {t("common.angle")}{" "}
            <input type="number" step="any" value={s.angle} style={{ width: 60 }} data-testid="hatch-angle" onChange={(e) => set({ angle: Number(e.target.value) || 0 })} />°
          </label>
        </div>
      )}
      {s.kind === "solid" && (
        <div className="fill-swatches">
          {PALETTE.map((c) => (
            <button key={c} className={`fill-swatch ${s.solidColor === c ? "active" : ""}`} style={{ background: c }} title={c} data-testid={`hatch-swatch-${c}`} onClick={() => set({ solidColor: c })} />
          ))}
          <label className="fill-swatch fill-swatch-custom" title={t("hatchpanel.customColour")}>
            <input type="color" value={s.solidColor} onChange={(e) => set({ solidColor: e.target.value })} data-testid="hatch-custom" />
          </label>
        </div>
      )}
      {s.kind === "gradient" && (
        <div className="fill-row">
          <Swatch s={s} />
          <input type="color" value={s.gradientColors[0]} data-testid="hatch-grad-1" onChange={(e) => set({ gradientColors: [e.target.value, s.gradientColors[1]] })} />
          <input type="color" value={s.gradientColors[1]} data-testid="hatch-grad-2" onChange={(e) => set({ gradientColors: [s.gradientColors[0], e.target.value] })} />
          <select value={s.gradientName} data-testid="hatch-grad-name" onChange={(e) => set({ gradientName: e.target.value })}>
            {GRADIENT_NAMES.map((n) => (
              <option key={n} value={n}>
                {n.charAt(0) + n.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </div>
      )}
      {s.kind === "gradient" && (
        <div className="fill-row">
          <label>
            {t("common.angle")}{" "}<input type="number" step="any" value={s.gradientAngle} style={{ width: 60 }} data-testid="hatch-grad-angle" onChange={(e) => set({ gradientAngle: Number(e.target.value) || 0 })} />°
          </label>
          <label title={t("hatchpanel.centredTitle")}>
            <input type="checkbox" checked={s.gradientCentered} data-testid="hatch-grad-centered" onChange={(e) => set({ gradientCentered: e.target.checked })} />{" "}{t("hatchpanel.centred")}
          </label>
          <label>
            {t("hatchpanel.shift")}{" "}<input type="number" step={0.1} min={-1} max={1} disabled={s.gradientCentered} value={s.gradientShift} style={{ width: 55 }} onChange={(e) => set({ gradientShift: Math.max(-1, Math.min(1, Number(e.target.value) || 0)) })} />
          </label>
        </div>
      )}
      <div className="fill-row">
        <label title={t("hatchpanel.transparencyTitle")}>
          {t("hatchpanel.transparency")}{" "}
          <input type="number" min={0} max={100} step={5} value={Math.round(s.transparency * 100)} style={{ width: 55 }} data-testid="hatch-transparency" onChange={(e) => set({ transparency: Math.max(0, Math.min(1, (Number(e.target.value) || 0) / 100)) })} />%
        </label>
        {s.kind === "pattern" && (
          <label title={t("hatchpanel.backgroundTitle")}>
            <input type="checkbox" checked={s.backgroundColor !== ""} data-testid="hatch-bg-on" onChange={(e) => set({ backgroundColor: e.target.checked ? "#ffffcc" : "" })} />{" "}{t("hatchpanel.background")}{" "}
            <input type="color" value={s.backgroundColor || "#ffffcc"} disabled={s.backgroundColor === ""} data-testid="hatch-bg" onChange={(e) => set({ backgroundColor: e.target.value })} />
          </label>
        )}
      </div>
      <div className="fill-row">
        <label>
          {t("hatchpanel.islands")}{" "}
          <select value={s.style} data-testid="hatch-style" onChange={(e) => set({ style: e.target.value as HatchSettings["style"] })}>
            <option value="normal">{t("hatchpanel.normal")}</option>
            <option value="outer">{t("hatchpanel.outer")}</option>
            <option value="ignore">{t("hatchpanel.ignore")}</option>
          </select>
        </label>
        <label title={t("hatchpanel.gapTitle")}>
          {t("hatchpanel.gap")}{" "}
          <input type="number" min={0} step="any" value={s.gapTol} style={{ width: 60 }} data-testid="hatch-gap" onChange={(e) => set({ gapTol: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
        <label title={t("hatchpanel.associativeTitle")}>
          <input type="checkbox" checked={s.associative} data-testid="hatch-assoc" onChange={(e) => set({ associative: e.target.checked })} />{" "}{t("hatchpanel.associative")}
        </label>
      </div>
      <div className="fill-row">
        <span className="straighten-hint" data-testid="hatch-hint">
          {s.mode === "match" ? t("hatchpanel.hintMatch") : s.mode === "objects" ? t("hatchpanel.hintObjects") : t("hatchpanel.hintPoint")}
        </span>
        <button className="btn ghost" disabled={filledCount === 0} data-testid="hatch-convert" onClick={convertFills} title={t("hatchpanel.convertTitle")}>
          {t("hatchpanel.convert", { count: filledCount })}
        </button>
      </div>
    </div>
  );
}
