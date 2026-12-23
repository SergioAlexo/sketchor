import { analyseSketch, AUTO_KINDS, fixFindings, type Entity, type Finding, type FindingKind } from "@sketchor/core";
import { bus, doc, selectableEntities, useApp } from "../state/store";

/** SK-02 scope: the selection, or with nothing selected everything that can be picked. */
export function validateScope(): Entity[] {
  const picked = new Set(useApp.getState().selection);
  const all = selectableEntities();
  const chosen = all.filter((e) => picked.has(e.id));
  return chosen.length ? chosen : all;
}

export const scanSketch = (): Finding[] => analyseSketch(validateScope(), doc.constraints());

/** Applies the findings of the given kinds as one undo step; returns how many there were. */
export function applyFindings(findings: readonly Finding[], kinds: readonly FindingKind[] = AUTO_KINDS): number {
  const chosen = findings.filter((f) => kinds.includes(f.kind));
  const commands = fixFindings(chosen);
  if (commands.length) bus.execute({ type: "batch", commands });
  return chosen.length;
}
