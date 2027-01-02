import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import type { DimensionEntity, Entity } from "../entities";
import { transformed } from "../entities";
import { boundsOf } from "../dxf";
import { surfaceOf } from "../modelling/sketchOf";
import { withDimValue } from "./drivingEdit";
import { dimConstraintId } from "./driving";
import { measureOf } from "./resolve";

/**
 * SK-01: autoscale on the first dimension. Sketch roughly, type the first real size, and the whole sketch comes out
 * in proportion - when that dimension is the only thing defining scale. (FreeCAD's rule, `getSingleScaleDefiningConstraint`.)
 *
 * Scale-defining: a driving length, radius or diameter dimension, or a distance / radius constraint. Angles are not,
 * and a `fix` blocks the rule (something is pinned in place). Anything else existing keeps the plain behaviour: only
 * the dimensioned geometry moves.
 */

const ANGULAR = new Set(["angular2l", "angular3p"]);

/** The reason autoscale does not apply to `dimId`, or null when it does. */
export function autoscaleBlocker(doc: SketchDocument, dimId: string): string | null {
  const dim = doc.get(dimId);
  if (!dim || dim.type !== "dimension") return "not a dimension";
  if (ANGULAR.has(dim.kind)) return "an angle does not define scale";
  const own = dimConstraintId(dimId);
  for (const c of doc.solverConstraints()) {
    if (c.id === own) continue;
    if (c.type === "fix") return "something is fixed in place";
    if (c.type === "distance" || c.type === "radius" || c.type === "arclength") return "another dimension already defines the scale";
  }
  return null;
}

function measure(doc: SketchDocument, dim: DimensionEntity): number {
  return measureOf(dim, { get: (id) => doc.get(id), getRecord: () => undefined, tablesRevision: 0 });
}

/** How much typing `newValue` into `dimId` would scale the whole sketch, or null when it would not (the value box says so while typing). */
export function autoscaleFactor(doc: SketchDocument, dimId: string, newValue: number): number | null {
  const dim = doc.get(dimId);
  if (!dim || dim.type !== "dimension" || autoscaleBlocker(doc, dimId)) return null;
  const old = dim.driving && dim.value !== undefined ? dim.value : measure(doc, dim);
  if (!(old > 1e-9) || !(newValue > 1e-9) || !Number.isFinite(old) || !Number.isFinite(newValue)) return null;
  const factor = newValue / old;
  if (Math.abs(factor - 1) < 1e-12) return null;
  const space = surfaceOf(dim) ?? null;
  return boundsOf(doc.all().filter((e) => e.type !== "dimension" && (surfaceOf(e) ?? null) === space)) ? factor : null;
}

/**
 * The commands that give `dimId` the value `newValue` by scaling every entity of its space about the centre of the
 * drawing, then recording the value; one undo step. Null when the rule does not hold or nothing would change.
 */
export function autoscaleCommands(doc: SketchDocument, dimId: string, newValue: number, expression?: string): Command | null {
  const dim = doc.get(dimId);
  const factor = autoscaleFactor(doc, dimId, newValue);
  if (!dim || dim.type !== "dimension" || factor === null) return null;
  const space = surfaceOf(dim) ?? null;
  const inSpace = doc.all().filter((e) => (surfaceOf(e) ?? null) === space);
  // Dimensions follow their geometry through their references; one with none (typed points) is scaled directly.
  const geometry = inSpace.filter((e) => e.type !== "dimension");
  const loose = inSpace.filter((e): e is DimensionEntity => e.type === "dimension" && e.id !== dimId && !e.refs?.length && !e.target && !e.targets?.length);
  const bounds = boundsOf(geometry);
  if (!bounds || geometry.length === 0) return null;
  const pivot = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const commands: Command[] = [{ type: "transform-entities", ids: geometry.map((e) => e.id), pivot, scale: factor }];
  for (const d of loose) {
    // `transformed` would also grow the style's text and arrow sizes (`scale`); only the points should move.
    const moved = transformed(d, pivot, 0, 0, 0, factor) as DimensionEntity;
    const { scale: _grown, ...rest } = moved;
    void _grown;
    commands.push({ type: "update-entity", entity: (d.scale === undefined ? rest : { ...rest, scale: d.scale }) as Entity });
  }
  // Last, so the value is taken against geometry that already has it (the solver then has nothing to correct).
  const after = doc.get(dimId) as DimensionEntity;
  const own = after.refs?.length || after.target || after.targets?.length ? after : (() => {
    const moved = transformed(after, pivot, 0, 0, 0, factor) as DimensionEntity;
    const { scale: _grown, ...rest } = moved;
    void _grown;
    return (after.scale === undefined ? rest : { ...rest, scale: after.scale }) as DimensionEntity;
  })();
  commands.push({ type: "update-entity", entity: withDimValue(own, newValue, expression, (id) => doc.get(id)) });
  return { type: "batch", commands };
}
