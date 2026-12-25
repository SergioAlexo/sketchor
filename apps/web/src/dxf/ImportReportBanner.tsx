import { useEffect, useMemo, useState } from "react";
import { countSimplifiable, simplifyPolylineCommands } from "@sketchor/core";
import { bus, lastImportedEntities, reinterpretImportUnits, useApp } from "../state/store";
import { getSimplifyOnImport, getSimplifyTolerance, parseSimplifyTolerance, setSimplifyOnImport, setSimplifyTolerance } from "../simplifySettings";
import { DISPLAY_UNITS, dxfCodeToDisplayUnit, dxfUnitName } from "../units";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * A dismissible summary of the most recent import: for DXF/DWG, which entity
 * types were parsed vs. found-but-skipped (so an unsupported entity like
 * HATCH or DIMENSION is never silently dropped — see R8 in the engineering
 * brief) and which unit the file was read in; for SVG, whatever warnings the
 * parser produced (e.g. curve approximation, an unreadable file).
 *
 * A wrong unit silently makes every dimension wrong, so it is always shown.
 * When the file didn't state it (the unit was guessed from its drawing
 * defaults, or it has no hint at all), the banner turns amber and offers
 * one click to re-read the geometry in the right unit.
 */
export function ImportReportBanner() {
  const report = useApp((s) => s.importReport);
  const units = useApp((s) => s.importUnits);
  const dismissReport = useApp((s) => s.setImportReport);
  const dismissUnits = useApp((s) => s.setImportUnits);
  const warnings = useApp((s) => s.fileWarnings);
  const dismissWarnings = useApp((s) => s.setFileWarnings);

  // P-03b: offer (or, when the preference is on, just do) Simplify on a fresh import.
  const [tolText, setTolText] = useState(() => String(getSimplifyTolerance()));
  const [auto, setAuto] = useState(getSimplifyOnImport);
  const [simplified, setSimplified] = useState<{ count: number; tolerance: number } | null>(null);
  const tol = parseSimplifyTolerance(tolText);
  const simplifyAll = (mm: number): number => {
    const commands = simplifyPolylineCommands(lastImportedEntities(), mm);
    if (commands.length > 0) bus.execute({ type: "batch", commands });
    return commands.length / 2;
  };
  useEffect(() => {
    setSimplified(null);
    if (!report || !getSimplifyOnImport()) return;
    const mm = getSimplifyTolerance();
    const n = simplifyAll(mm);
    if (n > 0) setSimplified({ count: n, tolerance: mm });
  }, [report]);
  const candidates = useMemo(() => (report && !simplified ? countSimplifiable(lastImportedEntities(), tol ?? getSimplifyTolerance()) : 0), [report, simplified, tol]);

  if (report) {
    const { parsed, skipped } = report;
    const guessed = units !== null && (units.source === "inferred" || units.source === "none" || units.source === "conflict" || units.source === "svg-assumed");
    const clean = skipped.length === 0 && warnings.length === 0 && !guessed;
    const current = units ? dxfCodeToDisplayUnit(units.code) : null;
    const summary =
      skipped.length === 0
        ? parsed.length === 0
          ? t("import.nothing")
          : t("import.done", { list: parsed.map((p) => `${p.count} ${p.type}`).join(", ") })
        : t("import.skipped", { count: skipped.reduce((n, s) => n + s.count, 0), list: skipped.map((s) => `${s.count} ${s.type}`).join(", ") });
    return (
      <div className={`import-banner ${clean ? "clean" : "warn"}`} data-testid="import-report">
        <span className="import-banner-summary">
          {summary}
          {units && <> · {unitText(units.source, units.code)}</>}
          {warnings.length > 0 && <> · {warnings.map(coreText).join("; ")}</>}
        </span>
        {simplified && (
          <span className="import-banner-units" data-testid="import-simplified">
            {t("import.simplified", simplified)}
          </span>
        )}
        {!simplified && (candidates > 0 || auto) && (
          <span className="import-banner-units" data-testid="import-simplify">
            {t("import.dense", { count: candidates })}
            <input
              value={tolText}
              onChange={(e) => {
                setTolText(e.target.value);
                const mm = parseSimplifyTolerance(e.target.value);
                if (mm !== null) setSimplifyTolerance(mm);
              }}
              style={{ width: 44, margin: "0 4px" }}
              aria-label={t("import.toleranceLabel")}
              aria-invalid={tol === null}
            />
            {t("unit.mm")}
            <button
              className="btn ghost"
              disabled={tol === null || candidates === 0}
              onClick={() => {
                if (tol === null) return;
                const n = simplifyAll(tol);
                setSimplified({ count: n, tolerance: tol });
              }}
              title={t("import.simplifyTitle")}
            >
              {t("common.simplify")}
            </button>
            <label title={t("import.alwaysTitle")}>
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => {
                  setAuto(e.target.checked);
                  setSimplifyOnImport(e.target.checked);
                }}
              />{" "}{t("import.always")}
            </label>
          </span>
        )}
        {guessed && (
          <span className="import-banner-units" data-testid="import-units">
            {t("import.readAs")}
            {DISPLAY_UNITS.map((u) => (
              <button
                key={u.id}
                className={`btn ghost${u.id === current ? " active" : ""}`}
                onClick={() => reinterpretImportUnits(u.id)}
                title={t("import.rereadTitle", { unit: u.label })}
              >
                {u.label}
              </button>
            ))}
          </span>
        )}
        <button
          className="btn ghost"
          onClick={() => {
            dismissReport(null);
            dismissUnits(null);
            dismissWarnings([]);
          }}
          title={t("common.dismiss")}
        >
          ✕
        </button>
      </div>
    );
  }

  if (warnings.length > 0) {
    return (
      <div className="import-banner warn" data-testid="import-report">
        <span className="import-banner-summary">{warnings.map(coreText).join("; ")}</span>
        <button className="btn ghost" onClick={() => dismissWarnings([])} title={t("common.dismiss")}>
          ✕
        </button>
      </div>
    );
  }

  return null;
}

function unitText(source: string, code: number): string {
  const name = dxfUnitName(code);
  switch (source) {
    case "insunits":
      return `units: ${name}`;
    case "measurement":
      return t("import.units.measurement", { unit: name });
    case "inferred":
      return t("import.units.inferred", { unit: name });
    case "svg-assumed":
      return t("import.units.svg");
    case "conflict":
      return t("import.units.conflict", { unit: name });
    case "user":
      return t("import.units.user", { unit: name });
    default:
      return code
        ? t("import.units.unknown", { unit: name })
        : t("import.units.unknownMm");
  }
}
