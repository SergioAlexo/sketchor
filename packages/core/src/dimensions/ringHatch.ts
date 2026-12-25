import type { HatchEntity } from "../entities";
import type { Point } from "../geometry";

/** One ring as a solid hatch: how a filled arrow head or text background leaves as an ordinary entity. */
export function ringHatch(id: string, ring: readonly Point[], color: string): HatchEntity {
  const last = ring[ring.length - 1];
  const pts = Math.hypot(ring[0].x - last.x, ring[0].y - last.y) < 1e-9 ? ring.slice(0, -1) : ring;
  return { id, type: "hatch", lineweight: 0, loops: [{ edges: pts.map((a, i) => ({ type: "line", a, b: pts[(i + 1) % pts.length] })) }], paint: { kind: "solid", color }, style: "normal" };
}
