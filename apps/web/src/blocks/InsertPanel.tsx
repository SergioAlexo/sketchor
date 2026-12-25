import { attributeCsv, attributeTable, type AttributeDef, type BlockDefinition } from "@sketchor/core";
import { doc, useApp } from "../state/store";
import { downloadText } from "./download";
import { AttributeInput } from "./AttributeInput";
import { t } from "../i18n";

/**
 * Floating panel of the Insert tool (B-05/B-06): pick the block, scale and
 * rotation, and fill the attribute prompts (blank = the block's default).
 */
export function InsertPanel() {
  const s = useApp((st) => st.insertSettings);
  const set = useApp((st) => st.setInsertSettings);
  useApp((st) => st.revision);
  const blocks = doc.records("blocks") as BlockDefinition[];
  const def = blocks.find((b) => b.name === s.block);
  const editable = ((def?.attributeDefs ?? []) as AttributeDef[]).filter((a) => !a.flags?.constant);
  // A preset attribute takes its default without being asked for (ATTEDIT can still change it).
  const attrs = editable.filter((a) => !a.flags?.preset);
  const preset = editable.length - attrs.length;

  return (
    <div className="fill-panel" data-testid="insert-panel" style={{ minWidth: 300 }}>
      <div className="fill-row">
        <label style={{ flex: 1 }}>
          {t("blocks.block")}{" "}
          <select value={s.block} data-testid="insert-block" onChange={(e) => set({ block: e.target.value, values: {} })}>
            <option value="">{t("insertpanel.choose")}</option>
            {blocks.map((b) => (
              <option key={b.name} value={b.name}>{b.name}</option>
            ))}
          </select>
        </label>
        <label>
          {t("common.scale")}{" "}<input type="number" step="any" value={s.scale} data-testid="insert-scale" style={{ width: 60 }} onChange={(e) => set({ scale: parseFloat(e.target.value) })} />
        </label>
        <label>
          {t("insertpanel.rotation")}{" "}<input type="number" step="any" value={s.rotation} data-testid="insert-rotation" style={{ width: 55 }} onChange={(e) => set({ rotation: parseFloat(e.target.value) })} />
        </label>
      </div>
      {attrs.map((a) => (
        <div className="fill-row" key={a.tag}>
          <label style={{ flex: 1 }}>
            {a.prompt || a.tag}{" "}
            <AttributeInput
              multiline={!!a.flags?.multiline}
              value={s.values[a.tag] ?? ""}
              placeholder={a.default ?? a.fieldExpr ?? ""}
              testId={`insert-attr-${a.tag}`}
              onChange={(value) => set({ values: { ...s.values, [a.tag]: value } })}
            />
          </label>
        </div>
      ))}
      {preset > 0 && <div className="straighten-hint" data-testid="insert-preset">{t("insertpanel.presets", { count: preset })}</div>}
      <div className="fill-row">
        <button
          className="btn ghost"
          data-testid="insert-export-attrs"
          title={t("insertpanel.exportTitle")}
          onClick={() => {
            const t = attributeTable(doc);
            if (t.rows.length > 0) downloadText("attributes.csv", attributeCsv(t), "text/csv");
          }}
        >
          {t("insertpanel.export")}
        </button>
      </div>
    </div>
  );
}
