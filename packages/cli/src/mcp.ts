import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  COMMAND_DESCRIPTIONS,
  CommandBus,
  SketchDocument,
  commandSchema,
  diffToCommands,
  layerList,
  measureEntities,
  parseCode,
  solveSketch,
  validateCommand,
  type Command,
} from "@sketchor/core";
import { emptyDrawing, formatForName, FORMATS, PNG_SIDE, readDrawing, renderPng, writeDrawing, type Drawing, type Format } from "./drawing";

/**
 * AG-02: Sketchor as an MCP server (stdio, newline-delimited JSON-RPC 2.0).
 * One headless drawing per server process; every change goes through the
 * command bus, so it undoes like a user's would, and a call that fails leaves
 * the drawing as it was. Files are only touched inside the allowed folders.
 */

const GUIDE = `Sketchor agent guide

Units are millimetres, Y points up, angles are radians.
The drawing changes only through commands (see list_commands) or sketch code (get_code / apply_code).
Sketch code has one entity per line, for example:
  line L1 from (0, 0) to (100, 0)
  circle C1 at (50, 25) r 10
Read get_code first: apply_code replaces the drawing's entities with what the code says, so keep the lines you want.
To constrain, add the entities, then add-constraint naming their ids (inspect lists them); the solver moves the geometry.
A constraint looks like {"id": "k1", "type": "horizontal", "entityId": "..."}.`;

/** A problem with the caller's request: reported as a tool error, not a crash. */
class ToolError extends Error {}

/** A tool's answer when it is more than one piece of text. */
class Content {
  constructor(readonly parts: object[]) {}
}

type Args = Record<string, unknown>;

interface Tool {
  description: string;
  properties?: Record<string, object>;
  required?: string[];
  run: (args: Args) => Promise<unknown> | unknown;
}

const text = (args: Args, name: string): string => {
  const v = args[name];
  if (typeof v !== "string") throw new ToolError(`"${name}" must be a string`);
  return v;
};

