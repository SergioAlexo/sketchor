# Sketchor: features to add

Ideas to build later. Nothing here is built yet unless its box is ticked.

## [ ] Mouse wheel double-click fits everything

Double-clicking the mouse wheel (middle button) fits the whole drawing in 2D and the whole model in 3D, like
AutoCAD's zoom extents. In a layout it fits the sheet.

- Left double-click stays as it is: it focuses an object, or opens text, dimensions, hatches, blocks and groups for editing.
- Works with any tool active, without interrupting a half-drawn shape.
- Holding the wheel and dragging still pans; a drag must not count as a click.
- Add it to the fixed shortcuts list and the README.

Where: `apps/web/src/viewport/Viewport.tsx` (`fitView`), `apps/web/src/model3d/ModelViewport.tsx` (`fitAll`),
`FIXED_SHORTCUTS` in `apps/web/src/keybindings.ts`.

## [ ] Settings / preferences panel

A gear icon in the top right corner opens one Settings panel. Today these preferences are spread over the top bar,
the status bar and the update popover.

Suggested contents:

- **General:** language, theme, display unit, touch mode
- **Drawing:** ortho, polar and its angle, object snap tracking, auto-constraints, Sketch / Drafting mode, command line
- **Performance:** GPU drawing (experimental)
- **Updates and privacy:** automatic updates (desktop only), anonymous usage statistics
- **Shortcuts:** a button that opens the keyboard shortcuts panel

Notes:

- The gear stays in the corner when the top bar wraps to a second row.
- Reuse the existing stores, so the panel and the current buttons always agree.
- Auto-constraints, Sketch / Drafting mode and the command line are not remembered between launches today.
- Text is needed in English, Ukrainian and Spanish.

To decide: do the existing buttons stay where they are, or move into the panel?

Where: `apps/web/src/App.tsx` (top bar), `apps/web/src/update/UpdatePanel.tsx` (GPU, updates and statistics switches),
`apps/web/src/ShortcutsPanel.tsx` (a panel to model it on).
