// @vitest-environment jsdom
/**
 * A long note is minutes of typing with nothing in the drawing until the editor closes. A stray click beside the box
 * must not throw it away; Esc is the way to do that on purpose.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { doc } from "../state/store";
import { MTextEditor } from "./MTextEditor";
import { useMTextUi } from "./mtextUi";

let root: Root;
const notes = () => doc.all().flatMap((e) => (e.type === "mtext" ? [e.text] : []));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root.render(createElement(MTextEditor)));
});
afterEach(() => act(() => root.unmount()));

function typeNote(text: string): HTMLElement {
  act(() => useMTextUi.getState().openNew({ x: 0, y: 0 }, 5));
  const surface = document.querySelector<HTMLElement>('[data-testid="mtext-surface"]')!;
  surface.textContent = text;
  return surface;
}

it("a click outside keeps the note, Esc drops it, and an empty box adds nothing", () => {
  const outside = () => act(() => void document.querySelector('[data-testid="mtext-editor"]')!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  typeNote("Torque 25 Nm");
  outside();
  expect(notes()).toEqual(["Torque 25 Nm"]);
  const surface = typeNote("second");
  act(() => void surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(notes()).toHaveLength(1);
  typeNote("");
  outside();
  expect(notes()).toHaveLength(1);
  expect(document.querySelector('[data-testid="mtext-editor"]')).toBeNull();
});
