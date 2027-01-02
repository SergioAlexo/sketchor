import { EXPR_CONSTANTS, UNIT_FACTORS } from "../expr";

/**
 * MD-05: the feature script (docs/modelling-plan.md, section 8). A feature is a small program with a typed list of inputs, from which
 * its dialog is built. Parsed and run here, never as JavaScript: a script sees its inputs and the functions it is handed, nothing else.
 * It always ends: statements and expressions are counted against a budget, and there is no value in the language that can grow.
 */

export type ScriptValue = number | string | boolean | null | object;

export type InputType = "regions" | "choice" | "length" | "angle" | "number" | "yesno" | "face" | "corner";
const INPUT_TYPES: readonly InputType[] = ["regions", "choice", "length", "angle", "number", "yesno", "face", "corner"];

export interface ScriptInput {
  name: string;
  type: InputType;
  choices?: string[];
  /** Taken when the record does not name the input. */
  default?: number | string | boolean;
  /** Without it, always asked for. */
  when?: Expr;
}

export interface FeatureScript {
  name: string;
  inputs: ScriptInput[];
  body: Statement[];
}

/** `line` is where it stands in the source, for messages to whoever writes the script. */
export type Expr = { line: number } & (
  | { k: "value"; value: number | string | boolean | null }
  | { k: "name"; name: string }
  | { k: "not" | "neg"; of: Expr }
  | { k: "op"; op: string; left: Expr; right: Expr }
  | { k: "call"; name: string; args: { name?: string; value: Expr }[] }
);
export type Statement = { line: number } & (
  | { k: "set"; name: string; value: Expr }
  | { k: "if"; test: Expr; then: Statement[]; other: Statement[] }
  | { k: "each"; name: string; list: Expr; body: Statement[] }
  | { k: "count"; name: string; from: Expr; to: Expr; body: Statement[] }
  | { k: "fail"; message: string }
  | { k: "do"; call: Expr }
);

/** The script itself is wrong: a message for whoever wrote it. */
export class ScriptError extends Error {
  constructor(message: string, line: number) {
    super(`line ${line}: ${message}`);
  }
}
/** The script ran and says that this feature cannot be made. */
export class ScriptFail extends Error {}

/* --------------------------------- parsing -------------------------------- */

interface Token {
  kind: "number" | "text" | "word" | "sign" | "end";
  text: string;
  line: number;
}

const WORDS = new Set(["feature", "when", "if", "else", "for", "in", "from", "to", "fail", "and", "or", "not", "yes", "no", "nothing"]);
const SIGNS = /^(==|!=|<=|>=|[-+*/(){},:=<>])/;
const MAX_SOURCE = 200_000;
const MAX_DEPTH = 60;

function tokenize(source: string): Token[] {
  if (source.length > MAX_SOURCE) throw new ScriptError("the script is too long", 1);
  const out: Token[] = [];
  let line = 1;
  let at = 0;
  while (at < source.length) {
    const rest = source.slice(at, at + 400);
    let m: RegExpMatchArray | null;
    if (rest[0] === "\n") {
      line++;
      at++;
      continue;
    }
    if ((m = /^[ \t\r]+/.exec(rest))) {
      at += m[0].length;
      continue;
    }
    if (rest[0] === "#") {
      const end = source.indexOf("\n", at);
      at = end < 0 ? source.length : end;
      continue;
    }
    if ((m = /^(\d+(\.\d+)?|\.\d+)/.exec(rest))) out.push({ kind: "number", text: m[0], line });
    else if ((m = /^"([^"\n]*)"/.exec(rest))) out.push({ kind: "text", text: m[1], line });
    else if ((m = /^[A-Za-z_]\w*/.exec(rest))) out.push({ kind: "word", text: m[0], line });
    else if ((m = SIGNS.exec(rest))) out.push({ kind: "sign", text: m[0], line });
    else throw new ScriptError(`unexpected ${JSON.stringify(rest[0])}`, line);
    at += m[0].length;
  }
  out.push({ kind: "end", text: "the end", line });
  return out;
}

