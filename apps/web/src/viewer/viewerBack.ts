import { useApp } from "../state/store";
import { useViewMode } from "./viewMode";

/**
 * Android's Back button in view mode: closes what is open, then leaves
 * measuring. False means nothing was left to undo, and `MainActivity.kt`
 * puts the app in the background as before.
 */
export function viewerBack(): boolean {
  const view = useViewMode.getState();
  if (!view.enabled) return false;
  if (view.panel) {
    view.closePanel();
    return true;
  }
  const app = useApp.getState();
  if (app.measurement) {
    app.setMeasurement(null);
    return true;
  }
  if (app.tool === "measure") {
    app.setTool("pan");
    return true;
  }
  return false;
}