export function createMcpServer(allowedRoots: readonly string[]) {
  let drawing: Drawing = emptyDrawing();

  /** `path` resolved against the first allowed folder, refused if it (or a link on the way) leads outside all of them. */
  async function allowed(path: string): Promise<string> {
    const full = resolve(allowedRoots[0], path);
    // Resolve links on the part that exists, so a link inside a folder cannot point out of it.
    let head = full;
    const tail: string[] = [];
    let real: string;
    for (;;) {
      try {
        real = join(await realpath(head), ...tail);
        break;
      } catch {
        if (dirname(head) === head) throw new ToolError(`cannot resolve ${path}`);
        tail.unshift(basename(head));
        head = dirname(head);
      }
    }
    for (const root of allowedRoots) {
      const rel = relative(await realpath(root), real);
      if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) return real;
    }
    throw new ToolError(`${path} is outside the allowed folders`);
  }

  const copy = (): { doc: SketchDocument; bus: CommandBus } => {
    const doc = SketchDocument.fromJSON(JSON.parse(JSON.stringify(drawing.doc.toJSON())));
    return { doc, bus: new CommandBus(doc) };
  };

  /** Runs the commands as one undo step; they are tried on a copy first, so a failure changes nothing. */
  function apply(commands: unknown[], dryRun: boolean) {
    commands.forEach((c, i) => {
      const bad = validateCommand(c);
      if (bad) throw new ToolError(`command ${i + 1}: ${bad}`);
    });
    const command: Command = commands.length === 1 ? (commands[0] as Command) : { type: "batch", commands: commands as Command[] };
    const trial = copy();
    try {
      trial.bus.execute(command);
    } catch (e) {
      throw new ToolError((e as Error).message);
    }
    if (dryRun) return { dryRun: true, ...summary(trial.doc) };
    drawing.bus.execute(command);
    return summary(drawing.doc);
  }

  function summary(doc: SketchDocument) {
    const constraints = doc.solverConstraints();
    const solve = constraints.length ? solveSketch(doc.all(), constraints, { maxIterations: 0 }) : null;
    return { entities: doc.all().length, ...(solve ? { dof: solve.dof, conflicts: solve.conflicts, redundant: solve.redundant } : {}) };
  }

  const format = (path: string, args: Args): Format => {
    const f = typeof args.format === "string" ? args.format : formatForName(path);
    if (!f || !(FORMATS as readonly string[]).includes(f)) throw new ToolError(`unknown format; use one of ${FORMATS.join(", ")}`);
    return f as Format;
  };

  const tools: Record<string, Tool> = {
    list_commands: { description: "The commands that change a drawing, with what each does.", run: () => COMMAND_DESCRIPTIONS },
    describe_command: {
      description: "The JSON Schema of one command's parameters.",
      properties: { type: { type: "string" } },
      required: ["type"],
      run: (a) => {
        const schema = commandSchema(text(a, "type"));
        if (!schema) throw new ToolError("unknown command type");
        return schema;
      },
    },
    execute: {
      description: "Run one command (one undo step).",
      properties: { command: { type: "object" } },
      required: ["command"],
      run: (a) => apply([a.command], false),
    },
    batch: {
      description: "Run several commands as one undo step; if any fails, none apply. dry_run reports the outcome without changing anything.",
      properties: { commands: { type: "array", items: { type: "object" } }, dry_run: { type: "boolean" } },
      required: ["commands"],
      run: (a) => {
        if (!Array.isArray(a.commands) || a.commands.length === 0) throw new ToolError('"commands" must be a non-empty array');
        return apply(a.commands, a.dry_run === true);
      },
    },
    get_code: { description: "The drawing as sketch code.", run: () => new TextDecoder().decode(writeDrawing(drawing, "code")) },
    apply_code: {
      description: "Make the drawing match the sketch code (one undo step). Errors come back with line numbers.",
      properties: { code: { type: "string" } },
      required: ["code"],
      run: (a) => {
        const { entities, errors, params } = parseCode(text(a, "code"));
        if (errors.length) throw new ToolError(errors.map((e) => `line ${e.line}: ${e.message}`).join("\n"));
        const commands = diffToCommands(drawing.doc, entities, params);
        if (commands.length) drawing.bus.execute({ type: "batch", commands });
        return summary(drawing.doc);
      },
    },
    inspect: {
      description: "Entities, layers, constraints, degrees of freedom and conflicts.",
      run: () => ({
        ...summary(drawing.doc),
        layers: layerList(drawing.doc).map((l) => l.name),
        items: drawing.doc.all().slice(0, 500),
        constraints: drawing.doc.constraints(),
      }),
    },
    measure: {
      description: "Length, area and bounds (mm, mm²) of the entities named by id, or of everything, with totals.",
      properties: { ids: { type: "array", items: { type: "string" } } },
      run: (a) => {
        if (a.ids !== undefined && !(Array.isArray(a.ids) && a.ids.every((i) => typeof i === "string"))) throw new ToolError('"ids" must be an array of strings');
        const out = measureEntities(drawing.doc, a.ids as string[] | undefined);
        return { ...out, items: out.items.slice(0, 500) };
      },
    },
    set_param: {
      description: "Define or change a named parameter that dimensions and constraints can use.",
      properties: { name: { type: "string" }, expression: { type: "string" } },
      required: ["name", "expression"],
      run: (a) => apply([{ type: "put-param", name: text(a, "name"), expression: text(a, "expression") }], false),
    },
    render: {
      description: `The drawing as SVG text, or as a PNG picture to look at. size: the PNG's longest side in pixels, ${PNG_SIDE.min} to ${PNG_SIDE.max} (${PNG_SIDE.usual} when absent).`,
      properties: { format: { type: "string", enum: ["svg", "png"] }, size: { type: "integer", minimum: PNG_SIDE.min, maximum: PNG_SIDE.max } },
      run: (a) => {
        if (a.format === undefined || a.format === "svg") return new TextDecoder().decode(writeDrawing(drawing, "svg"));
        if (a.format !== "png") throw new ToolError('"format" must be "svg" or "png"');
        const size = a.size ?? PNG_SIDE.usual;
        if (typeof size !== "number" || !Number.isInteger(size) || size < PNG_SIDE.min || size > PNG_SIDE.max) throw new ToolError(`"size" must be a whole number from ${PNG_SIDE.min} to ${PNG_SIDE.max}`);
        const png = renderPng(drawing, size);
        const note = png.missing.length ? ` Characters the built-in lettering lacks are shown as boxes: ${png.missing.slice(0, 40).join(" ")}` : "";
        return new Content([
          { type: "image", data: Buffer.from(png.bytes).toString("base64"), mimeType: "image/png" },
          { type: "text", text: `${png.width} x ${png.height} px.${note}` },
        ]);
      },
    },
    undo: {
      description: "Undo the last change.",
      run: () => {
        drawing.bus.undo();
        return summary(drawing.doc);
      },
    },
    redo: {
      description: "Redo what was undone.",
      run: () => {
        drawing.bus.redo();
        return summary(drawing.doc);
      },
    },
    new_drawing: {
      description: "Start an empty drawing, discarding the current one.",
      run: () => {
        drawing = emptyDrawing();
        return summary(drawing.doc);
      },
    },
    open: {
      description: "Open a drawing (dxf, svg, eps, ai, pdf, json), replacing the current one.",
      properties: { path: { type: "string" } },
      required: ["path"],
      run: async (a) => {
        const path = await allowed(text(a, "path"));
        drawing = await readDrawing(path, await readFile(path));
        return { ...summary(drawing.doc), warnings: drawing.warnings };
      },
    },
    save: {
      description: `Write the drawing to a file. format (from the extension when absent): ${FORMATS.join(", ")}.`,
      properties: { path: { type: "string" }, format: { type: "string", enum: [...FORMATS] } },
      required: ["path"],
      run: async (a) => {
        const path = await allowed(text(a, "path"));
        const bytes = writeDrawing(drawing, format(path, a));
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, bytes);
        return { saved: path, bytes: bytes.length };
      },
    },
  };

  const reply = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
  const failure = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

  /** One incoming message; returns the response, or null for a notification. */
  async function handle(message: unknown): Promise<object | null> {
    const m = message as { id?: unknown; method?: unknown; params?: Args } | null;
    if (!m || typeof m !== "object" || typeof m.method !== "string") return failure(null, -32600, "not a request");
    if (m.id === undefined) return null;
    const params = m.params ?? {};
    switch (m.method) {
      case "initialize":
        return reply(m.id, {
          protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "sketchor", version: "0.1.0" },
          instructions: GUIDE,
        });
      case "ping":
        return reply(m.id, {});
      case "tools/list":
        return reply(m.id, {
          tools: Object.entries(tools).map(([name, t]) => ({
            name,
            description: t.description,
            inputSchema: { type: "object", properties: t.properties ?? {}, required: t.required ?? [] },
          })),
        });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        if (!Object.prototype.hasOwnProperty.call(tools, name)) return failure(m.id, -32602, `unknown tool ${name}`);
        try {
          const out = await tools[name].run((params.arguments ?? {}) as Args);
          if (out instanceof Content) return reply(m.id, { content: out.parts });
          return reply(m.id, { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }] });
        } catch (e) {
          return reply(m.id, { content: [{ type: "text", text: (e as Error).message }], isError: true });
        }
      }
      case "resources/list":
        return reply(m.id, { resources: [{ uri: "sketchor://guide", name: "Agent guide", mimeType: "text/plain" }] });
      case "resources/read":
        return params.uri === "sketchor://guide"
          ? reply(m.id, { contents: [{ uri: "sketchor://guide", mimeType: "text/plain", text: GUIDE }] })
          : failure(m.id, -32602, "unknown resource");
      default:
        return failure(m.id, -32601, `unknown method ${m.method}`);
    }
  }

  return { handle };
}

/** Serves until the input closes. Messages are handled one at a time, in order. */
export async function serveMcp(input: NodeJS.ReadableStream, output: NodeJS.WritableStream, allowedRoots: readonly string[]): Promise<void> {
  const server = createMcpServer(allowedRoots);
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let response: object | null;
    try {
      response = await server.handle(JSON.parse(line));
    } catch {
      response = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } };
    }
    if (response) output.write(`${JSON.stringify(response)}\n`);
  }
}
