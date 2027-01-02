import { describe, expect, it } from "vitest";
import { featureScript } from "./library";
import { activeInputs, parseScript, runScript, ScriptError, ScriptFail, type ScriptFunction, type ScriptValue } from "./script";

/**
 * Every part is made by running a script, and later scripts will come from other people. One that is read wrongly builds the wrong
 * part; one that never ends, or reaches anything it was not handed, must be impossible rather than unlikely.
 */

/** Runs a body and gives back what it passed to `out`. */
function run(body: string, values: Record<string, ScriptValue> = {}, more: Record<string, ScriptFunction> = {}): ScriptValue[] {
  const said: ScriptValue[] = [];
  runScript(parseScript(`feature "T" () { ${body}\n}`), values, { out: { params: ["x"], run: (x) => void said.push(x) }, ...more });
  return said;
}
const one = (expr: string, values: Record<string, ScriptValue> = {}): ScriptValue => run(`out(${expr})`, values)[0];

describe("the feature script", () => {
  it("works out values with units, in the usual order", () => {
    expect(one("1 in + 5 mm")).toBeCloseTo(30.4);
    expect(one("2 + 3 * 4 - 6 / 2")).toBe(11);
    expect(one("-(2 + 3) * 2")).toBe(-10);
    expect(one("10 - 4 - 3")).toBe(3);
    expect(one("sin(90 deg)")).toBeCloseTo(1);
    expect(one("max(2, abs(-7))")).toBe(7);
    expect(one("not a or b and c", { a: true, b: true, c: false })).toBe(false);
    expect(one('end == "blind" and 1 < 2', { end: "blind" })).toBe(true);
    expect(one("x == nothing", { x: null })).toBe(true);
  });

  it("chooses, repeats and stops with a message", () => {
    expect(run('if a { out(1) } else if b { out(2) } else { out(3) }', { a: false, b: true })).toEqual([2]);
    expect(run("s = 0 for i from 1 to 4 { s = s + i } out(s)")).toEqual([10]);
    expect(run("for x in list { out(x * 2) } # the end }", { list: [1, 2] })).toEqual([2, 4]);
    expect(() => run('out(1) fail "No good."')).toThrow(new ScriptFail("No good."));
  });

  it("hands arguments over by place or by name", () => {
    const seen: ScriptValue[][] = [];
    const f: ScriptFunction = { params: ["a", "from", "to"], optional: 2, run: (...args) => void seen.push(args) };
    run("f(1, to: 3, from: 2) f(1, 2)", {}, { f });
    expect(seen).toEqual([[1, 2, 3], [1, 2, null]]);
    for (const bad of ["f(1)", "f(1, 2, 3, 4)", "f(1, 2, from: 3)", "f(1, 2, other: 3)", "g()"]) expect(() => run(bad, {}, { f })).toThrow(ScriptError);
  });

  it("always ends", () => {
    for (const endless of ["for i from 1 to 1000000000000 { }", "for a from 1 to 9999 { for b from 1 to 9999 { } }", "for i from 0 to 1 { i = 0 } for i from 1 to 1000000 { i = 1 }"])
      expect(() => run(endless)).toThrow(/too long/);
  });

  it("reaches nothing it was not handed", () => {
    for (const name of ["constructor", "__proto__", "toString", "window", "globalThis", "process"]) {
      expect(() => run(`out(${name})`)).toThrow(ScriptError);
      expect(() => run(`${name}()`)).toThrow(ScriptError);
    }
    expect(() => run("out(1).constructor")).toThrow(ScriptError);
  });

  it("says what is wrong, and where, whatever it is given", () => {
    expect(() => run("\n\n out(1 +)")).toThrow(/^line 3: /);
    const good = 'feature "T" (a: length = 2 mm, b: choice("x", "y") = "x" when a > 1) { if a > 1 { out(a) } }';
    for (let n = 0; n < good.length; n++) expect(() => parseScript(good.slice(0, n)), good.slice(0, n)).toThrow(ScriptError);
    for (const bad of ['(a: length = "x")', '(a: choice("x") = "y")', "(a: wrong)", "(a: length, a: length)", "(r: regions = 1)", "(if: length)"]) expect(() => parseScript(`feature "T" ${bad} {}`), bad).toThrow(ScriptError);
    for (const deep of ["(".repeat(5000), "{".repeat(5000), "not ".repeat(5000), "-".repeat(5000), `1${"+1".repeat(5000)})`, "if yes { ".repeat(5000)]) expect(() => run(`out(${deep}`)).toThrow(ScriptError);
    for (const bad of ["out(1 / 0)", 'out(1 + "a")', "if 1 { }", "out(-yes)", "for x in 3 { }", "1 + 1", "sqrt(nothing)"]) expect(() => run(bad), bad).toThrow(ScriptError);
  });
});

