import { explodeDimensions } from "./dimensions/explode";
import type { Entity } from "./entities";

/**
 * SV-03: per-entity transparency (`transparency`, 0 = opaque … 1 = invisible; absent = opaque). In a block definition
 * it may be {@link BYBLOCK_TRANSPARENCY}, which `blocks/evaluate.ts` replaces by the insert's own; an insert's value
 * means nothing else, exactly as its colour.
 */
export const BYBLOCK_TRANSPARENCY = -1;

/** How opaque an entity is drawn, 0…1. An insert is always 1: its parts carry their own. */
export function entityOpacity(e: Entity): number {
  const t = e.transparency;
  return t !== undefined && t > 0 && e.type !== "insert" ? Math.max(0, 1 - t) : 1;
}

/** `e` with that transparency; 0 (or nothing usable) removes the field. */
export function withTransparency<T extends Entity>(e: T, value: number): T {
  const { transparency: _was, ...rest } = e;
  void _was;
  return (value > 0 ? { ...rest, transparency: Math.min(1, value) } : rest) as T;
}

/** `explodeDimensions`, with the parts of a transparent dimension as transparent as it is. */
export function explodeDimensionsKeepingTransparency(entities: readonly Entity[], ...host: Parameters<typeof explodeDimensions> extends [unknown, ...infer R] ? R : never): Entity[] {
  if (!entities.some((e) => e.type === "dimension" && e.transparency !== undefined)) return explodeDimensions(entities as Entity[], ...host);
  return entities.flatMap((e) => {
    const parts = explodeDimensions([e], ...host);
    return e.type === "dimension" && e.transparency !== undefined ? parts.map((p) => ({ ...p, transparency: e.transparency }) as Entity) : parts;
  });
}

/** DXF group 440: 0x02 in the top byte and the opacity (0…255) in the lowest; 0x01 is BYBLOCK. */
export function transparencyGroup(e: Entity): string {
  const t = e.transparency;
  if (t === BYBLOCK_TRANSPARENCY) return `440\n${0x01000000}\n`;
  return t !== undefined && t > 0 ? `440\n${0x02000000 | Math.round((1 - Math.min(1, t)) * 255)}\n` : "";
}

/** What {@link transparencyGroup} wrote: undefined for opaque and BYLAYER. */
export function transparencyFromGroup(value: number): number | undefined {
  const kind = value >>> 24;
  if (kind === 1) return BYBLOCK_TRANSPARENCY;
  if (kind !== 2) return undefined;
  const t = 1 - (value & 0xff) / 255;
  // The byte is coarser than the percentage people type: 128 of 255 is "50 %", not 49.8.
  return t > 0 ? Math.round(t * 100) / 100 || undefined : undefined;
}
