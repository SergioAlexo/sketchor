import type { Command } from "./commands";
import type { Entity } from "./entities";
import "./kinds/builtin";
import { getKind, kindBounds } from "./kinds/registry";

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
  "add-feature": "Add a 3D `feature` ({name, id, order, type: \"extrude\", inputs: {regions: \"all\", depth: mm or {expr}, symmetric, flip}}).",
  "update-feature": "Change inputs of the 3D feature `name` (`changes.inputs`), or suppress it (`changes.suppressed`).",
  "reorder-features": "Change the order of the sketches and 3D features (`ids`). Nothing may stand above what it is made from.",
  "delete-feature": "Delete a 3D feature.",
  "add-sketch": "Add an empty `sketch` ({name, id, order, plane: {on: \"xy\" | \"xz\" | \"yz\", offset, tiltX, tiltY}}).",
  "update-sketch": "Put the sketch `name` on another plane (`changes.plane`), or hide it (`changes.hidden`).",
  "delete-sketch": "Delete a sketch and everything drawn in it.",
  "move-to-sketch": "Move shapes to the sketch with the id `sketch`, keeping their coordinates.",
  "merge-sketches": "Move all of the sketch `from` into `into` (same plane only).",
  batch: "Run `commands` as one undo step.",
};

/** A JSON Schema fragment; only the keywords {@link validateCommand} reads. */
export interface Schema {
  type?: "string" | "number" | "boolean" | "object" | "array";
  items?: Schema;
  /** Allowed values (strings only). */
  enum?: string[];
  nullable?: boolean;
  description?: string;
}

const str: Schema = { type: "string" };
const num: Schema = { type: "number" };
const bool: Schema = { type: "boolean" };
const obj: Schema = { type: "object" };
const ids: Schema = { type: "array", items: str };
const entity: Schema = { type: "object", description: "entity" };
const point: Schema = { type: "object", description: "point {x, y} in mm" };

/** Each command's parameters; a name ending in `?` is optional. */
const COMMAND_FIELDS: Record<Command["type"], Record<string, Schema>> = {
  "add-entity": { entity },
  "delete-entities": { ids },
  "move-entities": { ids, dx: num, dy: num },
  "update-entity": { entity },
  "transform-entities": { ids, pivot: point, "dx?": num, "dy?": num, "rotation?": num, "scale?": num },
  "group-entities": { groupId: str, ids, "name?": str, "parent?": str },
  ungroup: { groupId: str },
  "add-constraint": { constraint: obj },
  "remove-constraint": { id: str },
  "update-constraint": { constraint: obj },
  "put-table-record": { table: str, record: obj, "index?": num },
  "delete-table-record": { table: str, name: str },
  "rename-table-record": { table: str, from: str, to: str, "rewrite?": bool },
  "set-settings": { patch: obj },
  "define-block": {
    name: str,
    basePoint: point,
    ids,
    insertId: str,
    "mode?": { type: "string", enum: ["convert", "retain", "delete"] },
    "description?": str,
    "explodable?": bool,
    "scaleUniformly?": bool,
    "attributeDefs?": { type: "array", items: obj },
    "attributeTexts?": bool,
  },
  "update-block": { name: str, changes: obj },
  "rename-block": { from: str, to: str },
  "delete-block": { name: str, "purge?": bool },
  "explode-insert": { id: str },
  "put-param": { name: str, expression: str, "comment?": str },
  "delete-param": { name: str },
  "add-layout": { layout: obj, "index?": num },
  "rename-layout": { from: str, to: str },
  "delete-layout": { name: str },
  "reorder-layouts": { names: ids },
  "move-to-space": { ids, space: { type: "string", nullable: true } },
  "add-feature": { feature: obj, "index?": num },
  "update-feature": { name: str, changes: obj },
  "reorder-features": { ids },
  "delete-feature": { name: str },
  "add-sketch": { sketch: obj, "index?": num },
  "update-sketch": { name: str, changes: obj },
  "delete-sketch": { name: str },
  "move-to-sketch": { ids, sketch: str },
  "merge-sketches": { from: str, into: str },
  batch: { commands: { type: "array", items: obj } },
};

const isCommandType = (type: unknown): type is Command["type"] => typeof type === "string" && Object.prototype.hasOwnProperty.call(COMMAND_DESCRIPTIONS, type);

/** The JSON Schema of one command, or null for an unknown type. */
export function commandSchema(type: string): { type: "object"; description: string; properties: Record<string, Schema | { const: string }>; required: string[] } | null {
  if (!isCommandType(type)) return null;
  const properties: Record<string, Schema | { const: string }> = { type: { const: type } };
  const required = ["type"];
  for (const [key, schema] of Object.entries(COMMAND_FIELDS[type])) {
    const name = key.replace(/\?$/, "");
    properties[name] = schema;
    if (!key.endsWith("?")) required.push(name);
  }
  return { type: "object", description: COMMAND_DESCRIPTIONS[type], properties, required };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function mismatch(value: unknown, schema: Schema, path: string): string | null {
  if (value === null && schema.nullable) return null;
  switch (schema.type) {
    case "string":
      if (typeof value !== "string") return `${path} must be a string`;
      return schema.enum && !schema.enum.includes(value) ? `${path} must be one of ${schema.enum.join(", ")}` : null;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : `${path} must be a finite number`;
    case "boolean":
      return typeof value === "boolean" ? null : `${path} must be true or false`;
    case "array": {
      if (!Array.isArray(value)) return `${path} must be an array`;
      for (let i = 0; i < value.length; i++) {
        const bad = schema.items && mismatch(value[i], schema.items, `${path}[${i}]`);
        if (bad) return bad;
      }
      return null;
    }
    case "object":
      if (!isObject(value)) return `${path} must be an object`;
      if (schema === point) return mismatch(value.x, num, `${path}.x`) ?? mismatch(value.y, num, `${path}.y`);
      return schema === entity ? badEntity(value, path) : null;
    default:
      return null;
  }
}

/** The path of the first NaN or infinite number inside a value, as a message. */
function nonFinite(value: unknown, path: string, depth: number): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? null : `${path} must be a finite number`;
  if (typeof value !== "object" || value === null || depth > 12) return null;
  for (const [key, item] of Object.entries(value)) {
    const bad = nonFinite(item, `${path}.${key}`, depth + 1);
    if (bad) return bad;
  }
  return null;
}

