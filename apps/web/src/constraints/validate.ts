import { analyseSketch, AUTO_KINDS, DEFAULT_ANALYSIS, fixFindings, type Entity, type Finding, type FindingKind } from "@sketchor/core";
import { bus, doc, selectableEntities, useApp } from "../state/store";

/** SK-02 scope: the selection, or with nothing selected everything that can be picked. */
export function validateScope(): Entity[] {
  const picked = new Set(useApp.getState().selection);
  const all = selectableEntities();
  const chosen = all.filter((e) => picked.has(e.id));
  return chosen.length ? chosen : all;
}

/** How near counts as meant: distance in mm, lean in degrees. Kept for the session, shared by the panel and the command. */
export const tolerances = { distance: DEFAULT_ANALYSIS.tolerance, degrees: (DEFAULT_ANALYSIS.angleTolerance * 180) / Math.PI };

export const scanSketch = (): Finding[] =>
  analyseSketch(validateScope(), doc.constraints(), { tolerance: tolerances.distance, angleTolerance: (tolerances.degrees * Math.PI) / 180 });

/** Applies the findings of the given kinds as one undo step; returns how many there were. */
export function applyFindings(findings: readonly Finding[], kinds: readonly FindingKind[] = AUTO_KINDS): number {
  const chosen = findings.filter((f) => kinds.includes(f.kind));
  const commands = fixFindings(chosen);
  if (commands.length) bus.execute({ type: "batch", commands });
  return chosen.length;
}
