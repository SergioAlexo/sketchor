import { entityArea, entityLength } from "../curveMeasure";
import { newEntityId, type DimensionEntity, type Entity, type EntityId } from "../entities";
import "../kinds/builtin";
import { activeDimHost, itemNumberIn, setTextResolver, type DimHost } from "./context";
import { kindBounds } from "../kinds/registry";
import { buildLeader } from "./leaderOps";

/**
 * DR-02: fields in a text that read a drawn object - `{{obj:<id>.area}}`,
 * `.length`, `.radius`, `.name`, `.item` (a block's parts list number) - in leader, TEXT and MTEXT content. They are
 * expanded each time the text is shown or exported, so the label follows the
 * geometry. Values are in mm (mm² for areas), or in the unit named after a
 * colon (`.area:m`, `.length:in`), two decimals.
 */

const FIELD = /\{\{obj:([^{}.]+)\.(area|length|radius|name|item)(?::(mm|cm|m|in|ft))?\}\}/g;

export type FieldUnit = "mm" | "cm" | "m" | "in" | "ft";

const MM_PER_UNIT: Record<FieldUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

/** The unit a new label should use for a drawing declaring this `$INSUNITS` code. */
export function fieldUnitFor(insUnits: number | undefined): FieldUnit {
  return insUnits === 1 ? "in" : insUnits === 2 ? "ft" : insUnits === 5 ? "cm" : insUnits === 6 ? "m" : "mm";
}

const format = (n: number): string => String(Math.round(n * 100) / 100);

export function expandObjectFields(text: string, lookup: (id: EntityId) => Entity | undefined, host: DimHost | null = activeDimHost()): string {
  return text.replace(FIELD, (_, id: string, what: string, unit: FieldUnit | undefined) => {
    const e = lookup(id);
    if (!e) return "?";
    if (what === "name") return (e as { name?: string }).name ?? "?";
    if (what === "item") return itemNumberIn(host, id) ?? "?";
    const mm = MM_PER_UNIT[unit ?? "mm"];
    if (what === "radius") return e.type === "circle" || e.type === "arc" ? format(e.radius / mm) : "?";
    const value = what === "area" ? entityArea(e) : entityLength(e);
    return value === null ? "?" : format(value / (what === "area" ? mm * mm : mm));
  });
}

/** The leader with its object fields filled in; anything else comes back unchanged. */
export function withObjectFields(e: DimensionEntity, host: DimHost): DimensionEntity {
  if (e.kind !== "leader" || !e.textOverride?.includes("{{obj:")) return e;
  return { ...e, textOverride: expandObjectFields(e.textOverride, (id) => host.get(id), host) };
}

/**
 * One area label per closed shape among `entities` (length for open ones):
 * the arrow at the shape's middle, the text up and to the right of it.
 */
export function measureLabels(entities: readonly Entity[], layer?: string, unit: FieldUnit = "mm"): DimensionEntity[] {
  const suffix = unit === "mm" ? "" : `:${unit}`;
  return entities.flatMap((e) => {
    const area = entityArea(e);
    if (area === null && (e.type === "dimension" || entityLength(e) === null)) return [];
    const box = kindBounds(e);
    if (!box) return [];
    const tip = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    const reach = Math.max(10, (box.maxX - box.minX) / 2);
    const text = area === null ? `L = {{obj:${e.id}.length${suffix}}} ${unit}` : `A = {{obj:${e.id}.area${suffix}}} ${unit}²`;
    const leader = buildLeader([tip, { x: box.maxX + reach / 2, y: box.maxY + reach / 2 }], { text }, { id: newEntityId(), ...(layer ? { layer } : {}) });
    return leader ? [leader] : [];
  });
}

/** The text with its field ids renamed where `rename` knows them (a paste gives the copies new ids). */
export function remapObjectFields(text: string, rename: (id: EntityId) => EntityId | undefined): string {
  return text.replace(FIELD, (field: string, id: string, what: string, unit: string | undefined) => {
    const next = rename(id);
    return next ? `{{obj:${next}.${what}${unit ? `:${unit}` : ""}}}` : field;
  });
}

/** Whether a string reads a drawn object. */
export function hasObjectFields(text: string): boolean {
  return text.includes("{{obj:");
}

setTextResolver((text) => (hasObjectFields(text) ? expandObjectFields(text, (id) => activeDimHost()?.get(id)) : text));