/** Binds tighter further down. */
const LEVELS: readonly (readonly string[])[] = [["or"], ["and"], ["==", "!=", "<", "<=", ">", ">="], ["+", "-"], ["*", "/"]];

export function parseScript(source: string): FeatureScript {
  const tokens = tokenize(source);
  let at = 0;
  let depth = 0;
  const peek = (ahead = 0): Token => tokens[Math.min(at + ahead, tokens.length - 1)];
  const is = (text: string, ahead = 0): boolean => (peek(ahead).kind === "sign" || peek(ahead).kind === "word") && peek(ahead).text === text;
  const take = (text: string): boolean => is(text) && !!++at;
  const need = (text: string): void => {
    if (!take(text)) throw new ScriptError(`expected ${text}, found ${peek().text}`, peek().line);
  };
  const needKind = (kind: Token["kind"], what: string): string => {
    const t = peek();
    if (t.kind !== kind || (kind === "word" && WORDS.has(t.text))) throw new ScriptError(`expected ${what}, found ${t.text}`, t.line);
    at++;
    return t.text;
  };
  const nested = <T>(run: () => T): T => {
    if (++depth > MAX_DEPTH) throw new ScriptError("too many levels inside one another", peek().line);
    const r = run();
    depth--;
    return r;
  };

  const expr = (): Expr => nested(() => level(0));
  const level = (n: number): Expr => {
    if (n === LEVELS.length) return unary();
    let left = level(n + 1);
    // A long row of operators is as deep a tree as brackets are.
    for (let row = 0; LEVELS[n].some((op) => is(op)); row++) {
      const { text: op, line } = tokens[at++];
      if (row > MAX_DEPTH) throw new ScriptError("this line is too long", line);
      left = { k: "op", op, left, right: level(n + 1), line };
    }
    return left;
  };
  const unary = (): Expr => {
    const { line } = peek();
    if (take("not")) return nested(() => ({ k: "not", of: unary(), line }));
    if (take("-")) return nested(() => ({ k: "neg", of: unary(), line }));
    return primary();
  };
  const primary = (): Expr => {
    const t = peek();
    const { line } = t;
    at++;
    if (t.kind === "number") {
      const unit = peek();
      const factor = unit.kind === "word" && Object.hasOwn(UNIT_FACTORS, unit.text) ? UNIT_FACTORS[unit.text] : null;
      if (factor !== null) at++;
      return { k: "value", value: Number(t.text) * (factor ?? 1), line };
    }
    if (t.kind === "text") return { k: "value", value: t.text, line };
    if (t.kind === "sign" && t.text === "(") {
      const inner = expr();
      need(")");
      return inner;
    }
    if (t.kind === "word") {
      if (t.text === "yes" || t.text === "no") return { k: "value", value: t.text === "yes", line };
      if (t.text === "nothing") return { k: "value", value: null, line };
      if (!WORDS.has(t.text)) {
        if (!take("(")) return { k: "name", name: t.text, line };
        const args: { name?: string; value: Expr }[] = [];
        while (!take(")")) {
          // `from` and `to` are good names for what they say here.
          const named = peek().kind === "word" && is(":", 1);
          const name = named ? tokens[(at += 2) - 2].text : undefined;
          args.push({ ...(name ? { name } : {}), value: expr() });
          if (!is(")")) need(",");
        }
        return { k: "call", name: t.text, args, line };
      }
    }
    throw new ScriptError(`expected a value, found ${t.text}`, line);
  };

  const block = (): Statement[] =>
    nested(() => {
      need("{");
      const out: Statement[] = [];
      while (!take("}")) out.push(statement());
      return out;
    });
  const statement = (): Statement => {
    const { line } = peek();
    if (take("if")) {
      const test = expr();
      const then = block();
      const other = take("else") ? (is("if") ? nested(() => [statement()]) : block()) : [];
      return { k: "if", test, then, other, line };
    }
    if (take("for")) {
      const name = needKind("word", "a name");
      if (take("in")) return { k: "each", name, list: expr(), body: block(), line };
      need("from");
      const from = expr();
      need("to");
      return { k: "count", name, from, to: expr(), body: block(), line };
    }
    if (take("fail")) return { k: "fail", message: needKind("text", "a message"), line };
    if (peek().kind === "word" && is("=", 1)) {
      const name = needKind("word", "a name");
      need("=");
      return { k: "set", name, value: expr(), line };
    }
    const call = expr();
    if (call.k !== "call") throw new ScriptError("this line does nothing", line);
    return { k: "do", call, line };
  };

  const input = (): ScriptInput => {
    const { line } = peek();
    const name = needKind("word", "a name");
    need(":");
    const type = needKind("word", "a type") as InputType;
    if (!INPUT_TYPES.includes(type)) throw new ScriptError(`there is no type ${type}`, line);
    const out: ScriptInput = { name, type };
    if (type === "choice") {
      need("(");
      out.choices = [];
      do out.choices.push(needKind("text", "a choice"));
      while (take(","));
      need(")");
    }
    if (take("=")) {
      const value = unary();
      const given = value.k === "neg" && value.of.k === "value" && typeof value.of.value === "number" ? -value.of.value : value.k === "value" ? value.value : null;
      const wanted = type === "choice" ? "string" : type === "yesno" ? "boolean" : "number";
      if (given === null || typeof given !== wanted || (out.choices && !out.choices.includes(given as string)) || type === "regions" || type === "face" || type === "corner")
        throw new ScriptError(`${name} cannot start as that`, line);
      out.default = given;
    }
    if (take("when")) out.when = expr();
    return out;
  };

  need("feature");
  const name = needKind("text", "the feature's name");
  need("(");
  const inputs: ScriptInput[] = [];
  while (!take(")")) {
    const next = input();
    if (inputs.some((i) => i.name === next.name)) throw new ScriptError(`${next.name} is asked for twice`, peek().line);
    inputs.push(next);
    if (!is(")")) need(",");
  }
  const body = block();
  if (peek().kind !== "end") throw new ScriptError(`expected the end, found ${peek().text}`, peek().line);
  return { name, inputs, body };
}

