import type { Command } from "./commands";

/**
 * AG-03, first half: every command type with what it does, for scripts and
 * agents. The `Record` type makes a new command fail to compile until it is
 * described here.
 */
export const COMMAND_DESCRIPTIONS: Record<Command["type"], string> = {
  "add-entity": "Add one entity (`entity`, with a unique `id`).",
  "delete-entities": "Delete the entities in `ids`.",
  "move-entities": "Translate the entities in `ids` by `dx`, `dy` (mm).",
  "update-entity": "Replace the entity that has `entity.id`.",
  "transform-entities": "Rotate and scale the entities in `ids` about (`fromX`, `fromY`) and move that point by `dx`, `dy`.",
  "group-entities": "Group `ids` (entities or groups) under `groupId`.",
  ungroup: "Dissolve the group `groupId`.",
  "add-constraint": "Add `constraint`; the solver then moves the geometry.",
  "remove-constraint": "Remove the constraint `id`.",
  "update-constraint": "Replace the constraint that has `constraint.id`.",
  "put-table-record": "Insert or replace `record` in the named `table` (layers, blocks, dimStyles, …).",
  "delete-table-record": "Delete the record `name` from `table`.",
  "rename-table-record": "Rename a table record and everything that refers to it.",
  "set-settings": "Change document settings (`patch`).",
  "put-param": "Set the named parameter `name` to `expression`.",
  "delete-param": "Delete the parameter `name`.",
  "define-block": "Turn entities into a block definition with an instance.",
  "update-block": "Replace a block definition; every instance follows.",
  "rename-block": "Rename a block and its instances.",
  "delete-block": "Delete a block definition.",
  "explode-insert": "Replace a block instance with its geometry.",
  "add-layout": "Add a paper-space layout.",
  "rename-layout": "Rename a layout.",
  "delete-layout": "Delete a layout and what is drawn on it.",
  "reorder-layouts": "Change the order of the layout tabs.",
  "move-to-space": "Move entities between model space and a layout.",
  batch: "Run `commands` as one undo step.",
};
