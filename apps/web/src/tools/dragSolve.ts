import { solveDeadline, type SolveOptions, type SolveResult } from "@sketchor/core";
import { t } from "../i18n";

/**
 * SK-11: solving while a grip is dragged, without freezing the window.
 *
 * Every pointer move solves the sketch on the UI thread, so no event can
 * arrive to cancel a solve that is taking too long; it has to watch the clock
 * itself. A sketch too big to try, or one that ran out of time once, is left
 * alone for the rest of that drag (going back and forth would make the
 * geometry flicker): the grip moves by itself, and the constraints are applied
 * in full by the command that ends the drag.
 */
export const DRAG_MAX_PARAMETERS = 3000;
/** Generous: a frame this late is a stutter, and a slow first frame must not switch solving off for a small sketch. */
export const DRAG_BUDGET_MS = 250;
export const dragHeldBack = () => t("viewport.dragHeldBack");

export class DragSolver {
  private heavy: object | null = null;

  /** `gesture` is any object that stays the same for one drag. Null = this drag goes on without the solver. */
  solve(gesture: object, drag: NonNullable<SolveOptions["drag"]>, run: (options: SolveOptions) => SolveResult | null): SolveResult | null {
    if (this.heavy === gesture) return null;
    const result = run({ drag, diagnose: false, maxParameters: DRAG_MAX_PARAMETERS, signal: solveDeadline(DRAG_BUDGET_MS) });
    if (!result?.aborted) return result;
    this.heavy = gesture;
    return null;
  }

  isHeldBack(gesture: object): boolean {
    return this.heavy === gesture;
  }
}