/* --------------------------------- running -------------------------------- */

/** A function handed to a script: its parameters by name, in order; those after `optional` may be left out (`null`). */
export interface ScriptFunction {
  params: readonly string[];
  optional?: number;
  run(...args: ScriptValue[]): ScriptValue | void;
}

const number = (v: ScriptValue): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError("a number is needed here");
  return v;
};
const fn = (params: string, run: (...n: number[]) => number): ScriptFunction => ({ params: params.split(" "), run: (...args) => run(...args.map(number)) });
const BUILT_IN: Record<string, ScriptFunction> = {
  abs: fn("x", Math.abs),
  sqrt: fn("x", Math.sqrt),
  sin: fn("angle", Math.sin),
  cos: fn("angle", Math.cos),
  tan: fn("angle", Math.tan),
  round: fn("x", Math.round),
  floor: fn("x", Math.floor),
  ceil: fn("x", Math.ceil),
  min: fn("a b", Math.min),
  max: fn("a b", Math.max),
};

const MAX_STEPS = 100_000;

class Run {
  private steps = 0;
  constructor(
    private readonly vars: Map<string, ScriptValue>,
    private readonly functions: Readonly<Record<string, ScriptFunction>>,
  ) {}

  private step(line: number): void {
    if (++this.steps > MAX_STEPS) throw new ScriptError("the script takes too long", line);
  }

