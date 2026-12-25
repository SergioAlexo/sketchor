import { CONSTRAINT_LABELS, constraintEntityIds, type Constraint } from "../constraints";
import { COMMAND_DESCRIPTIONS, commandSchema, validateCommand } from "../commandCatalogue";
import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import { layerOf, type Entity } from "../entities";
import { inspectDrawing, measureEntities } from "../inspect";
import { layerList } from "../layerTable";
import { validateParam } from "../expr";
import { diffToCommands, parseCode, toCode } from "../sketchtext";
import { buildProposal, diffDocuments, isEmptyDiff, type Proposal } from "./proposal";
import { copyDocument, replay, withActiveDocument } from "./scratch";

/**
 * The assistant's tools. They follow the MCP server's (`packages/cli/src/mcp.ts`) but act on a scratch copy: whatever
 * the model does here ends as one {@link Proposal} the user accepts or rejects. There is deliberately no tool that
 * reaches outside the document - no files, no network, no clipboard, no other tab.
 */

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, object>; required: string[] };
}

export interface ToolOutcome {
  text: string;
  isError: boolean;
}

/** The longest single tool answer, and the most one turn may read, in characters. */
export const MAX_RESULT_CHARS = 40_000;
export const MAX_TURN_CHARS = 400_000;
const MAX_ITEMS = 200;
const MAX_COMMANDS = 2_000;

/** A problem with the model's request: goes back to it as a tool error. */
class ToolError extends Error {}

type Args = Record<string, unknown>;

const define = (name: string, description: string, properties: Record<string, object> = {}, required: string[] = []): ToolDefinition => ({
  name,
  description,
  input_schema: { type: "object", properties, required },
});

const strings = { type: "array", items: { type: "string" } };

export const ASSISTANT_TOOLS: readonly ToolDefinition[] = [
  define("inspect", `The drawing's contents: totals, layers, constraints, the ids the user has selected, and up to ${MAX_ITEMS} entities as data. Filter with ids, type or layer; page with offset.`, {
    ids: strings,
    type: { type: "string" },
    layer: { type: "string" },
    offset: { type: "integer" },
  }),
  define("get_code", "The drawing as sketch code."),
  define("apply_code", 'Draw with sketch code. mode "merge" (the default) adds new names and updates existing ones and leaves everything else alone; "replace" also deletes every entity the code does not mention. Errors come back with line numbers and change nothing.', {
    code: { type: "string" },
    mode: { type: "string", enum: ["merge", "replace"] },
  }, ["code"]),
  define("list_commands", "The commands that change a drawing, with what each does."),
  define("describe_command", "The JSON Schema of one command's parameters.", { type: { type: "string" } }, ["type"]),
  define("run_commands", "Run one or more commands. If any of them is wrong, none apply.", { commands: { type: "array", items: { type: "object" } } }, ["commands"]),
  define("set_param", "Define or change a named parameter that dimensions and constraints can use.", { name: { type: "string" }, expression: { type: "string" } }, ["name", "expression"]),
  define("measure", "Length, area and bounds (mm, mm²) of the entities named by id, or of everything, with totals.", { ids: strings }),
  define("reset", "Drop every change proposed so far and go back to the drawing as it is."),
];

const text = (args: Args, name: string): string => {
  const v = args[name];
  if (typeof v !== "string") throw new ToolError(`"${name}" must be a string`);
  return v;
};

const optionalIds = (args: Args): string[] | undefined => {
  const v = args.ids;
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((i) => typeof i === "string")) throw new ToolError('"ids" must be an array of strings');
  return v;
};

const IMAGE_NOTE = "[pixel data not shown]";

/** Entity data as the model sees it: a picture's pixels are megabytes that say nothing in text. */
const forModel = (e: Entity): Entity => (e.type === "image" ? { ...e, dataUrl: IMAGE_NOTE } : e);

/** The commands inside batches, in order. */
const flatten = (commands: readonly Command[]): Command[] => commands.flatMap((c) => (c.type === "batch" ? flatten(c.commands) : [c]));

/**
 * What `validateCommand` does not look at, because it sees no document: ids that do not exist (the bus skips them
 * silently, so the model would believe it had moved something), an id that is already taken (the bus would overwrite
 * that entity), a locked layer, and a constraint on nothing.
 */
