import type { Entity } from "@sketchor/core";
import { polyline, text, type DocumentReadModel } from "@sketchor/plugin-sdk";
import { extractParts } from "./partExtraction";
import { polygonsClash } from "./geometry";
import { NEST_LABELS_LAYER, NEST_SHEET_LAYER, rectPoly, TRUE_NEST_LAYERS } from "./layout";
import type { Point } from "./types";
import type { TrueNestSheet } from "./trueShape/trueNest";

/**
 * The per-sheet drawing pieces both engines' results share: a sheet's outline
 * and title, the stacking offsets of an "all sheets in one file" export, and
 * "Check nest". The canvas layout itself is `sheetGroups.ts`'s
 * `buildSideBySideLayout`.
 *
 * N-31 needs outer-profile cuts, hole cuts and labels separable in the
 * exported DXF, and this codebase's "one drawing, three renderings" rule
 * means canvas/PDF/DXF all read the *same* entities, so everything here goes
 * onto the layers in `layout.ts` rather than one flat layer.
 */

/** Sheets are stacked downward with this gap between them, in mm. */
const SHEET_GAP = 200;

export interface SheetPlacementEntities {
  sheet: number;
  /** This placement's 1-based number, for its on-drawing label and the report's part table. */
  number: number;
  /** `materializeInstance()` on the part's outer boundary only — already positioned within the sheet (x/y in `[0,width]x[0,height]`); only the cross-sheet stacking offset is still needed. */
  outerEntities: Entity[];
  /** Same, for the part's holes (all of them, already flattened into one list). */
  holeEntities: Entity[];
  /** Where the part-number label goes and roughly how big, in the same sheet-local coordinates as the entities above. */
  label: { at: Point; height: number };
}

/** Sheets are stacked downward for the canvas (and an "all sheets in one file" export, so it matches); a single-sheet export uses these sheet-local entities directly, unshifted. */
export function sheetOffsets(sheets: TrueNestSheet[]): number[] {
  const offsets: number[] = [];
  let y = 0;
  for (const sheet of sheets) {
    offsets.push(y);
    y += sheet.height + SHEET_GAP;
  }
  return offsets;
}

/**
 * A sheet's outline + title, in that sheet's own local coordinates
 * (`(0,0)` at its min corner) — the one place this geometry is built, so
 * the canvas drawing and a DXF/PDF export of the same sheet can never
 * disagree about it.
 */
export function sheetOutlineEntities(sheet: TrueNestSheet, label: string): { outline: Entity; title: Entity } {
  const outline = polyline(rectPoly(0, 0, sheet.width, sheet.height), true, { layer: NEST_SHEET_LAYER, name: label });
  const title = text({ x: 0, y: -12 }, label, { layer: NEST_LABELS_LAYER, height: 10 });
  return { outline, title };
}

/**
 * "Check nest": after a manual drag, re-examines every sheet group on the
 * nest engine's layers for parts that now overlap. Re-extracts each group's
 * own shapes with `extractParts` (the same containment-aware loop detection
 * N-01 uses) rather than assuming the drag preserved anything about how the
 * parts were originally placed.
 *
 * A sheet's group always contains the sheet outline itself, which — being
 * the one shape that legitimately *contains* every placed part — comes back
 * from `extractParts` as a single top-level "part" with every real placed
 * part as its `holes` (that containment is correct and expected, not a
 * defect). So the pairwise check runs over each part's `holes` (the real
 * placed shapes), not the top-level parts themselves; a part with no holes
 * contributes its own outer (covers the rare group with nothing placed in
 * it, or a placed part's own inner hole surfacing as its own entry).
 */
export function checkNestOverlaps(model: DocumentReadModel): { groupName: string }[] {
  const issues: { groupName: string }[] = [];
  const entityIds = new Set(model.entities.filter((e) => TRUE_NEST_LAYERS.has(e.layer ?? "")).map((e) => e.id));
  for (const group of model.groups) {
    if (group.members.length === 0 || !group.members.every((id) => entityIds.has(id))) continue;
    const memberSet = new Set(group.members);
    const memberEntities = model.entities.filter((e) => memberSet.has(e.id));
    const parts = extractParts(memberEntities, memberSet);
    const shapes = parts.flatMap((part) => (part.holes.length > 0 ? part.holes : [part.outer]));

    let clashed = false;
    for (let i = 0; i < shapes.length && !clashed; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        if (polygonsClash(shapes[i], shapes[j], 0)) {
          clashed = true;
          break;
        }
      }
    }
    if (clashed) issues.push({ groupName: group.name ?? group.id });
  }
  return issues;
}
