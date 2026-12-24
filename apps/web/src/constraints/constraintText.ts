import { CONSTRAINT_HINTS, CONSTRAINT_LABELS, type ConstraintKind } from "@sketchor/core";
import { t, tOr } from "../i18n";

/** UX-01: the core names constraint kinds and explains refusals in English; these are the same texts in the user's language. */
export const constraintLabel = (kind: ConstraintKind): string => tOr(`constraint.${kind}`, CONSTRAINT_LABELS[kind]);

export function constraintHint(option: { kind: ConstraintKind; hint: string }): string {
  if (option.hint === CONSTRAINT_HINTS[option.kind]) return tOr(`constraint.${option.kind}.hint`, option.hint);
  if (option.hint === "These have no points to join") return t("constraints.nothingToJoin");
  if (option.hint === "These have no points to measure between") return t("constraints.nothingToMeasure");
  return option.hint;
}
