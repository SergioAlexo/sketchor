import type { Entity, ImageEntity, PolylineEntity } from "./entities";

/**
 * X-08: pictures in a DXF. DXF can only point at an image file beside it, so
 * the AC1032 writer draws a labelled box for other programs and keeps the
 * picture itself in the SKETCHOR record. On reading, the box turns back into
 * the picture *where the box is now*, so a move, turn or resize made in
 * another program is kept.
 */

/** Entity id -> index into the record's `pictures`. */
export type ImageRefs = Record<string, number>;

/** XDATA id of the "[image]" text that goes with an image's box. */
export const imageLabelId = (id: string): string => `${id}~label`;

/** The refs of `entities`' images; each distinct picture is added to `pictures` once. */
export function imageRefs(entities: readonly Entity[], pictures: string[]): ImageRefs {
  const refs: ImageRefs = {};
  for (const e of entities) {
    if (e.type !== "image" || !e.dataUrl) continue;
    let i = pictures.indexOf(e.dataUrl);
    if (i < 0) i = pictures.push(e.dataUrl) - 1;
    refs[e.id] = i;
  }
  return refs;
}

/** The picture on a box, or null when the box is no longer an unmirrored rectangle. */
function imageOnBox(box: PolylineEntity, dataUrl: string): ImageEntity | null {
  const [a, b, c, d] = box.points;
  if (box.points.length !== 4 || !box.closed || box.bulges?.some((k) => k !== 0)) return null;
  const width = Math.hypot(b.x - a.x, b.y - a.y);
  const height = Math.hypot(d.x - a.x, d.y - a.y);
  const cross = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const off = Math.hypot(a.x + c.x - b.x - d.x, a.y + c.y - b.y - d.y);
  // Six written decimals leave the corners slightly out, whatever the picture's size.
  if (!(width > 0 && height > 0) || cross < 0.999 * width * height || off > 1e-3 * (width + height)) return null;
  const { points: _points, closed: _closed, bulges: _bulges, type: _type, ...common } = box;
  return { ...common, type: "image", insert: a, width, height, rotation: Math.atan2(b.y - a.y, b.x - a.x), dataUrl } as ImageEntity;
}

/** Turns the boxes named by `refs` back into pictures, in place, and drops their labels. */
export function restoreImages(entities: Entity[], refs: ImageRefs | undefined, pictures: readonly unknown[] | undefined): void {
  if (!refs || typeof refs !== "object" || !Array.isArray(pictures)) return;
  const labels = new Set<string>();
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type !== "polyline" || !Object.hasOwn(refs, e.id)) continue;
    const dataUrl: unknown = pictures[refs[e.id]];
    const image = typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? imageOnBox(e, dataUrl) : null;
    if (!image) continue;
    entities[i] = image;
    labels.add(imageLabelId(e.id));
  }
  if (labels.size === 0) return;
  const kept = entities.filter((e) => !(e.type === "text" && labels.has(e.id)));
  entities.length = 0;
  for (const e of kept) entities.push(e);
}
