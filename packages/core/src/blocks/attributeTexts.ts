import type { Entity } from "../entities";
import { textCorners } from "../entities";
import type { AttributeDef } from "./types";

/**
 * B-03: attribute definitions found in a selection. A text whose whole content is `<TAG>` or `<TAG=default>` (the
 * way the block editor shows an attribute) becomes that attribute when a block is made from it. Tags are upper
 * case, as in AutoCAD; a second text with a tag already taken stays ordinary text.
 */

const PATTERN = /^\s*<([^<>=\s]{1,64})\s*(?:=\s*([^<>]*?))?\s*>\s*$/;

export function splitAttributeTexts(entities: readonly Entity[], taken: readonly string[] = []): { entities: Entity[]; attributeDefs: AttributeDef[] } {
  const used = new Set(taken.map((t) => t.toUpperCase()));
  const rest: Entity[] = [];
  const attributeDefs: AttributeDef[] = [];
  for (const e of entities) {
    const m = e.type === "text" ? PATTERN.exec(e.text) : null;
    const tag = m?.[1].toUpperCase();
    if (e.type !== "text" || !m || !tag || used.has(tag)) {
      rest.push(e);
      continue;
    }
    used.add(tag);
    attributeDefs.push({
      tag,
      // An attribute is placed at its lower-left; an aligned text is moved there from its alignment point.
      at: e.halign || e.valign ? textCorners(e)[0] : { x: e.at.x, y: e.at.y },
      height: e.height,
      rotation: e.rotation,
      ...(m[2] ? { default: m[2] } : {}),
      ...(e.style ? { textStyle: e.style } : {}),
    });
  }
  return { entities: rest, attributeDefs };
}
