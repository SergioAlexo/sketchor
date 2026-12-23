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
