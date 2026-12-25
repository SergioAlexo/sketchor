import { evaluateInsert } from "../blocks/evaluate";
import type { BlockDefinition } from "../blocks/types";
import type { Entity } from "../entities";
import type { Point } from "../geometry";
import { loopPolygon, polygonArea } from "../hatch/loops";
import { kindTessellate } from "../kinds/registry";
import { registerEntityRefRewriter, registerRecordRefRewriter, type TableRecord } from "../tables";
import type { ArrowShape } from "./arrows";
import type { DimHost } from "./context";
import { setArrowBlockSource } from "./resolve";
import type { DimStyle } from "./style";

/**
 * D-03: a block of the drawing as a dimension style's arrow head (DIMBLK). The block is read as AutoCAD reads one:
 * its base point is the tip, its body runs towards -X, and one block unit is drawn as long as the style's arrow size.
 */

/** Rings of one hatch as simple polygons: a hole is cut into the ring around it by a seam, since a fill is one ring. */
function ringsToFills(rings: Point[][]): Point[][] {
  const bySize = rings.filter((r) => r.length >= 3).sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
  const out: Point[][] = [];
  for (const ring of bySize) {
    const host = out.findIndex((o) => inside(ring[0], o));
    if (host < 0) {
      out.push([...ring, ring[0]]);
      continue;
    }
    const hole = polygonArea(ring) * polygonArea(out[host]) > 0 ? [...ring].reverse() : ring;
    out[host] = [...out[host], ...hole, hole[0], out[host][0]];
  }
  return out;
}

function inside(p: Point, ring: readonly Point[]): boolean {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
  }
  return odd;
}

function shapeOf(entities: readonly Entity[]): ArrowShape {
  const shape: ArrowShape = { lines: [], fills: [] };
  for (const e of entities) {
    if (e.type === "dimension") continue; // a head measured with itself would never end
    if (e.type === "hatch" && e.paint.kind !== "pattern") shape.fills.push(...ringsToFills(e.loops.map((l) => loopPolygon(l))));
    else shape.lines.push(...kindTessellate(e).filter((run) => run.length >= 2));
  }
  return shape;
}

const cache = new WeakMap<TableRecord, { rev: number; shape: ArrowShape }>();

setArrowBlockSource((host, record) => {
  const rev = (host as Partial<DimHost>).tablesRevision ?? 0;
  const hit = cache.get(record);
  if (hit && hit.rev === rev) return hit.shape;
  const def = record as BlockDefinition;
  const insert = { id: "", type: "insert" as const, block: def.name, insert: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, attributes: {} };
  const shape = shapeOf(evaluateInsert({ getRecord: (t, n) => host.getRecord(t, n), tablesRevision: rev }, insert));
  cache.set(record, { rev, shape });
  return shape;
});

// Renaming the block takes the styles, their children and the dimensions that name it along.
const renamed = (st: Partial<DimStyle> | undefined, from: string, to: string): Partial<DimStyle> | undefined => (st?.arrowBlock === from ? { ...st, arrowBlock: to } : undefined);
registerEntityRefRewriter("blocks", (e, from, to) => {
  const overrides = e.type === "dimension" ? renamed(e.overrides, from, to) : undefined;
  return overrides ? ({ ...e, overrides } as Entity) : null;
});
registerRecordRefRewriter("blocks", "dimStyles", (record, from, to) => {
  const own = renamed(record as Partial<DimStyle>, from, to);
  const kids = Object.entries((record.children as DimStyle["children"]) ?? {}).map(([k, v]) => [k, renamed(v, from, to) ?? v] as const);
  const kidsChanged = kids.some(([k, v]) => v !== (record.children as Record<string, unknown>)[k]);
  return own || kidsChanged ? ({ ...record, ...own, ...(kidsChanged ? { children: Object.fromEntries(kids) } : {}) } as TableRecord) : null;
});
