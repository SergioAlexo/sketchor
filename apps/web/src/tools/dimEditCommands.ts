import type { Command, DimensionEntity, EntityId, SketchDocument } from "@sketchor/core";
import {
  dimensionsOf,
  alignLeaders,
  collectLeaders,
  flipDimArrows,
  removeLeaderLine,
  layoutOf,
  moveDimText,
  obliqueDim,
  reassociateDim,
  resetDimText,
  restyleDim,
  spaceDimensions,
  updateCommands,
  withLeaderWrap,
  linkBalloon,
} from "@sketchor/core";
import type { AppCommandId } from "./commandLine";
import { t } from "../i18n";

/**
 * D-09: the command-line dimension editors (DIMTEXT reset, leader, flip, DIMSPACE,
 * oblique, update, reassociate). Each acts on the dimensions in the selection and
 * returns ONE command, so a user action is one undo step. The deciding is in core
 * (`dimensions/edit.ts`); this only reads the selection and the typed argument.
 */

export type DimEditId = Extract<AppCommandId, "dimTextReset" | "dimTextLeader" | "dimFlip" | "dimSpace" | "dimOblique" | "dimRestyle" | "dimReassoc" | "leaderRemove" | "leaderAlign" | "leaderCollect" | "leaderWrap" | "balloonLink">;

export interface DimEditResult {
  command: Command | null;
  /** The line echoed in the command bar. */
  message: string;
}

export function isDimEdit(id: AppCommandId): id is DimEditId {
  return id === "dimTextReset" || id === "dimTextLeader" || id === "dimFlip" || id === "dimSpace" || id === "dimOblique" || id === "dimRestyle" || id === "dimReassoc" || id === "leaderRemove" || id === "leaderAlign" || id === "leaderCollect" || id === "leaderWrap" || id === "balloonLink";
}

const none = (message: string): DimEditResult => ({ command: null, message });

export function runDimEdit(doc: SketchDocument, selection: readonly EntityId[], id: DimEditId, argument?: string): DimEditResult {
  const dims = dimensionsOf(selection.map((i) => doc.get(i)));
  if (dims.length === 0) return none(t("dimedit.selectFirst"));
  const finish = (after: DimensionEntity[], done: string, nothing: string): DimEditResult => {
    const command = updateCommands(dims, after);
    return command ? { command, message: done } : none(nothing);
  };
  switch (id) {
    case "dimTextReset":
      return finish(dims.map(resetDimText), t("dimedit.textReset"), t("dimedit.textInPlace"));
    case "dimTextLeader":
      return finish(
        dims.map((d) => {
          if (d.textLeader) return moveDimText(d, d.textPos ?? { x: 0, y: 0 }, false);
          const at = d.textPos ?? layoutOf(d).text?.at;
          return at ? moveDimText(d, at, true) : d;
        }),
        t("dimedit.leaderToggled"),
        t("dimedit.noText"),
      );
    case "dimFlip":
      return finish(dims.map(flipDimArrows), t("dimedit.flipped"), t("dimedit.nothingToFlip"));
    case "dimSpace": {
      const raw = argument?.trim();
      const spacing = raw === undefined || raw === "" ? 8 : Number(raw);
      if (!Number.isFinite(spacing) || spacing < 0) return none(t("dimedit.spaceArgument"));
      // The first selected dimension is the base the others are counted from.
      return finish(spaceDimensions(dims, spacing, dims[0].id), t("dimedit.spaced"), t("dimedit.spaceNeeds"));
    }
    case "dimOblique": {
      const raw = argument?.trim();
      const angle = raw === undefined || raw === "" || raw === "0" || raw.toLowerCase() === "none" ? null : (Number(raw) * Math.PI) / 180;
      if (angle !== null && !Number.isFinite(angle)) return none(t("dimedit.obliqueArgument"));
      return finish(dims.map((d) => obliqueDim(d, angle)), angle === null ? t("dimedit.obliqueOff") : t("dimedit.obliqueOn"), t("dimedit.obliqueNeeds"));
    }
    case "dimRestyle":
      return finish(dims.map((d) => restyleDim(d, doc.settings.currentDimStyle || undefined)), t("dimedit.restyled"), t("dimedit.sameStyle"));
    case "leaderRemove": {
      // Drops one line of a multileader: argument = its number (1 = the main line, default the last).
      const raw = argument?.trim();
      return finish(
        dims.map((d) => {
          const n = raw ? Number(raw) - 1 : (d.branches?.length ?? 0);
          return removeLeaderLine(d, n) ?? d;
        }),
        t("dimedit.leaderRemoved"),
        t("dimedit.leaderLast"),
      );
    }
    case "leaderAlign": {
      const mode = argument?.trim().toLowerCase().startsWith("v") ? "vertical" : "horizontal";
      return finish(alignLeaders(dims, mode), mode === "vertical" ? t("dimedit.leadersAlignedVertical") : t("dimedit.leadersAlignedHorizontal"), t("dimedit.leadersNeed"));
    }
    case "leaderCollect": {
      const raw = argument?.trim();
      const pitch = raw ? Number(raw) : 10;
      if (!Number.isFinite(pitch) || pitch <= 0) return none(t("dimedit.collectArgument"));
      return finish(collectLeaders(dims, pitch), t("dimedit.leadersStacked"), t("dimedit.leadersNeed"));
    }
    case "leaderWrap": {
      const raw = argument?.trim().toLowerCase();
      const width = !raw || raw === "off" || raw === "0" ? null : Number(raw);
      if (width !== null && !(Number.isFinite(width) && width > 0)) return none("leaderwrap: give the text width in mm, or 'off'");
      return finish(dims.map((d) => withLeaderWrap(d, width)), width === null ? "leader text no longer wraps" : `leader text wraps at ${width} mm`, "no leader to change in the selection");
    }
    case "balloonLink":
      return finish(dims.map((d) => linkBalloon(doc, d) ?? d), "balloons take their number from the parts list", "found no block on the parts list under these balloons' arrows");
    case "dimReassoc": {
      const all = doc.all();
      return finish(dims.map((d) => reassociateDim(d, all) ?? d), t("dimedit.reattached"), t("dimedit.noGeometry"));
    }
  }
}
