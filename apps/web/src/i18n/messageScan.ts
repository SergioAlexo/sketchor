import { readFileSync } from "node:fs";
import ts from "typescript";

/**
 * Test helper (UX-01): every English message a source file can produce, read with the TypeScript parser, so a test
 * can ask whether each one is recognised and translated. A message is the argument of `throw new Error(…)` or of a
 * call to one of `sinks` (`warnings.push`, `fail`, …), the value of an `error:` / `message:` property or the items of `errors: […]`. A value in
 * a template becomes "7", `plural(n, "shape")` "7 shapes" and a singular/plural choice its plural. A sink written
 * `bad#1` is called as `bad(path, message)` and shown as "path message".
 */
export function messagesIn(file: string, sinks: readonly string[]): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found = new Set<string>();
  /** The texts an expression can be; a part that is no literal is null at the top and "7" inside a template. */
  const texts = (e: ts.Expression, inside = false): string[] => {
    if (ts.isStringLiteralLike(e)) return [e.text];
    if (ts.isParenthesizedExpression(e)) return texts(e.expression, inside);
    if (ts.isConditionalExpression(e)) {
      const no = texts(e.whenFalse, inside);
      // Inside a sentence, `n === 1 ? "" : "s"` stands for the plural.
      return inside ? no : [...texts(e.whenTrue), ...no];
    }
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return texts(e.left, true).flatMap((a) => texts(e.right, true).map((b) => a + b));
    }
    if (ts.isTemplateExpression(e)) {
      return e.templateSpans.reduce<string[]>((all, span) => all.flatMap((a) => texts(span.expression, true).map((x) => a + x + span.literal.text)), [e.head.text]);
    }
    if (inside && ts.isCallExpression(e) && e.expression.getText(source) === "plural" && ts.isStringLiteral(e.arguments[1])) return [`7 ${e.arguments[1].text}s`];
    return inside ? ["7"] : [];
  };
  const add = (e: ts.Expression | undefined) => e && texts(e).forEach((s) => found.add(s));
  const visit = (n: ts.Node): void => {
    if (ts.isNewExpression(n) && n.expression.getText(source) === "Error") add(n.arguments?.[0]);
    else if (ts.isCallExpression(n) && sinks.includes(n.expression.getText(source))) n.arguments.forEach(add);
    else if (ts.isCallExpression(n) && sinks.includes(`${n.expression.getText(source)}#1`)) texts(n.arguments[1]).forEach((s) => found.add(`7 ${s}`));
    else if (ts.isPropertyAssignment(n) && /^(error|message|reason)$/.test(n.name.getText(source))) add(n.initializer);
    else if (ts.isPropertyAssignment(n) && /^(errors|issues)$/.test(n.name.getText(source)) && ts.isArrayLiteralExpression(n.initializer)) n.initializer.elements.forEach(add);
    else if (ts.isVariableDeclaration(n) && n.name.getText(source) === "message") add(n.initializer);
    else if (ts.isReturnStatement(n) && n.expression) {
      // `return "Use letters…"` of a function that returns why something is wrong
      if (sinks.includes("return")) add(n.expression);
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return [...found].filter((s) => /\p{L}{2}/u.test(s.replace(/\b7\b/g, "")));
}
