import { useState } from "react";
import { endGripActions, type EndGripAction, type Point } from "@sketchor/core";
import { t } from "../i18n";
import { useApp } from "../state/store";
import { formatLength } from "../units";
import { getTool } from "./index";
import type { SelectTool } from "./selectTool";
import type { GripEditTarget, GripMenuTarget, ToolContext } from "./tool";

/**
 * T-27: the hover menu of a line or arc end grip and the value box its actions
 * open. The select tool owns the edit itself (`startGripEdit`, `typed`); these
 * only show it. Hovering opens the menu with a mouse, a long press with a finger.
 */

const selectTool = () => getTool("select") as SelectTool;

const actionLabel = (a: EndGripAction) => (a === "stretch" ? t("grip.stretch") : a === "lengthen" ? t("grip.lengthen") : t("grip.radius"));

export function EndGripMenu({ target, at, ctx, onClose }: { target: GripMenuTarget; at: Point; ctx: ToolContext; onClose: () => void }) {
  const entity = ctx.doc.get(target.entityId);
  const actions = entity ? endGripActions(entity) : [];
  if (!entity || actions.length === 0) return null;
  return (
    <div
      className="grip-menu"
      style={{ left: at.x + 6, top: at.y + 6 }}
      data-testid="grip-menu"
      onPointerLeave={(ev) => ev.pointerType !== "touch" && onClose()}
      onPointerDown={(ev) => ev.stopPropagation()}
    >
      <div className="grip-menu-head">{entity.type === "arc" ? t("grip.dragLengthens") : t("viewport.stretchGrip")}</div>
      {actions.map((action) => (
        <button
          key={action}
          data-testid={`grip-${action}`}
          onClick={() => {
            onClose();
            selectTool().startGripEdit(ctx, target, action);
          }}
        >
          {actionLabel(action)}
        </button>
      ))}
    </div>
  );
}

export function GripEditBox({ edit, at, ctx }: { edit: GripEditTarget; at: Point; ctx: ToolContext }) {
  const [text, setText] = useState("");
  const [bad, setBad] = useState(false);
  // The pointer moving is what changes the live value.
  useApp((s) => s.cursor);
  const unit = useApp((s) => s.displayUnit);
  const value = selectTool().gripEditValue(ctx);
  // A finger picks the new place on the canvas; focusing would cover it with the keyboard.
  const [finger] = useState(() => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
  return (
    <div className="typed-input" style={{ left: at.x + 12, top: at.y + 12, pointerEvents: "none" }} data-testid="grip-edit">
      <input
        className={bad ? "invalid" : ""}
        autoFocus={!finger}
        value={text}
        placeholder={value === null ? "" : formatLength(value, unit)}
        spellCheck={false}
        aria-label={actionLabel(edit.action)}
        onChange={(ev) => {
          setBad(false);
          setText(ev.target.value);
        }}
        onKeyDown={(ev) => {
          if (ev.key === "Enter") {
            if (!selectTool().typed(ctx, text)) setBad(true);
          } else if (ev.key === "Escape") {
            selectTool().cancel(ctx);
          }
          ctx.redraw();
          ev.stopPropagation();
        }}
      />
      <div className="typed-input-hint">
        {edit.action === "stretch" ? t("grip.stretchHint") : edit.action === "lengthen" ? t("grip.lengthenHint") : t("grip.radiusHint")}
      </div>
    </div>
  );
}
