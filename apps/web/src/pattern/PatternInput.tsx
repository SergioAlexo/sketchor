import { isPlainNumber, paramEnv, PARAMS_TABLE, PATTERN_FIELDS, patternFieldValue, type ArraySpec, type PatternExpressions, type PatternField } from "@sketchor/core";
import { doc } from "../state/store";
import { t } from "../i18n";
import { coreText } from "../i18n/coreText";

/**
 * T-46: the pattern panel's numbers are kept as typed, so a field can hold `width / 20`. The text is what the panel
 * edits; `readPattern` turns it into the numbers of the spec and the expressions to record beside them.
 */
export type PatternTexts = Record<PatternField, string>;
export type PatternText = (field: PatternField, text: string) => void;

export const NEW_TEXTS: PatternTexts = { columns: "3", rows: "1", columnSpacing: "50", rowSpacing: "50", count: "6", totalAngle: "360", spacing: "10" };

const env = () => paramEnv(doc.records(PARAMS_TABLE));
const shown = (field: PatternField, value: number) => String(Math.round((field === "totalAngle" ? (value * 180) / Math.PI : value) * 1e6) / 1e6);

/** The fields of a recorded array as text: its expressions, else its numbers. */
export function textsOf(spec: ArraySpec, expressions: PatternExpressions = {}): Partial<PatternTexts> {
  const numbers = spec as unknown as Record<PatternField, number>;
  return Object.fromEntries(PATTERN_FIELDS[spec.kind].map((f) => [f, expressions[f] ?? shown(f, numbers[f])]));
}

/** What the fields of a kind of array come to. An array along a path uses only its count or its spacing (`mode`). */
export function readPattern(kind: ArraySpec["kind"], texts: PatternTexts, mode?: "count" | "spacing"): { values: Record<PatternField, number>; valid: boolean; expressions: PatternExpressions } {
  const now = env();
  const values = {} as Record<PatternField, number>;
  const expressions: PatternExpressions = {};
  let valid = true;
  for (const field of Object.keys(texts) as PatternField[]) {
    const r = patternFieldValue(field, texts[field], now);
    values[field] = r.ok ? r.value : 1;
    if (mode ? field !== mode : !PATTERN_FIELDS[kind].includes(field)) continue;
    if (!r.ok) valid = false;
    else if (!isPlainNumber(texts[field])) expressions[field] = texts[field].trim();
  }
  return { values, valid, expressions };
}

export function PatternInput({ field, texts, setText, testId }: { field: PatternField; texts: PatternTexts; setText: PatternText; testId: string }) {
  const text = texts[field];
  const r = patternFieldValue(field, text, env());
  const plain = isPlainNumber(text);
  return (
    <>
      <input
        type="text"
        value={text}
        title={r.ok ? t("pattern.expressionTitle") : coreText(r.error)}
        aria-invalid={!r.ok}
        onChange={(e) => setText(field, e.target.value)}
        onKeyDown={(e) => {
          // The steps a number field has.
          if (!plain || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          setText(field, String(Number(text) + (e.key === "ArrowUp" ? 1 : -1)));
        }}
        data-testid={testId}
      />
      {(!plain || !r.ok) && (
        <span className="pattern-result" data-testid={`${testId}-result`}>
          {r.ok ? `= ${shown(field, r.value)}` : coreText(r.error)}
        </span>
      )}
    </>
  );
}
