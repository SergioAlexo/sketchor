import { dimOverrideDiff, saveOverridesCommand, withoutOverride, type DimensionEntity } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * D-03: what the selected dimension has different from its style, each with a way back, and "Save to style".
 * Reads the selection itself, so any panel can show it with a bare `<DimOverrides />`; nothing when the selection is
 * not one dimension with overrides.
 */
export function DimOverrides() {
  const selection = useApp((s) => s.selection);
  useApp((s) => s.revision);
  const dim = selection.length === 1 ? doc.get(selection[0]) : undefined;
  if (dim?.type !== "dimension") return null;
  const record = dim.style ? doc.getRecord("dimStyles", dim.style) : undefined;
  const diff = dimOverrideDiff(dim, record);
  if (diff.length === 0) return null;
  const update = (entity: DimensionEntity) => bus.execute({ type: "update-entity", entity });
  const save = saveOverridesCommand(dim, record);
  // Anything the user typed (a prefix, a style name) is shown as it is.
  const show = (v: unknown) => (typeof v === "boolean" ? (v ? t("common.on") : t("common.off")) : v === "" ? "\u2013" : typeof v === "number" ? String(Math.round(v * 1e4) / 1e4) : coreText(String(v)));
  return (
    <div className="propspanel-section" data-testid="dim-overrides">
      <div className="propspanel-section-title">{t("dimoverrides.title", { style: dim.style ?? t("dimstyles.defaults") })}</div>
      {diff.map((d) => (
        <div key={d.key} className="propspanel-row" data-testid={`dim-override-${d.key}`}>
          <span className="propspanel-label" title={coreText(d.label)}>{coreText(d.label)}</span>
          <span className="propspanel-read" title={t("dimoverrides.styleSays", { value: show(d.style) })}>
            {show(d.own)} <span className="propspanel-note">({show(d.style)})</span>
          </span>
          <button className="dimstyle-reset" title={t("dimoverrides.reset")} aria-label={t("dimoverrides.reset")} data-testid={`dim-override-reset-${d.key}`} onClick={() => update(withoutOverride(dim, d.key))}>
            &#8635;
          </button>
        </div>
      ))}
      <div className="propspanel-row propspanel-actions">
        <button className="btn ghost sm" data-testid="dim-overrides-reset" onClick={() => update(withoutOverride(dim))}>
          {t("dimoverrides.resetAll")}
        </button>
        <button
          className="btn ghost sm"
          data-testid="dim-overrides-save"
          disabled={!save}
          title={save ? t("dimoverrides.saveTitle") : t("dimoverrides.noStyle")}
          onClick={() => save && bus.execute(save)}
        >
          {t("dimoverrides.save")}
        </button>
      </div>
    </div>
  );
}
