import { useState } from "react";
import { mergeAt, tableOf, updateTableCommand, withCell, withColumnAdded, withColumnRemoved, withMerge, withRowAdded, withRowRemoved, withUnmerge, type BlockDefinition, type InsertEntity, type TableSpec } from "@sketchor/core";
import { bus, doc } from "../state/store";
import { Section, TextField } from "./PropertiesPanel";
import { t } from "../i18n";

/**
 * D-12: the cells of a table (a block carrying `table` data): every cell editable in place, rows and columns added
 * or removed, neighbouring cells merged. Each change is one `update-block`, so every instance of the table follows.
 */
export function TableCells({ insert }: { insert: InsertEntity }) {
  const [at, setAt] = useState<{ row: number; col: number } | null>(null);
  const spec = tableOf(doc.getRecord("blocks", insert.block) as BlockDefinition | undefined);
  if (!spec) return null;
  const apply = (next: TableSpec) => {
    const c = updateTableCommand(doc, insert.block, next);
    if (c) bus.execute(c);
  };
  const cols = spec.headers.length;
  const block = at ? mergeAt(spec, at.row, at.col) : undefined;
  // The block the merge buttons grow: the merged one holding the cell, else the cell itself.
  const box = block ?? (at ? { row: at.row, col: at.col, rows: 1, cols: 1 } : null);
  const cell = (row: number, col: number, value: string) => {
    const m = mergeAt(spec, row, col);
    if (m && (m.row !== row || m.col !== col)) return null;
    return (
      <div key={`${row}-${col}`} onFocus={() => setAt({ row, col })} style={{ display: "grid", gridColumn: `${col + 1} / span ${m?.cols ?? 1}`, gridRow: `${row + 2} / span ${m?.rows ?? 1}` }}>
        <TextField value={value} testId={row < 0 ? `prop-table-h-${col}` : `prop-table-${row}-${col}`} onCommit={(t) => apply(withCell(spec, row, col, t))} />
      </div>
    );
  };
  return (
    <Section title={t("table.heading")}>
      <div data-testid="prop-table" style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(3em, 1fr))`, gap: 2 }}>
        {spec.headers.map((h, c) => cell(-1, c, h))}
        {spec.rows.flatMap((r, i) => r.map((v, c) => cell(i, c, v)))}
      </div>
      <div className="propspanel-row propspanel-actions">
        <button className="btn ghost sm" data-testid="prop-table-add-row" onClick={() => apply(withRowAdded(spec))}>
          {t("table.addRow")}
        </button>
        <button className="btn ghost sm" data-testid="prop-table-remove-row" disabled={spec.rows.length === 0} onClick={() => apply(withRowRemoved(spec, spec.rows.length - 1))}>
          {t("table.removeRow")}
        </button>
        <button className="btn ghost sm" data-testid="prop-table-add-col" onClick={() => apply(withColumnAdded(spec))}>
          {t("table.addColumn")}
        </button>
        <button className="btn ghost sm" data-testid="prop-table-remove-col" disabled={cols <= 1} onClick={() => apply(withColumnRemoved(spec, cols - 1))}>
          {t("table.removeColumn")}
        </button>
      </div>
      <div className="propspanel-row propspanel-actions">
        <button className="btn ghost sm" data-testid="prop-table-merge-right" title={t("table.mergeRightTitle")} disabled={!box || box.col + box.cols >= cols} onClick={() => box && apply(withMerge(spec, box.row, box.col, box.rows, box.cols + 1))}>
          {t("table.mergeRight")}
        </button>
        <button className="btn ghost sm" data-testid="prop-table-merge-down" title={t("table.mergeDownTitle")} disabled={!box || box.row + box.rows >= spec.rows.length} onClick={() => box && apply(withMerge(spec, box.row, box.col, box.rows + 1, box.cols))}>
          {t("table.mergeDown")}
        </button>
        <button className="btn ghost sm" data-testid="prop-table-unmerge" disabled={!block} onClick={() => block && apply(withUnmerge(spec, block.row, block.col))}>
          {t("table.unmerge")}
        </button>
      </div>
    </Section>
  );
}