/**
 * Fields the plain kinds cannot do without. Bounds alone do not catch a missing
 * one: a text without `rotation` passed, then measured as NaN everywhere.
 */
const REQUIRED_FIELDS: Record<string, string> = {
  line: "a:p b:p",
  circle: "center:p radius:n",
  arc: "center:p radius:n startAngle:n endAngle:n",
  point: "p:p",
  polyline: "points:a closed:b",
  text: "at:p text:s height:n rotation:n",
  mtext: "at:p width:n attachment:n text:s height:n rotation:n",
  image: "insert:p width:n height:n rotation:n",
  ellipse: "center:p majorAxis:p ratio:n start:n end:n",
  spline: "degree:n controlPoints:a knots:a closed:b",
  hatch: "loops:a paint:o",
  insert: "block:s insert:p scale:p rotation:n attributes:o",
  dimension: "kind:s defPoints:a",
};

function missingField(value: Record<string, unknown>, path: string): string | null {
  for (const spec of REQUIRED_FIELDS[value.type as string]?.split(" ") ?? []) {
    const [name, kind] = spec.split(":");
    const v = value[name];
    const ok =
      kind === "p" ? isObject(v) && typeof v.x === "number" && typeof v.y === "number"
      : kind === "n" ? typeof v === "number"
      : kind === "s" ? typeof v === "string"
      : kind === "b" ? typeof v === "boolean"
      : kind === "o" ? isObject(v)
      : Array.isArray(v);
    if (!ok) return `${path}.${name} is required`;
  }
  return null;
}

/** An entity the drawing can actually work with: an id, a registered kind, and geometry that has finite bounds. */
function badEntity(value: Record<string, unknown>, path: string): string | null {
  if (typeof value.id !== "string" || !value.id) return `${path}.id must be a non-empty string`;
  if (typeof value.type !== "string" || !getKind(value.type)) return `${path}.type "${String(value.type)}" is not an entity type`;
  // Bounds skip a NaN point, so the numbers are checked one by one.
  const bad = nonFinite(value, path, 0) ?? missingField(value, path);
  if (bad) return bad;
  // A block instance's bounds come from its definition, which the command may be about to add.
  if (value.type === "insert") return mismatch(value.insert, point, `${path}.insert`);
  try {
    const b = kindBounds(value as unknown as Entity);
    if (b && ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) return `${path} has missing or non-finite geometry`;
  } catch {
    return `${path} has missing or malformed geometry`;
  }
  return null;
}

const BLOCK_FIELDS: Record<string, Schema> = { basePoint: point, entities: { type: "array", items: entity }, attributeDefs: { type: "array", items: obj } };

/** A block body the evaluator reads without checking: one that lacks a list stops every instance, and the canvas, from drawing. */
function badBlock(value: Record<string, unknown>, path: string, whole: boolean): string | null {
  for (const [name, schema] of Object.entries(BLOCK_FIELDS)) {
    if (value[name] === undefined && !(name in value)) {
      if (whole) return `${path}.${name} is required`;
      continue;
    }
    const bad = mismatch(value[name], schema, `${path}.${name}`);
    if (bad) return bad;
  }
  return null;
}

/** Why `value` is not a runnable command (naming the field), or null. Checks shape, not whether the ids exist. */
export function validateCommand(value: unknown, path = "command"): string | null {
  if (!isObject(value)) return `${path} must be an object`;
  const type = value.type;
  if (!isCommandType(type)) return `${path}.type ${JSON.stringify(type)} is not a command`;
  for (const [key, schema] of Object.entries(COMMAND_FIELDS[type])) {
    const name = key.replace(/\?$/, "");
    if (value[name] === undefined) {
      if (key.endsWith("?")) continue;
      return `${path}.${name} is required`;
    }
    const bad = mismatch(value[name], schema, `${path}.${name}`);
    if (bad) return bad;
  }
  if (type === "put-table-record") {
    const record = value.record as Record<string, unknown>;
    const bad = mismatch(record.name, str, `${path}.record.name`) ?? (value.table === "blocks" ? badBlock(record, `${path}.record`, true) : null);
    if (bad) return bad;
  }
  if (type === "update-block") {
    const bad = badBlock(value.changes as Record<string, unknown>, `${path}.changes`, false);
    if (bad) return bad;
  }
  if (type === "batch") {
    const list = value.commands as unknown[];
    for (let i = 0; i < list.length; i++) {
      const bad = validateCommand(list[i], `${path}.commands[${i}]`);
      if (bad) return bad;
    }
  }
  return null;
}
