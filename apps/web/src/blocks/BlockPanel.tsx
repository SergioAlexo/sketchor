import { splitAttributeTexts, uniqueBlockName, type Entity } from "@sketchor/core";
import { doc, useApp, type BlockSettings } from "../state/store";
import { t } from "../i18n";

/**
 * Floating panel of the Create-block tool (B-03): name, what happens to the
 * selected objects, description, and the two definition flags. The base point
 * is the next click on the canvas.
 */
export function BlockPanel() {
  const s = useApp((st) => st.blockSettings);
  const set = useApp((st) => st.setBlockSettings);
  const selection = useApp((st) => st.selection);
  const selected = selection.length;
  useApp((st) => st.revision);
  const placeholder = uniqueBlockName(doc);
  const taken = s.name.trim() !== "" && doc.hasRecord("blocks", s.name.trim());
  const attributes = splitAttributeTexts(selection.map((id) => doc.get(id)).filter((e): e is Entity => !!e)).attributeDefs;

  return (
    <div className="fill-panel" data-testid="block-panel" style={{ minWidth: 300 }}>
      <div className="fill-row">
        <label style={{ flex: 1 }}>
          {t("common.name")}{" "}
          <input type="text" value={s.name} placeholder={placeholder} data-testid="block-name" style={{ width: "70%" }} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <span className="straighten-hint" data-testid="block-count">{t("files.selected", { count: selected })}</span>
      </div>
      {taken && <div className="straighten-hint" data-testid="block-taken">{t("blockpanel.taken")}</div>}
      <div className="fill-row">
        {(["convert", "retain", "delete"] as const).map((m) => (
          <button key={m} className={`btn ghost ${s.mode === m ? "active" : ""}`} data-testid={`block-mode-${m}`} onClick={() => set({ mode: m as BlockSettings["mode"] })} title={m === "convert" ? t("blockpanel.convertTitle") : m === "retain" ? t("blockpanel.retainTitle") : t("blockpanel.deleteTitle")}>
            {m === "convert" ? t("blockpanel.convert") : m === "retain" ? t("blockpanel.retain") : t("common.delete")}
          </button>
        ))}
      </div>
      <div className="fill-row">
        <label style={{ flex: 1 }}>
          {t("blockpanel.description")}{" "}
          <input type="text" value={s.description} data-testid="block-description" style={{ width: "65%" }} onChange={(e) => set({ description: e.target.value })} />
        </label>
      </div>
      <div className="fill-row">
        <label>
          <input type="checkbox" checked={s.explodable} onChange={(e) => set({ explodable: e.target.checked })} />{" "}{t("blockpanel.explodable")}
        </label>
        <label>
          <input type="checkbox" checked={s.scaleUniformly} onChange={(e) => set({ scaleUniformly: e.target.checked })} />{" "}{t("blockpanel.uniform")}
        </label>
      </div>
      {attributes.length > 0 && (
        <div className="fill-row">
          <label>
            <input type="checkbox" data-testid="block-attribute-texts" checked={s.attributeTexts} onChange={(e) => set({ attributeTexts: e.target.checked })} />{" "}{t("blockpanel.makeAttributes", { tags: attributes.map((a) => a.tag).join(", ") })}
          </label>
        </div>
      )}
      <div className="fill-row">
        <span className="straighten-hint" data-testid="block-hint">{t("blockpanel.hint")}</span>
      </div>
    </div>
  );
}
