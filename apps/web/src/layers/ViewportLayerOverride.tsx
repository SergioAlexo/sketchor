import { BUILTIN_LINETYPES, withLayerOverride, type ViewportEntity } from "@sketchor/core";
import { bus } from "../state/store";
import { t } from "../i18n";

/**
 * L-03: how one layer looks inside the target viewport only - its colour and linetype there. The drawing and the
 * other viewports keep the layer's own; the canvas and the layout PDF both read the same overrides.
 */
export function ViewportLayerOverride({ viewport, layer }: { viewport: ViewportEntity; layer: string }) {
  const over = viewport.layerOverrides?.[layer];
  const set = (patch: { color?: string | null; linetype?: string | null }) =>
    bus.execute({ type: "update-entity", entity: withLayerOverride(viewport, layer, patch) });
  return (
    <div className="layer-vpoverride" data-testid={`layer-vpoverride-${layer}`} onClick={(e) => e.stopPropagation()}>
      <span>{t("layers.vpHeading")}</span>
      <input
        type="color"
        className="propspanel-swatch"
        title={t("layers.vpColor")}
        data-testid={`layer-vpcolor-${layer}`}
        value={/^#[0-9a-f]{6}$/i.test(over?.color ?? "") ? over!.color! : "#ffffff"}
        onChange={(e) => set({ color: e.target.value })}
      />
      <select
        className="layout-select"
        title={t("layers.vpLinetype")}
        data-testid={`layer-vplinetype-${layer}`}
        value={over?.linetype ?? ""}
        onChange={(e) => set({ linetype: e.target.value || null })}
      >
        <option value="">{t("layers.vpAsDrawn")}</option>
        {Object.values(BUILTIN_LINETYPES).map((lt) => (
          <option key={lt.name} value={lt.name}>
            {lt.name}
          </option>
        ))}
      </select>
      <button className="btn ghost sm" disabled={!over} data-testid={`layer-vpreset-${layer}`} onClick={() => set({ color: null, linetype: null })}>
        {t("layers.vpReset")}
      </button>
    </div>
  );
}
