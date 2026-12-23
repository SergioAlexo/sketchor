import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
  activateConfiguration,
  COMMAND_DESCRIPTIONS,
  configurations,
  diffToCommands,
  kindBounds,
  layerList,
  parseCode,
  solveSketch,
  validateCommand,
  type Command,
} from "@sketchor/core";
import { serveMcp } from "./mcp";
import { emptyDrawing, formatForName, FORMATS, readDrawing, writeDrawing, type Drawing, type Format } from "./drawing";

export interface CliIo {
  cwd: string;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE = `sketchor - headless Sketchor

  sketchor run <script> [--in <drawing>] [--out <file>] [--format <f>] [--results] [--script-relative]
  sketchor apply <edit.sk> [--in <drawing>] [--out <file>] [--format <f>]
  sketchor code <drawing>
  sketchor convert <drawing> <out> [--format <f>] [--configuration <name> | --each-configuration]
  sketchor inspect <drawing> [--json]
  sketchor commands
  sketchor mcp [--allow-path <dir>]...

A script is {"commands": [...]} or sketch code. Drawings read: dxf, svg, eps, ai, pdf, json.
Formats written: ${FORMATS.join(", ")} (from the --out extension when --format is absent).`;

/** A failure the user can act on: printed without a stack, exit code 1. */
class CliError extends Error {}

const VALUE_FLAGS = new Set(["in", "out", "format", "allow-path", "configuration"]);
const BOOL_FLAGS = new Set(["results", "script-relative", "json", "each-configuration"]);

function parseArgs(argv: readonly string[]) {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  const switches = new Set<string>();
  const allowed: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) positional.push(a);
    else if (BOOL_FLAGS.has(a.slice(2))) switches.add(a.slice(2));
    else if (VALUE_FLAGS.has(a.slice(2))) {
      const value = argv[++i];
      if (value === undefined) throw new CliError(`${a} needs a value`);
      flags[a.slice(2)] = value;
      if (a === "--allow-path") allowed.push(value);
    } else throw new CliError(`unknown option ${a}`);
  }
  return { positional, flags, switches, allowed };
}

async function read(path: string): Promise<Uint8Array> {
  try {
    return await readFile(path);
  } catch (e) {
    throw new CliError(`cannot read ${path}: ${(e as Error).message}`);
  }
}

function outputFormat(out: string, explicit: string | undefined): Format {
  const format = explicit ?? formatForName(out);
  if (!format || !(FORMATS as readonly string[]).includes(format)) {
    throw new CliError(`cannot tell what to write to ${out}; use --format ${FORMATS.join("|")}`);
  }
  return format as Format;
}

async function save(drawing: Drawing, out: string, format: Format): Promise<void> {
  const bytes = writeDrawing(drawing, format);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, bytes);
}

/** SK-12: gives the drawing's parameters a saved row's values. */
function activate(drawing: Drawing, name: string): void {
  const r = activateConfiguration(drawing.doc, name);
  if ("error" in r) throw new CliError(r.error);
  if (r.commands.length) drawing.bus.execute({ type: "batch", commands: r.commands });
  const conflicts = drawing.bus.lastSolve?.conflicts.length;
  if (conflicts) throw new CliError(`configuration '${name}': the sketch cannot satisfy ${conflicts} constraints`);
}

/** Applies sketch code as one undo step, reporting its line numbers on error. */
function applyCode(drawing: Drawing, text: string): number {
  const { entities, errors, params } = parseCode(text);
  if (errors.length) throw new CliError(errors.map((e) => `line ${e.line}: ${e.message}`).join("\n"));
  const commands = diffToCommands(drawing.doc, entities, params);
  if (commands.length) drawing.bus.execute({ type: "batch", commands });
  return commands.length;
}

/** Runs a JSON script's commands one by one; the first failure stops the run. */
function runCommands(drawing: Drawing, commands: unknown[], io: CliIo, results: boolean): void {
  commands.forEach((command, i) => {
    const step = i + 1;
    const bad = validateCommand(command);
    if (bad) throw new CliError(`step ${step}: ${bad}`);
    const { type } = command as Command;
    try {
      drawing.bus.execute(command as Command);
    } catch (e) {
      throw new CliError(`step ${step} (${type}): ${(e as Error).message}`);
    }
    if (results) io.out(`step ${step} ${type}: ok, ${drawing.doc.all().length} entities`);
  });
}

