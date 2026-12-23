import { entityArea, entityLength } from "../curveMeasure";
import { newEntityId, type DimensionEntity, type Entity, type EntityId } from "../entities";
import "../kinds/builtin";
import { kindBounds } from "../kinds/registry";
import { buildLeader } from "./leaderOps";

/**
 * DR-02: fields in a leader's text that read a drawn object -
 * `{{obj:<id>.area}}`, `.length`, `.radius`, `.name`. They are expanded each
 * time the leader is laid out, so the label follows the geometry. Values are
 * in mm and mm², two decimals.
 */

const FIELD = /\{\{obj:([^{}.]+)\.(area|length|radius|name)\}\}/g;

const format = (n: number): string => String(Math.round(n * 100) / 100);

export function expandObjectFields(text: string, lookup: (id: EntityId) => Entity | undefined): string {
  return text.replace(FIELD, (_, id: string, what: string) => {
    const e = lookup(id);
    if (!e) return "?";
    if (what === "name") return (e as { name?: string }).name ?? "?";
    if (what === "radius") return e.type === "circle" || e.type === "arc" ? format(e.radius) : "?";
    const value = what === "area" ? entityArea(e) : entityLength(e);
    return value === null ? "?" : format(value);
  });
}

/** The leader with its object fields filled in; anything else comes back unchanged. */
export function withObjectFields(e: DimensionEntity, lookup: (id: EntityId) => Entity | undefined): DimensionEntity {
  if (e.kind !== "leader" || !e.textOverride?.includes("{{obj:")) return e;
  return { ...e, textOverride: expandObjectFields(e.textOverride, lookup) };
}

/**
 * One area label per closed shape among `entities` (length for open ones):
 * the arrow at the shape's middle, the text up and to the right of it.
 */
export function measureLabels(entities: readonly Entity[], layer?: string): DimensionEntity[] {
  return entities.flatMap((e) => {
    const area = entityArea(e);
    if (area === null && (e.type === "dimension" || entityLength(e) === null)) return [];
    const box = kindBounds(e);
    if (!box) return [];
    const tip = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    const reach = Math.max(10, (box.maxX - box.minX) / 2);
    const text = area === null ? `L = {{obj:${e.id}.length}} mm` : `A = {{obj:${e.id}.area}} mm²`;
    const leader = buildLeader([tip, { x: box.maxX + reach / 2, y: box.maxY + reach / 2 }], { text }, { id: newEntityId(), ...(layer ? { layer } : {}) });
    return leader ? [leader] : [];
  });
}

/** The text with its field ids renamed where `rename` knows them (a paste gives the copies new ids). */
export function remapObjectFields(text: string, rename: (id: EntityId) => EntityId | undefined): string {
  return text.replace(FIELD, (field: string, id: string, what: string) => {
    const next = rename(id);
    return next ? `{{obj:${next}.${what}}}` : field;
  });
}