describe("Extrude", () => {
  const script = featureScript("extrude")!;
  const asked = (given: Record<string, unknown>): string[] => activeInputs(script, given).map((i) => i.name);

  /** What it asks the engine for; the part reaches 30 up and 4 down, and its corner is 12 below. */
  function made(given: Record<string, ScriptValue>, pieces = 1): unknown[] {
    const calls: unknown[] = [];
    const values: Record<string, ScriptValue> = Object.fromEntries(script.inputs.map((i) => [i.name, given[i.name] ?? i.default ?? null]));
    runScript(script, { ...values, regions: Array.from({ length: pieces }, (_, i) => i) }, {
      sketches: { params: ["regions"], run: (r) => r },
      extrude: { params: ["regions", "from", "to"], run: (_, from, to) => [from, to] },
      upto: { params: ["regions", "way", "stop", "face", "inside"], run: (_, way, stop, face, inside) => [way, stop, face, inside] },
      reach: { params: ["regions", "way"], run: (_, way) => (way === 1 ? 30 : 4) },
      distance: { params: ["regions", "corner"], run: () => -12 },
      join: { params: ["a", "b"], run: (a, b) => [...((a as unknown[]) ?? []), b] },
      combine: { params: ["tool", "result"], run: (tool, result) => void calls.push(result, tool) },
    });
    return calls;
  }

  it("asks only for what matters", () => {
    expect(asked({})).toEqual(["regions", "result", "end", "depth", "symmetric", "flip"]);
    expect(asked({ end: "all" })).toEqual(["regions", "result", "end", "symmetric", "flip"]);
    expect(asked({ end: "part" })).toEqual(["regions", "result", "end", "face", "flip"]);
    expect(asked({ end: "corner" })).toEqual(["regions", "result", "end", "corner"]);
  });

  it("means the same as before for features saved without the newer inputs", () => {
    expect(made({ depth: 10 })).toEqual(["add", [[0, 10]]]);
    expect(made({ depth: 10, flip: true })).toEqual(["add", [[0, -10]]]);
    expect(made({ depth: -10, flip: true })).toEqual(["add", [[0, 10]]]);
    expect(made({ depth: 10, symmetric: true, flip: true })).toEqual(["add", [[-5, 5]]]);
    for (const depth of [0, 1e-9, -1e12]) expect(() => made({ depth })).toThrow(ScriptFail);
  });

  it("finds its end", () => {
    expect(made({ end: "all" })).toEqual(["add", [[-0, 30]]]);
    expect(made({ end: "all", symmetric: true, result: "remove" })).toEqual(["remove", [[-5, 31]]]);
    expect(made({ end: "all", flip: true, result: "remove" })).toEqual(["remove", [[0, -5]]]);
    expect(made({ end: "corner" })).toEqual(["add", [[0, -12]]]);
    expect(made({ end: "next", result: "remove", flip: true }, 2)).toEqual(["remove", [[-1, "next", null, true], [-1, "next", null, true]]]);
    expect(made({ end: "part", face: "F" })).toEqual(["add", [[1, "part", "F", false]]]);
  });
});