function summary(drawing: Drawing) {
  const { doc } = drawing;
  const entities = doc.all();
  const counts: Record<string, number> = {};
  for (const e of entities) counts[e.type] = (counts[e.type] ?? 0) + 1;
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
    byType: counts,
    layers: layerList(doc).map((l) => l.name),
    bounds,
    constraints: constraints.length,
    solve: solve ? { dof: solve.dof, conflicts: solve.conflicts, redundant: solve.redundant } : null,
    warnings: drawing.warnings,
  };
}

async function dispatch(argv: readonly string[], io: CliIo): Promise<void> {
  const { positional, flags, switches, allowed } = parseArgs(argv);
  const [verb, ...rest] = positional;
  const at = (path: string, base = io.cwd) => resolve(base, path);
  const need = (value: string | undefined, what: string): string => {
    if (value === undefined) throw new CliError(`${verb}: missing ${what}`);
    return value;
  };
  const open = async (path: string) => {
    const bytes = await read(path);
    try {
      return await readDrawing(path, bytes);
    } catch (e) {
      throw new CliError(`${path}: ${(e as Error).message}`);
    }
  };

  switch (verb) {
    case "run":
    case "apply": {
      const script = at(need(rest[0], "script file"));
      const base = switches.has("script-relative") ? dirname(script) : io.cwd;
      const text = new TextDecoder().decode(await read(script));
      const drawing = flags.in ? await open(at(flags.in, base)) : emptyDrawing();
      const out = flags.out ? at(flags.out, base) : null;
      const format = out ? outputFormat(out, flags.format) : null;
      if (verb === "run" && text.trimStart().startsWith("{")) {
        let commands: unknown;
        try {
          commands = (JSON.parse(text) as { commands?: unknown }).commands;
        } catch (e) {
          throw new CliError(`${script}: not valid JSON (${(e as Error).message})`);
        }
        if (!Array.isArray(commands)) throw new CliError(`${script}: expected {"commands": [...]}`);
        runCommands(drawing, commands, io, switches.has("results"));
      } else {
        applyCode(drawing, text);
      }
      if (out) await save(drawing, out, format!);
      else io.out(new TextDecoder().decode(writeDrawing(drawing, "code")));
      return;
    }
    case "code":
      io.out(new TextDecoder().decode(writeDrawing(await open(at(need(rest[0], "drawing"))), "code")));
      return;
    case "convert": {
      const drawing = await open(at(need(rest[0], "drawing")));
      const out = need(rest[1], "output file");
      const format = outputFormat(out, flags.format);
      if (switches.has("each-configuration")) {
        const rows = configurations(drawing.doc);
        if (!rows.length) throw new CliError("the drawing has no configurations");
        if (!out.includes("{name}")) throw new CliError("with --each-configuration the output needs {name}, e.g. {name}.dxf");
        for (const row of rows) {
          activate(drawing, row.name);
          await save(drawing, at(out.replaceAll("{name}", row.name.replace(/[\\/:*?"<>|]+/g, "_"))), format);
        }
      } else {
        if (flags.configuration) activate(drawing, flags.configuration);
        await save(drawing, at(out), format);
      }
      for (const w of drawing.warnings) io.err(`warning: ${w}`);
      return;
    }
    case "inspect": {
      const s = summary(await open(at(need(rest[0], "drawing"))));
      if (switches.has("json")) {
        io.out(JSON.stringify(s, null, 2));
        return;
      }
      io.out(`${s.entities} entities: ${Object.entries(s.byType).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}`);
      io.out(`layers: ${s.layers.join(", ")}`);
      if (s.bounds) io.out(`size: ${(s.bounds.maxX - s.bounds.minX).toFixed(3)} x ${(s.bounds.maxY - s.bounds.minY).toFixed(3)} mm`);
      if (s.solve) io.out(`${s.constraints} constraints, ${s.solve.dof} DOF, ${s.solve.conflicts.length} conflicting`);
      for (const w of s.warnings) io.out(`warning: ${w}`);
      return;
    }
    case "mcp":
      await serveMcp(process.stdin, process.stdout, (allowed.length ? allowed : ["."]).map((p) => at(p)));
      return;
    case "commands":
      for (const [type, what] of Object.entries(COMMAND_DESCRIPTIONS)) io.out(`${type}  ${what}`);
      return;
    case undefined:
    case "help":
      io.out(USAGE);
      return;
    default:
      throw new CliError(`unknown command "${verb}"\n\n${USAGE}`);
  }
}

/** Returns the exit code. */
export async function run(argv: readonly string[], io: CliIo): Promise<number> {
  try {
    await dispatch(argv, io);
    return 0;
  } catch (e) {
    io.err(e instanceof CliError ? e.message : `error: ${(e as Error).message}`);
    return 1;
  }
}