function checkAgainst(doc: SketchDocument, commands: readonly Command[]): void {
  const ids = new Set(doc.all().map((e) => e.id));
  const locked = new Set(layerList(doc).filter((l) => l.locked).map((l) => l.name));
  // Block and layout commands make and remove entities of their own; after one, an unknown id may be right.
  let known = true;
  const existing = (id: string) => {
    if (!ids.has(id)) {
      if (known) throw new ToolError(`there is no entity with id ${JSON.stringify(id)}; use inspect to see the ids`);
      return;
    }
    const e = doc.get(id);
    if (e && locked.has(layerOf(e))) throw new ToolError(`entity ${JSON.stringify(id)} is on the locked layer ${JSON.stringify(layerOf(e))}; the user locked it, so leave it as it is`);
  };
  for (const c of flatten(commands)) {
    switch (c.type) {
      case "add-entity":
        if (ids.has(c.entity.id)) throw new ToolError(`the id ${JSON.stringify(c.entity.id)} is already used; choose another or use update-entity`);
        ids.add(c.entity.id);
        break;
      case "update-entity":
        existing(c.entity.id);
        break;
      case "delete-entities":
        c.ids.forEach(existing);
        for (const id of c.ids) ids.delete(id);
        break;
      case "move-entities":
      case "transform-entities":
        c.ids.forEach(existing);
        break;
      case "add-constraint":
      case "update-constraint":
        checkConstraint(c.constraint, ids, known);
        break;
      case "remove-constraint":
      case "group-entities":
      case "ungroup":
      case "put-table-record":
      case "set-settings":
      case "put-param":
      case "delete-param":
        break;
      default:
        known = false;
    }
  }
}

function checkConstraint(c: Constraint, ids: ReadonlySet<string>, known: boolean): void {
  if (typeof c.id !== "string" || !c.id) throw new ToolError("constraint.id must be a non-empty string");
  if (typeof c.type !== "string" || !Object.hasOwn(CONSTRAINT_LABELS, c.type)) throw new ToolError(`constraint.type must be one of ${Object.keys(CONSTRAINT_LABELS).join(", ")}`);
  let refs: unknown[];
  try {
    refs = constraintEntityIds(c);
  } catch {
    throw new ToolError(`the ${c.type} constraint is missing a point reference such as {"entityId": "...", "point": "a"}`);
  }
  if (!Array.isArray(refs)) throw new ToolError(`the ${c.type} constraint names no entities`);
  for (const id of refs) {
    if (typeof id !== "string") throw new ToolError(`the ${c.type} constraint is missing an entity id`);
    if (known && !ids.has(id)) throw new ToolError(`the ${c.type} constraint names ${JSON.stringify(id)}, which does not exist`);
  }
  if ("value" in c && !Number.isFinite(c.value)) throw new ToolError(`the ${c.type} constraint needs a finite "value"`);
}

/**
 * Puts a picture's pixels back where the model repeated the note it was shown, and refuses any other picture source.
 * The canvas loads what a `dataUrl` says, so an address in one would be a way to send data out of the drawing.
 */
function restoreImages(doc: SketchDocument, value: unknown, depth = 0): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (depth > 40) throw new ToolError("the command is nested too deeply");
  if (Array.isArray(value)) return value.map((v) => restoreImages(doc, v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (key === "__proto__") continue;
    if (key !== "dataUrl") {
      out[key] = restoreImages(doc, v, depth + 1);
      continue;
    }
    const own = doc.get(String((value as { id?: unknown }).id));
    if (own?.type !== "image" || (v !== IMAGE_NOTE && v !== own.dataUrl)) throw new ToolError("pictures cannot be added or replaced from here; only an existing one can be moved or resized");
    out[key] = own.dataUrl;
  }
  return out;
}

const cap = (s: string, limit: number, note: string): string => (s.length <= limit ? s : `${s.slice(0, limit)}\n[cut off here: ${s.length} characters in all. ${note}]`);

/** One turn's workspace: the drawing as it was, the changes proposed so far, and the copy that has them applied. */
export class AssistantWorkspace {
  private readonly base: SketchDocument;
  private commands: Command[] = [];
  private scratch: SketchDocument;
  private used = 0;

  /** `carried` is a proposal the user has not answered yet; the turn goes on from it, so there is still only one. */
  constructor(
    doc: SketchDocument,
    private readonly space: string | null,
    private readonly selection: readonly string[] = [],
    carried: readonly Command[] = [],
  ) {
    this.base = copyDocument(doc);
    this.scratch = replay(this.base, carried, space);
    this.commands = [...carried];
  }

  /** What the user is asked to accept, or null when nothing would change. */
  proposal(): Proposal | null {
    return buildProposal(this.base, this.commands, this.space);
  }

  /** Runs one tool. Never throws: whatever is wrong with the call is an answer the model can act on. */
  run(name: string, input: unknown): ToolOutcome {
    if (this.used >= MAX_TURN_CHARS) return { text: "You have read as much as one request may. Finish with what you know.", isError: true };
    let out: ToolOutcome;
    try {
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new ToolError("the tool input must be a JSON object");
      const value = withActiveDocument(this.scratch, () => this.call(name, input as Args));
      const json = typeof value === "string" ? value : JSON.stringify(value);
      out = { text: cap(json, MAX_RESULT_CHARS, "Ask for less, for example with inspect's ids, type, layer or offset"), isError: false };
    } catch (e) {
      out = { text: cap(e instanceof Error ? e.message : String(e), 4_000, ""), isError: true };
    }
    this.used += out.text.length;
    return out;
  }

