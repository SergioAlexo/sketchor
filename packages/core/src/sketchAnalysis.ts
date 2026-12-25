import type { Command } from "./commands";
import { attachPoints } from "./constraintBuilder";
import { isActive, newConstraintId, type Constraint, type PointRef } from "./constraints";
import type { Entity, EntityId } from "./entities";
import { dist, type Point } from "./geometry";

/**
 * SK-02: what an imported drawing is missing before it behaves like a sketch.
 *
 * A DXF arrives with no constraints at all, so this reads the finished
 * geometry, to a tolerance, for ends that meet, lines that are nearly
 * horizontal or vertical, equal sizes and degenerate leftovers. Anything the
 * existing constraints already say is left out, so applying every finding and
 * scanning again finds nothing.
 */

export interface AnalysisOptions {
  /** How far apart two ends (or two lengths / radii) may be and still be meant as one, mm. */
  tolerance?: number;
  /** How far from horizontal / vertical a line may lean, radians. */
  angleTolerance?: number;
}

export type FindingKind = "coincident" | "horizontal" | "vertical" | "equal" | "degenerate";

export interface Finding {
  kind: FindingKind;
  /** The entities involved, for showing them. */
  ids: EntityId[];
  /** Absent for degenerate geometry, which is deleted instead. */
  constraint?: Constraint;
}

export const DEFAULT_ANALYSIS: Required<AnalysisOptions> = { tolerance: 0.01, angleTolerance: Math.PI / 180 };

/** Equal size is a guess about intent rather than a reading of the geometry, so "fix all" leaves it out. */
export const AUTO_KINDS: readonly FindingKind[] = ["degenerate", "coincident", "horizontal", "vertical"];

/** Union-find over strings, for "already tied, directly or through others". */
function linker() {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let root = k;
    while (parent.has(root)) root = parent.get(root)!;
    if (root !== k) parent.set(k, root);
    return root;
  };
  return {
    find,
    /** False when the two were already linked. */
    join(a: string, b: string): boolean {
      const x = find(a);
      const y = find(b);
      if (x === y) return false;
      parent.set(x, y);
      return true;
    },
  };
}

const refKey = (r: PointRef): string => `${r.entityId}|${r.point}|${r.index ?? 0}`;

function degenerate(e: Entity, tol: number): boolean {
  if (e.type === "line") return dist(e.a, e.b) <= tol;
  if (e.type === "circle" || e.type === "arc") return e.radius <= tol;
  return false;
}

export function analyseSketch(entities: readonly Entity[], constraints: readonly Constraint[] = [], options: AnalysisOptions = {}): Finding[] {
  const tol = options.tolerance ?? DEFAULT_ANALYSIS.tolerance;
  const angleTol = options.angleTolerance ?? DEFAULT_ANALYSIS.angleTolerance;
  const out: Finding[] = [];
  const good: Entity[] = [];
  for (const e of entities) {
    if (degenerate(e, tol)) out.push({ kind: "degenerate", ids: [e.id] });
    else good.push(e);
  }

  const points = linker();
  const sizes = linker();
  const oriented = new Set<EntityId>();
  // A switched-off constraint still counts: it was switched off on purpose.
  for (const c of constraints) {
    if (c.type === "coincident") points.join(refKey(c.a), refKey(c.b));
    else if (c.type === "equal") sizes.join(c.a, c.b);
    else if (c.type === "horizontal" || c.type === "vertical") oriented.add(c.entityId);
    else if (c.type === "fix" && isActive(c)) oriented.add(c.entityId);
  }

  // Ends that meet: a grid one tolerance wide, so only neighbours are compared.
  const cell = Math.max(tol, 1e-9);
  const grid = new Map<string, { ref: PointRef; at: Point }[]>();
  for (const e of good) {
    if (e.type !== "line" && e.type !== "arc" && !(e.type === "polyline" && !e.closed)) continue;
    for (const p of attachPoints(e)) {
      if (p.ref.point !== "a" && p.ref.point !== "b") continue;
      const cx = Math.floor(p.at.x / cell);
      const cy = Math.floor(p.at.y / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (q.ref.entityId === e.id || dist(p.at, q.at) > tol) continue;
            if (!points.join(refKey(p.ref), refKey(q.ref))) continue;
            out.push({ kind: "coincident", ids: [q.ref.entityId, e.id], constraint: { id: newConstraintId(), type: "coincident", a: q.ref, b: p.ref } });
          }
        }
      }
      const key = `${cx},${cy}`;
      const bucket = grid.get(key);
      if (bucket) bucket.push(p);
      else grid.set(key, [p]);
    }
  }

  for (const e of good) {
    if (e.type !== "line" || oriented.has(e.id)) continue;
    const dx = Math.abs(e.b.x - e.a.x);
    const dy = Math.abs(e.b.y - e.a.y);
    const kind = Math.atan2(dy, dx) <= angleTol ? "horizontal" : Math.atan2(dx, dy) <= angleTol ? "vertical" : null;
    if (kind) out.push({ kind, ids: [e.id], constraint: { id: newConstraintId(), type: kind, entityId: e.id } });
  }

  // Equal sizes: lines by length, circles and arcs by radius, each chained along the sorted list.
  const bySize = (list: { id: EntityId; size: number }[]) => {
    list.sort((a, b) => a.size - b.size);
    let head = 0;
    for (let i = 1; i < list.length; i++) {
      if (list[i].size - list[head].size > tol) {
        head = i;
        continue;
      }
      const a = list[head].id;
      const b = list[i].id;
      if (sizes.join(a, b)) out.push({ kind: "equal", ids: [a, b], constraint: { id: newConstraintId(), type: "equal", a, b } });
    }
  };
  bySize(good.flatMap((e) => (e.type === "line" ? [{ id: e.id, size: dist(e.a, e.b) }] : [])));
  bySize(good.flatMap((e) => (e.type === "circle" || e.type === "arc" ? [{ id: e.id, size: e.radius }] : [])));

  return out;
}

/** The commands that apply `findings`, to run as one batch: degenerate geometry deleted, constraints added. */
export function fixFindings(findings: readonly Finding[]): Command[] {
  const dead = findings.filter((f) => f.kind === "degenerate").flatMap((f) => f.ids);
  const commands: Command[] = dead.length ? [{ type: "delete-entities", ids: dead }] : [];
  for (const f of findings) if (f.constraint) commands.push({ type: "add-constraint", constraint: f.constraint });
  return commands;
}
