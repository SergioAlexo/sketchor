import { entityArea, entityLength } from "./curveMeasure";
import type { SketchDocument } from "./document";
import "./kinds/builtin";
import { kindBounds } from "./kinds/registry";
import { layerList } from "./layerTable";
import { solveSketch } from "./solver";

/** What a script or agent needs to know about a drawing: the shared answer of `sketchor inspect` and `window.sketchor.inspect()`. */
export function inspectDrawing(doc: SketchDocument) {
  const entities = doc.all();
  const byType: Record<string, number> = {};
  for (const e of entities) byType[e.type] = (byType[e.type] ?? 0) + 1;
  const boxes = entities.flatMap((e) => kindBounds(e) ?? []);
  const bounds = boxes.length
    ? {
        minX: Math.min(...boxes.map((b) => b.minX)),
        minY: Math.min(...boxes.map((b) => b.minY)),
        maxX: Math.max(...boxes.map((b) => b.maxX)),
        maxY: Math.max(...boxes.map((b) => b.maxY)),
      }
    : null;
  const constraints = doc.solverConstraints();
  const solve = constraints.length ? solveSketch(entities, constraints, { maxIterations: 0 }) : null;
  return {
    entities: entities.length,
    byType,
    layers: layerList(doc).map((l) => l.name),
    bounds,
    constraints: constraints.length,
    solve: solve ? { dof: solve.dof, conflicts: solve.conflicts, redundant: solve.redundant } : null,
  };
}

/**
 * Lengths, areas and bounds of the named entities (all of them when no ids are
 * given), in mm and mm², with their totals. Ids that do not exist are listed.
 */
export function measureEntities(doc: SketchDocument, ids?: readonly string[]) {
  const wanted = ids ?? doc.all().map((e) => e.id);
  const items: { id: string; type: string; length: number | null; area: number | null; bounds: ReturnType<typeof kindBounds> }[] = [];
  const missing: string[] = [];
  for (const id of wanted) {
    const e = doc.get(id);
    if (e) items.push({ id, type: e.type, length: entityLength(e), area: entityArea(e), bounds: kindBounds(e) });
    else missing.push(id);
  }
  const total = (key: "length" | "area") => items.reduce((sum, i) => sum + (i[key] ?? 0), 0);
  return { items, totalLength: total("length"), totalArea: total("area"), ...(missing.length ? { missing } : {}) };
}
