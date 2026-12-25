import type { Command } from "./commands";
import { newConstraintId, type Constraint } from "./constraints";
import type { EntityId } from "./entities";

/**
 * SK-16: makes a constrained sketch free to rotate. Horizontal and vertical
 * constraints pin it to the axes; they are replaced by what they said about
 * the lines among themselves (parallel within each direction, one
 * perpendicular between the two), so the shape keeps its shape.
 *
 * `ids` limits it to constraints on those entities (empty = the whole sketch).
 */
export function removeAxisAlignment(constraints: readonly Constraint[], ids: readonly EntityId[] = [], newId: () => string = newConstraintId): Command[] {
  const scope = new Set(ids);
  const aligned = constraints.filter(
    (c): c is Extract<Constraint, { type: "horizontal" | "vertical" }> => (c.type === "horizontal" || c.type === "vertical") && (scope.size === 0 || scope.has(c.entityId)),
  );
  if (aligned.length === 0) return [];

  const commands: Command[] = aligned.map((c) => ({ type: "remove-constraint", id: c.id }));
  const add = (constraint: Constraint) => commands.push({ type: "add-constraint", constraint });
  // A switched-off H/V is dropped without a stand-in: it held nothing.
  const lines = (type: "horizontal" | "vertical") => [...new Set(aligned.filter((c) => c.type === type && c.active !== false).map((c) => c.entityId))];
  const horizontal = lines("horizontal");
  const vertical = lines("vertical");
  for (const group of [horizontal, vertical]) {
    for (const b of group.slice(1)) add({ id: newId(), type: "parallel", a: group[0], b });
  }
  if (horizontal.length && vertical.length) add({ id: newId(), type: "perpendicular", a: horizontal[0], b: vertical[0] });
  return commands;
}
