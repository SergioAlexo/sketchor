import type { Command } from "../commands";
import type { DimensionEntity } from "../entities";
import type { TableRecord } from "../tables";
import { DIM_STYLE_FIELDS } from "./styleFields";
import { withStyleField } from "./styleOps";
import { diffDimStyles, dimFamily, dimStyleOf, type DimStyle } from "./style";

/**
 * D-03: what one dimension has different from its style (AutoCAD's style overrides), and the ways to undo that:
 * give a field back to the style, or make the style itself say it. A stored override equal to the style's own value
 * changes nothing on the sheet, so it is not listed - "reset all" still drops it.
 */

export interface DimOverride {
  key: string;
  /** The field's label in the style manager. */
  label: string;
  /** What the style says for this kind of dimension (child styles included). */
  style: unknown;
  own: unknown;
}

const FIELD_ORDER = new Map(DIM_STYLE_FIELDS.map((f, i) => [f.key, i]));

/** The fields in which `dim` differs from its style `record` (absent = the defaults), in the style manager's order. */
export function dimOverrideDiff(dim: DimensionEntity, record: TableRecord | undefined): DimOverride[] {
  if (!dim.overrides) return [];
  return diffDimStyles(dimStyleOf(record, undefined, dim.kind), dimStyleOf(record, dim.overrides, dim.kind))
    .map((d) => ({ key: d.key, label: DIM_STYLE_FIELDS.find((f) => f.key === d.key)?.label ?? d.key, style: d.a, own: d.b }))
    .sort((a, b) => (FIELD_ORDER.get(a.key) ?? 0) - (FIELD_ORDER.get(b.key) ?? 0));
}

/** `dim` with one override (or, without `key`, all of them) given back to the style; itself when there is nothing to drop. */
export function withoutOverride(dim: DimensionEntity, key?: string): DimensionEntity {
  if (!dim.overrides || (key !== undefined && !(key in dim.overrides))) return dim;
  const { overrides, ...rest } = dim;
  if (key === undefined) return rest;
  const { [key]: _dropped, ...others } = overrides;
  void _dropped;
  return Object.keys(others).length ? { ...rest, overrides: others as Partial<DimStyle> } : rest;
}

/**
 * "Save overrides to style": the style takes the dimension's values and the dimension follows it again, as one undo
 * step. A field the dimension's family has a child style for is saved there (the parent's value would not reach the
 * dimension); any other goes to the style itself, so every dimension using it changes. Null when nothing differs or
 * the dimension names no style of the drawing.
 */
export function saveOverridesCommand(dim: DimensionEntity, record: TableRecord | undefined): Command | null {
  const diff = dimOverrideDiff(dim, record);
  if (!record || diff.length === 0) return null;
  const family = dimFamily(dim.kind);
  let next = record;
  let entity = dim;
  for (const d of diff) {
    const child = family && (record.children as DimStyle["children"])?.[family];
    next = withStyleField(next, d.key, d.own, child && child[d.key] !== undefined ? family : "parent");
    entity = withoutOverride(entity, d.key);
  }
  return { type: "batch", commands: [{ type: "put-table-record", table: "dimStyles", record: next }, { type: "update-entity", entity }] };
}
