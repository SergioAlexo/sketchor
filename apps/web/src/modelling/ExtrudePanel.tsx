import { useEffect, useMemo, useRef, useState } from "react";
import {
  activeInputs, EXTRUDE_MESSAGES, FEATURE_MESSAGES, featureList, featureScript, findRegion, isRegionRefs, lengthInput, MAX_DEPTH, MIN_DEPTH, modelList, newFeatureId, nextFeatureName, openSketchOf,
  paramEnv, PARAMS_TABLE, regionsBySketch, regionsInput, regionsOfInput, sketchList, sketchShapes, solidByDefault, type FeatureRecord, type FeatureValue, type ScriptInput, type SketchRegion,
} from "@sketchor/core";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";
import { bus, doc, useApp } from "../state/store";
import { factorFromMm, formatArea } from "../units";
import { useEscape } from "../useEscape";
import { useExtrudeUi } from "./extrudeUi";
import { useViewer } from "../model3d/viewerStore";
import { usePart, useRolledBackTo } from "./partStore";
import { pickedCorner, pickedFace } from "./picked";
import { endPanel } from "./sketchUi";
import { clearStage, extrudeSpan, frameOfSketch, useStage } from "./stage";

/**
 * Makes an Extrude feature of closed shapes, or changes one. The fields are the inputs of its script, in that order; the shapes, and the
 * face or corner it goes up to, are picked in the 3D view beside it.
 */
export function ExtrudePanel() {
  const open = useExtrudeUi((s) => s.open);
  const editing = useExtrudeUi((s) => s.editing);
  // A new panel for every feature, so that nothing of the last one stays in the fields.
  return open ? <Panel key={editing ?? ""} editing={editing} /> : null;
}

/** Which regions are on to begin with: the feature's own; for a new one those the selected shapes enclose, else the usual ones of one sketch. */
function firstChoice(regions: readonly SketchRegion[], feature: FeatureRecord | undefined): Set<number> {
  const where = (wanted: (r: SketchRegion) => boolean): Set<number> => new Set(regions.flatMap((r, i) => (wanted(r) ? [i] : [])));
  const saved = feature?.inputs.regions;
  if (saved !== undefined) {
    // What is left of them, when some are gone.
    const found = regionsOfInput(saved, regions);
    const now = new Set("regions" in found ? found.regions : isRegionRefs(saved) ? saved.map((ref) => findRegion(regions, ref)) : []);
    return where((r) => now.has(r));
  }
  const selected = new Set(useApp.getState().selection);
  if (selected.size > 0) {
    const enclosed = where((r) => r.loops[0].every((c) => selected.has(c.name) || selected.has(c.name.replace(/\.\d+$/, ""))));
    if (enclosed.size > 0) return enclosed;
  }
  // The sketch somebody has just drawn in.
  const open = openSketchOf(doc);
  const last = regions.some((r) => r.sketch === open) ? open : regions.at(-1)?.sketch;
  return where((r) => r.sketch === last && solidByDefault(r));
}

/** A saved length as the user would type it: an expression as it was, a number in the display unit. */
export function lengthText(value: FeatureValue | undefined, factor: number): string {
  if (typeof value === "object" && "expr" in value) return value.expr;
  return typeof value === "number" ? String(Math.round(value * factor * 1e6) / 1e6) : "";
}

function labelOf(name: string, end: string): string {
  switch (name) {
    case "result":
      return t("extrude.result");
    case "end":
      return t("extrude.end");
    case "depth":
      return t("extrude.depth");
    case "face":
      return end === "part" ? t("extrude.part") : t("extrude.face");
    case "corner":
      return t("extrude.corner");
    case "symmetric":
      return end === "all" ? t("extrude.bothWays") : t("extrude.symmetric");
    case "flip":
      return t("extrude.flip");
    default:
      return name;
  }
}

function choiceLabel(choice: string): string {
  switch (choice) {
    case "add":
      return t("extrude.resultAdd");
    case "remove":
      return t("extrude.resultRemove");
    case "intersect":
      return t("extrude.resultIntersect");
    case "new":
      return t("extrude.resultNew");
    case "blind":
      return t("extrude.endBlind");
    case "all":
      return t("extrude.endAll");
    case "next":
      return t("extrude.endNext");
    case "face":
      return t("extrude.endFace");
    case "part":
      return t("extrude.endPart");
    case "corner":
      return t("extrude.endCorner");
    default:
      return choice;
  }
}