  block(statements: readonly Statement[]): void {
    for (const s of statements) {
      this.step(s.line);
      if (s.k === "set") this.vars.set(s.name, this.value(s.value));
      else if (s.k === "if") this.block(this.truth(s.test) ? s.then : s.other);
      else if (s.k === "fail") throw new ScriptFail(s.message);
      else if (s.k === "do") this.value(s.call);
      else if (s.k === "each") {
        const list = this.value(s.list);
        if (!Array.isArray(list)) throw new ScriptError("this is not a list", s.line);
        for (const item of list as ScriptValue[]) {
          this.step(s.line);
          this.vars.set(s.name, item);
          this.block(s.body);
        }
      } else {
        const [from, to] = [this.number(s.from), this.number(s.to)];
        for (let i = from; i <= to; i++) {
          this.step(s.line);
          this.vars.set(s.name, i);
          this.block(s.body);
        }
      }
    }
  }

  truth(e: Expr): boolean {
    const v = this.value(e);
    if (typeof v !== "boolean") throw new ScriptError("yes or no is needed here", e.line);
    return v;
  }

  private number(e: Expr): number {
    const v = this.value(e);
    if (typeof v !== "number" || !Number.isFinite(v)) throw new ScriptError("a number is needed here", e.line);
    return v;
  }

  value(e: Expr): ScriptValue {
    this.step(e.line);
    switch (e.k) {
      case "value":
        return e.value;
      case "name": {
        const v = this.vars.get(e.name);
        if (v !== undefined) return v;
        if (Object.hasOwn(EXPR_CONSTANTS, e.name)) return EXPR_CONSTANTS[e.name];
        throw new ScriptError(`${e.name} is not known here`, e.line);
      }
      case "not":
        return !this.truth(e.of);
      case "neg":
        return -this.number(e.of);
      case "op":
        return this.op(e);
      case "call":
        return this.call(e);
    }
  }

  private op({ op, left, right, line }: Expr & { k: "op" }): ScriptValue {
    if (op === "and") return this.truth(left) && this.truth(right);
    if (op === "or") return this.truth(left) || this.truth(right);
    if (op === "==" || op === "!=") return (this.value(left) === this.value(right)) === (op === "==");
    const [a, b] = [this.number(left), this.number(right)];
    if (op === "<") return a < b;
    if (op === "<=") return a <= b;
    if (op === ">") return a > b;
    if (op === ">=") return a >= b;
    const r = op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : a / b;
    if (!Number.isFinite(r)) throw new ScriptError("this has no result", line);
    return r;
  }

  private call({ name, args, line }: Expr & { k: "call" }): ScriptValue {
    const f = Object.hasOwn(this.functions, name) ? this.functions[name] : Object.hasOwn(BUILT_IN, name) ? BUILT_IN[name] : null;
    if (!f) throw new ScriptError(`there is no ${name}()`, line);
    const given: (ScriptValue | undefined)[] = f.params.map(() => undefined);
    args.forEach((arg, i) => {
      const at = arg.name ? f.params.indexOf(arg.name) : i;
      if (at < 0 || at >= given.length || given[at] !== undefined) throw new ScriptError(`${name}() takes ${f.params.join(", ")}`, line);
      given[at] = this.value(arg.value);
    });
    const needed = f.optional ?? f.params.length;
    if (given.slice(0, needed).includes(undefined)) throw new ScriptError(`${name}() needs ${f.params.slice(0, needed).join(", ")}`, line);
    try {
      return f.run(...given.map((v) => v ?? null)) ?? null;
    } catch (err) {
      if (err instanceof TypeError) throw new ScriptError(err.message, line);
      throw err;
    }
  }
}

/** Runs a script with its inputs; what it makes is up to the functions. */
export function runScript(script: FeatureScript, values: Readonly<Record<string, ScriptValue>>, functions: Readonly<Record<string, ScriptFunction>>): void {
  new Run(new Map(Object.entries(values)), functions).block(script.body);
}

/** The inputs that matter with these values, in the order of the dialog. Conditions see the defaults of what is not given. */
export function activeInputs(script: FeatureScript, given: Readonly<Record<string, unknown>>): ScriptInput[] {
  const values = new Map<string, ScriptValue>(script.inputs.map((i) => [i.name, (given[i.name] ?? i.default ?? null) as ScriptValue]));
  return script.inputs.filter((i) => !i.when || new Run(values, {}).truth(i.when));
}