  private call(name: string, args: Args): unknown {
    switch (name) {
      case "inspect":
        return this.inspect(args);
      case "get_code": {
        const code = toCode(this.scratch);
        return cap(code, MAX_RESULT_CHARS - 400, "Do not use apply_code with mode replace: it would delete what is missing here");
      }
      case "apply_code":
        return this.applyCode(text(args, "code"), args.mode);
      case "list_commands":
        return COMMAND_DESCRIPTIONS;
      case "describe_command": {
        const schema = commandSchema(text(args, "type"));
        if (!schema) throw new ToolError("unknown command type; list_commands has them all");
        return schema;
      }
      case "run_commands":
        if (!Array.isArray(args.commands) || args.commands.length === 0) throw new ToolError('"commands" must be a non-empty array');
        return this.apply(args.commands);
      case "set_param":
        return this.setParam(text(args, "name"), text(args, "expression"));
      case "measure": {
        const out = measureEntities(this.scratch, optionalIds(args));
        return { ...out, items: out.items.slice(0, MAX_ITEMS), ...(out.items.length > MAX_ITEMS ? { itemsNotShown: out.items.length - MAX_ITEMS } : {}) };
      }
      case "reset":
        this.commands = [];
        this.scratch = replay(this.base, [], this.space);
        return "Back to the drawing as it is; nothing is proposed.";
      default:
        throw new ToolError(`unknown tool ${JSON.stringify(name)}`);
    }
  }

  private inspect(args: Args): unknown {
    const ids = optionalIds(args);
    const wanted = ids && new Set(ids);
    const type = args.type === undefined ? undefined : text(args, "type");
    const layer = args.layer === undefined ? undefined : text(args, "layer");
    const offset = args.offset ?? 0;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) throw new ToolError('"offset" must be a whole number, 0 or more');
    const doc = this.scratch;
    const items = doc.all().filter((e) => (!wanted || wanted.has(e.id)) && (type === undefined || e.type === type) && (layer === undefined || layerOf(e) === layer));
    return {
      ...inspectDrawing(doc),
      layers: layerList(doc),
      params: doc.records("params"),
      blocks: doc.records("blocks").map((b) => b.name),
      layouts: doc.records("layouts").map((l) => l.name),
      drawingOn: this.space ?? "model space",
      selected: this.selection.filter((id) => doc.has(id)),
      constraintList: doc.constraints().slice(0, MAX_ITEMS),
      matching: items.length,
      offset,
      items: items.slice(offset, offset + MAX_ITEMS).map(forModel),
    };
  }

  private setParam(name: string, expression: string): unknown {
    // The bus skips a formula it cannot use without a word.
    const bad = validateParam(this.scratch.records("params"), name, expression);
    if (bad) throw new ToolError(bad);
    return this.apply([{ type: "put-param", name, expression }]);
  }

  private applyCode(code: string, mode: unknown): unknown {
    if (mode !== undefined && mode !== "merge" && mode !== "replace") throw new ToolError('"mode" must be "merge" or "replace"');
    const { entities, errors, params } = parseCode(code);
    if (errors.length) throw new ToolError(errors.slice(0, 20).map((e) => `line ${e.line}: ${e.message}`).join("\n"));
    if (mode === "replace" && toCode(this.scratch).length > MAX_RESULT_CHARS - 400) throw new ToolError("the drawing is too large to rewrite as code; use mode merge, or delete-entities for what should go");
    const commands = diffToCommands(this.scratch, entities, params).filter((c) => mode === "replace" || (c.type !== "delete-entities" && c.type !== "delete-param"));
    return commands.length ? this.apply(commands) : { note: "The code describes what is already there; nothing changed." };
  }

  /** Checks and tries `added` after what is already proposed; the scratch copy only moves on when all of it works. */
  private apply(added: unknown[]): unknown {
    added.forEach((c, i) => {
      const bad = validateCommand(c);
      if (bad) throw new ToolError(`command ${i + 1}: ${bad}`);
    });
    const commands = restoreImages(this.scratch, added) as Command[];
    if (flatten([...this.commands, ...commands]).length > MAX_COMMANDS) throw new ToolError(`one proposal can hold ${MAX_COMMANDS} commands; do less, or use a block or fewer entities`);
    checkAgainst(this.scratch, commands);
    const all = [...this.commands, ...commands];
    const next = replay(this.base, all, this.space);
    const step = diffDocuments(this.scratch, next);
    if (isEmptyDiff(step)) return { note: "That changed nothing: the drawing already is like this, or the command does not apply to it." };
    this.commands = all;
    this.scratch = next;
    const { entities, bounds, solve } = withActiveDocument(next, () => inspectDrawing(next));
    return {
      addedIds: step.added.slice(0, MAX_ITEMS).map((e) => e.id),
      changedIds: step.changed.slice(0, MAX_ITEMS).map((e) => e.after.id),
      removed: step.removed.length,
      otherChanges: step.records.slice(0, 50).map((r) => `${r.where}: ${r.name}`),
      entities,
      bounds,
      solve,
    };
  }
}
