/**
 * UX-01: English typed straight into the interface is invisible to anyone testing in English and leaves a hole in
 * every other language. This reads the sources with the TypeScript parser and reports text a user would see that did
 * not come through `t()`: JSX text, the attributes people read, and messages in notices and dialogs. It looks only
 * at those places, so ids, class names and file contents never trip it. Deliberate English goes into ALLOWED;
 * files nobody has translated yet are in NOT_YET - take a file off that list when you translate it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const NOT_YET: string[] = [
  "properties/PropertiesPanel.tsx",
  // The bundled plugins bring their own panels, which are in English throughout.
  "plugins/builtins/palletPlanningPlugin.ts",
  "plugins/builtins/truckNestingPlugin.ts",
];
/** Names, units, syntax and samples: the same in every language. */
const ALLOWED = new Set<string>([
  "Sketchor",
  "SVG",
  "VP",
  "mm",
  "in",
  ".shx",
  "Layout1",
  "line L1 from (x, y) to (x, y)",
  "circle C1 at (x, y) r 20",
  "param width = 100",
  "constraint &middot; dim",
  "AaBb 123 Ø±°",
  "{{filename}}",
  "label: param=value, …",
  "M3: Dia=3 M6: Dia=6",
]);

const ATTRIBUTES = new Set(["title", "placeholder", "aria-label", "label", "alt"]);
const DIALOGS = new Set(["alert", "confirm", "prompt"]);

/** Text with a real word in it: two letters in a row, outside `{…}` holes. */
const hasWord = (s: string): boolean => /\p{L}{2}/u.test(s.replace(/&\w+;/g, ""));

function hardCoded(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const report = (s: string) => {
    const clean = s.replace(/\s+/g, " ").trim();
    if (hasWord(clean) && !ALLOWED.has(clean)) found.push(`${file}: ${clean}`);
  };
  /** The literals an expression can turn into: through `a ? b : c`, `a || b`, `a + b` and brackets, not into calls. */
  const literals = (e: ts.Node | undefined): void => {
    if (!e) return;
    if (ts.isStringLiteralLike(e)) report(e.text);
    else if (ts.isTemplateExpression(e)) {
      report([e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(" … "));
      e.templateSpans.forEach((s) => literals(s.expression));
    } else if (ts.isConditionalExpression(e)) {
      literals(e.whenTrue);
      literals(e.whenFalse);
    } else if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        literals(e.left);
        literals(e.right);
      } else if (op === ts.SyntaxKind.AmpersandAmpersandToken) literals(e.right);
    } else if (ts.isParenthesizedExpression(e) || ts.isJsxExpression(e)) literals(e.expression);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isJsxText(n)) report(n.text);
    else if (ts.isJsxExpression(n) && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) literals(n);
    else if (ts.isJsxAttribute(n) && ATTRIBUTES.has(n.name.getText(source))) literals(n.initializer);
    else if (ts.isPropertyAssignment(n) && n.name.getText(source) === "message") literals(n.initializer);
    else if (ts.isCallExpression(n)) {
      const callee = ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(source) === "window" ? n.expression.name.text : "";
      if (DIALOGS.has(callee)) literals(n.arguments[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return found;
}

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.startsWith("i18n/"));

describe("hard-coded English", () => {
  it("is found where people would read it, and only there", () => {
    const sample = `
      const a = <p title="Fit all" className="big box" data-testid="fit-all">Two words{on ? "Shown" : t("x.y")} 12 %</p>;
      setNotice({ kind: "error", message: \`Could not read \${name}\` });
      window.confirm("Really?");`;
    expect(hardCoded("a.tsx", sample).sort()).toEqual(["a.tsx: Could not read …", "a.tsx: Fit all", "a.tsx: Really?", "a.tsx: Shown", "a.tsx: Two words"]);
  });

  it("does not appear in a translated file", () => {
    expect(files.length).toBeGreaterThan(100);
    const found = files.filter((f) => !NOT_YET.includes(f)).flatMap((f) => hardCoded(f, readFileSync(join(SRC, f), "utf8")));
    expect(found).toEqual([]);
  });

  it("the list of files still in English is no longer than it needs to be", () => {
    expect(NOT_YET.filter((f) => !files.includes(f) || hardCoded(f, readFileSync(join(SRC, f), "utf8")).length === 0)).toEqual([]);
  });
});