function Panel({ editing }: { editing: string | null }) {
  const unit = useApp((s) => s.displayUnit);
  const tab = useApp((s) => s.activeSessionId);
  const frames = usePart((s) => s.parts[tab]?.frames);
  const rollback = usePart((s) => s.parts[tab]?.rollback ?? null);
  const feature = useMemo(() => featureList(doc).find((f) => f.name === editing), [editing]);
  // Only what stands above the feature can be used for it; a new one goes in at the rollback bar.
  const { regions, tooLarge } = useMemo(() => {
    const list = modelList(doc);
    const at = list.findIndex((i) => i.id === (feature?.id ?? rollback));
    const above = new Set((at < 0 ? list : list.slice(0, at)).map((i) => i.id));
    const sketches = sketchList(doc).filter((s) => above.has(s.id));
    const all = regionsBySketch(sketchShapes(doc));
    return { regions: sketches.flatMap((s) => all.get(s.id) ?? []), tooLarge: sketches.some((s) => all.get(s.id) === null) };
  }, [feature, rollback]);
  const [on, setOn] = useState<ReadonlySet<number>>(() => firstChoice(regions, feature));
  const [given, setGiven] = useState<Record<string, unknown>>(() => ({ ...feature?.inputs, depth: feature?.inputs.depth === undefined ? (unit === "in" ? "0.5" : unit === "mm" ? "10" : "1") : lengthText(feature.inputs.depth, factorFromMm(unit)) }));
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const turned = useRef(feature !== undefined);
  const model = usePart((s) => s.parts[tab]?.model ?? null);
  const part = usePart((s) => s.parts[tab]);
  const selection = useViewer((s) => s.selection);
  useRolledBackTo(tab, feature?.id ?? null);
  useEscape(true, () => endPanel(false));
  useEffect(() => field.current?.select(), []);

  const script = featureScript("extrude")!;
  const fields = activeInputs(script, given).filter((i) => i.type !== "regions");
  const target = fields.find((i) => i.type === "face" || i.type === "corner");
  const wanted = target && given[target.name] === undefined ? target : undefined;
  const value = (name: string): unknown => given[name] ?? script.inputs.find((i) => i.name === name)?.default;
  const put = (name: string, v: unknown): void => {
    setError(null);
    setGiven((now) => {
      const next = { ...now, [name]: v };
      if (name === "flip") turned.current = true;
      // A cut drawn on a face goes into the part, not away from it.
      if (name === "result" && !turned.current) next.flip = (v === "remove" || v === "intersect") && regions.some((r, i) => on.has(i) && typeof sketchList(doc).find((s) => s.id === r.sketch)?.plane?.on === "object");
      return next;
    });
  };
  useEffect(() => {
    const ref = wanted && part && (wanted.type === "face" ? pickedFace(part, selection, false) : pickedCorner(part, selection));
    if (!ref) return;
    put(wanted.name, ref);
    useViewer.getState().setSelection([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, wanted?.name]);

  const typed = lengthInput(String(given.depth), paramEnv(doc.records(PARAMS_TABLE)), 1 / factorFromMm(unit));
  const mm = typed.ok && Math.abs(typed.mm) >= MIN_DEPTH && Math.abs(typed.mm) <= MAX_DEPTH ? typed.mm : null;
  const toggle = (i: number): void => {
    setOn((now) => {
      const next = new Set(now);
      if (!next.delete(i)) next.add(i);
      return next;
    });
    setError(null);
  };
  const [end, symmetric, flip] = [value("end") as string, value("symmetric") === true, value("flip") === true];
  useEffect(() => {
    const places = new Map(sketchList(doc).map((s) => [s.id, frameOfSketch(doc, s, frames)]));
    const shown = regions.flatMap((region, i) => {
      const frame = places.get(region.sketch);
      return frame ? [{ region, frame, on: on.has(i), i }] : [];
    });
    useStage.setState({
      regions: shown,
      preview: shown.flatMap(({ region, frame, on: chosen }) => {
        const span = chosen ? extrudeSpan({ end, symmetric, flip, depth: mm }, frame, model?.bounds ?? null) : null;
        return span ? [{ region, frame, from: span[0], to: span[1] }] : [];
      }),
      // While the end is being picked, a click is for the part.
      onRegion: wanted ? null : (n) => toggle(shown[n].i),
    });
  }, [regions, on, mm, end, symmetric, flip, frames, model, wanted]);
  useEffect(() => clearStage, []);

  const create = (): void => {
    const depthAsked = fields.some((i) => i.name === "depth");
    const wrong = on.size === 0 ? EXTRUDE_MESSAGES.regions : depthAsked && !typed.ok ? typed.error : depthAsked && mm === null ? EXTRUDE_MESSAGES.depth : wanted ? EXTRUDE_MESSAGES.target : null;
    if (wrong) {
      setError(coreText(wrong));
      return;
    }
    // Only what matters and is not as usual is saved; null takes out what an older choice left.
    const inputs: Record<string, FeatureValue | null> = Object.fromEntries(script.inputs.map((i) => [i.name, null]));
    for (const { name, type, default: usual } of fields) {
      const v = type === "length" && typed.ok ? typed.value : value(name);
      if (v !== usual) inputs[name] = v as FeatureValue;
    }
    inputs.regions = regionsInput(regions, regions.filter((_, i) => on.has(i)));
    if (feature) bus.execute({ type: "update-feature", name: feature.name, changes: { inputs } });
    else {
      // A new feature goes in above the rollback bar: it is made from the part as it is shown.
      const index = modelList(doc).findIndex((i) => i.id === rollback);
      // The name is saved in the file, so it is English like a layer's.
      const made: FeatureRecord = { name: nextFeatureName(doc, script.name), id: newFeatureId(), order: 0, type: "extrude", inputs: Object.fromEntries(Object.entries(inputs).filter(([, v]) => v !== null)) as FeatureRecord["inputs"] };
      bus.execute({ type: "add-feature", feature: made, ...(index >= 0 ? { index } : {}) });
    }
    endPanel(true);
  };

  const fieldOf = (input: ScriptInput): JSX.Element => {
    const { name, type, choices } = input;
    const label = labelOf(name, end);
    const testId = `extrude-${name}`;
    const picked = given[name] !== undefined;
    return (
      <label key={name} className="settings-row">
        <span className="settings-text">
          {label}
          {type === "length" && <small>{t("extrude.depthNote")}</small>}
        </span>
        {type === "choice" ? (
          <select data-testid={testId} value={value(name) as string} onChange={(e) => put(name, e.target.value)}>
            {choices!.map((c) => (
              <option key={c} value={c}>
                {choiceLabel(c)}
              </option>
            ))}
          </select>
        ) : type === "yesno" ? (
          <input type="checkbox" data-testid={testId} checked={value(name) === true} onChange={(e) => put(name, e.target.checked)} />
        ) : type === "face" || type === "corner" ? (
          <button type="button" className={`btn sm${picked ? "" : " primary"}`} data-testid={testId} onClick={() => put(name, undefined)}>
            {picked ? t("extrude.pickAgain") : t("extrude.pick")}
          </button>
        ) : (
          <input ref={field} type="text" className="extrude-depth" data-testid={testId} value={String(given[name])} onChange={(e) => put(name, e.target.value)} />
        )}
      </label>
    );
  };

  const area = regions.reduce((sum, r, i) => (on.has(i) ? sum + r.area : sum), 0);
  return (
    <form
      className="feature-dialog"
      role="dialog"
      aria-label={t("extrude.title")}
      data-testid="extrude-panel"
      onKeyDown={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        create();
      }}
    >
      <h2>{feature ? feature.name : t("extrude.title")}</h2>
      {regions.length === 0 ? (
        <p className="extrude-note" data-testid="extrude-none">
          {tooLarge ? coreText(FEATURE_MESSAGES.tooLarge) : t("extrude.nothingClosed")}
        </p>
      ) : (
        <>
          <p className="extrude-note">{t("extrude.hint", { on: on.size, count: regions.length, area: formatArea(area, unit) })}</p>
          <div className="region-chips" role="group" aria-label={t("extrude.regions")}>
            {regions.map((_, i) => (
              <button key={i} type="button" role="checkbox" aria-checked={on.has(i)} aria-label={t("extrude.region", { number: i + 1 })} className={on.has(i) ? "on" : undefined} data-testid={`extrude-region-${i}`} onClick={() => toggle(i)}>
                {i + 1}
              </button>
            ))}
          </div>
          {fields.map(fieldOf)}
        </>
      )}
      {error && (
        <p className="extrude-note error" role="alert" data-testid="extrude-error">
          {error}
        </p>
      )}
      <div className="extrude-actions">
        <button type="button" className="btn ghost" data-testid="extrude-cancel" onClick={() => endPanel(false)}>
          {t("common.cancel")}
        </button>
        {regions.length > 0 && (
          <button type="submit" className="btn primary" data-testid="extrude-create">
            {feature ? t("common.save") : t("extrude.create")}
          </button>
        )}
      </div>
    </form>
  );
}
