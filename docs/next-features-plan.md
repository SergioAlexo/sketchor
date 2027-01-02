# Next features plan

The build order for the ideas in [`notes.md`](../notes.md). The notes say *what* each feature is and hold the decisions
already made; this file says *in which order*, *what depends on what*, and *when an item is done*. Written 2026-12-31.

Every item follows the repo's rules: geometry and logic are pure functions with a test, drawing changes go through a
`Command`, interface text exists in English, Ukrainian and Spanish, and the README is updated with the feature.

## Progress

| Date | Item | Result |
|---|---|---|
| 2026-12-31 | VW-01, VW-02, VW-03 | Built. |
| 2026-12-31 | VW-04, VW-05, VW-06 | Built. `OrbitControls` is gone from the app: every movement is a pure change of one pose (`viewPose.ts`), used by both projections. The embed still has its own. |
| 2026-12-31 | ST-01 | Built, with the suggested answer: language, GPU drawing, updates and statistics moved into the panel; the buttons used while drawing stayed. It also holds the 3D defaults (perspective, Keep Z up). |
| 2027-01-01 | FM-01 | Built. Saved shapes open as a 3D tab with names, positions, colours and the assembly tree; a button opens the sketches as a drawing. |
| 2027-01-01 | FM-02 | Built. Components stand where the assembly puts them; missing part files are named. Placement checked by eye against Inventor's pictures, not by number. Not read: flexible sub-assemblies, welds and cuts made in the assembly, substitutes. |
| 2027-01-01 | FM-03 | Researched, not built: the finished view lines were not found in the `.idw`, only dimension, leader and centre-mark lines. Advice: do not build. Written up in `docs/inventor-3d-notes.md`. |
| 2027-01-01 | MD-01 | Done: one module reads files and models solids. 0.8 MB more to download, STEP / IGES / BREP results identical to before. FreeCAD's binary shapes are read too. Numbers in `docs/modelling-plan.md`. |
| 2027-01-01 | MD-02 | Written: `docs/modelling-plan.md`. |
| 2027-01-01 | MD-03 | Built: the Extrude window makes one part from the drawing, in its own tab; measure it, export STEP / 3MF / STL. |
| 2027-01-01 | MD-04a | Built ahead of the rest of MD-04: `.sketchor` in Open, Save, overlay and the file browser. No Windows file association or Explorer thumbnail yet. |
| 2027-01-01 | MD-04b | Built: the feature list and a 3D view beside the drawing; the part follows the drawing, and is saved in `.sketchor`. |
| 2027-01-01 | MD-04c | Built: sketches on the main planes, with offset and tilt, and on flat faces; shapes move between sketches, sketches split and merge. |
| 2027-01-01 | MD-04d | Built: the part and the drawing are two layers of one view; drawing tools show in a sketch, feature tools outside one. |
| 2027-01-01 | MD-05 | Built: the feature script, with Extrude written in it; the dialog is made from the script's inputs. Users cannot write features yet. |
| 2027-01-01 | MD-06 | Built: Add, Remove, Intersect, New; ends at a depth, through all, up to next, a face, a part, a corner. Next: more features (revolve, fillet, ...). |

## Order

```
Phase 1  small viewer wins      VW-01 · VW-02 · VW-03
Phase 2  3D camera              VW-04 → VW-05 → VW-06
Phase 3  Settings panel         ST-01
Phase 4  more files in 3D       FM-01 → FM-02
Phase 5  research               FM-03 (Inventor drawings) · MD-01 (OpenCascade trial)
Phase 6  3D modelling           MD-02 → MD-03 → MD-04 → MD-05 → MD-06
```

- Phase 2 comes before Settings so that the panel opens with the perspective and "Keep Z up" defaults in it.
- Phase 2 is needed by phase 6: one 2D / 3D workspace needs the flat view and free rotation.
- FM-01 comes before FM-02: both put many separately read shapes, with positions, into one model. FreeCAD files hold
  everything in one file, so they are the simpler first case.
- The two research items do not depend on anything and can be done at any time.

## Phase 1: small viewer wins

**VW-01 Wheel double-click fits everything.** One pure detector (`apps/web/src/wheelDoubleClick.ts`) used by both
viewports. A wheel drag never counts as a click. In a layout it fits the sheet; inside an entered viewport, the model.

**VW-02 `Y` / `Shift+Y` hide and unhide.** The viewer store keeps the order parts were hidden in. An isolate is one
step. What the key acts on is looked up when it is pressed, so a wheel zoom or a view change cannot leave it stale.

**VW-03 `B` isometric and focus.** Needs shortcuts with a scope: a 3D key and a 2D key can share one combination, an
app-wide key cannot share with either.

## Phase 2: 3D camera

**VW-04 Perspective off.** Give the viewer one camera object with two projections, instead of code that reads
`camera.fov` and moves the camera to zoom. Places to change: `framePerspective`, `fitClipPlanes`, `zoomAtCursor`,
`holdPivot`, `probe` (`worldPerPixel`), `buildLights`. The flat view zooms by its frame size, and its near plane stays
behind the model so that zooming in never cuts it.
*Done when* switching does not move or resize the model at the orbit target, and picking tolerance in pixels is the same.

**VW-05 Free rotation.** Replace `OrbitControls`' rotation when the lock is off with our own pure one (turn the view and
its up direction about the screen axes, tested without a camera). Pan, zoom and touch stay as they are. `viewCubeMath`
gets a full orientation instead of two angles, and `turnTo` turns between orientations. "To 2D" already passes `up`.
*Done when* fit keeps the tilt, named views put it upright, and turning the lock on straightens it smoothly.

**VW-06 View cube look.** 6 faces, 12 edges and 8 corners as separate pieces, placed by `viewCubeMath`; colours from the
theme instead of fixed ones. The roll arrows and the menu switches from VW-04 and VW-05 go here, so it is last.

## Phase 3: Settings

**ST-01 Settings panel.** Modelled on `ShortcutsPanel.tsx`, reading the existing stores. Auto-constraints, Sketch /
Drafting mode and the command line become remembered.
*Open:* do today's buttons stay? *Suggested:* the ones used while drawing stay in the status bar; language, GPU drawing,
updates and statistics move into the panel.

## Phase 4: more files in 3D

**FM-01 FreeCAD 3D.** Check the four open points in the notes with real files first, then: list the visible finished
bodies from `Document.xml`, read each `.brp` with `ReadBrepFile`, build one model with a tree.
*Open:* a file with both solids and sketches. *Suggested:* open the 3D model with a button for the sketches.

**FM-02 Inventor assemblies.** Return placements from `native/ipt-reader`, then a pure resolver (which part file each
component needs, given a list of files), then finding files on the desktop, then the browser.
*Done when* a sample assembly matches Inventor's own STEP export of it.

## Phase 5: research

**FM-03 Inventor drawings.** Answers one question: are the finished view lines saved in the `.idw`? The result goes into
`docs/inventor-3d-notes.md`. Needs sample drawings with a PDF or DXF from Inventor. Meanwhile the preview tab says that
it is only a preview.

**MD-01 OpenCascade trial.** Add extrude, join and cut to `native/occt-import-js-build`; record download size and speed.

## Phase 6: 3D modelling

Needs its own design document (`docs/modelling-plan.md`) before any code. It has to settle the five hard parts in the
notes: remembering faces and edges, commands, the `.sketchor` file, what belongs to a sketch, and rebuild speed.

- **MD-02** design document, once MD-01 has numbers
- **MD-03** extrude one drawing into one part, export STEP
- **MD-04** one workspace, `.sketchor` files, feature list, sketches on planes
- **MD-05** feature script, with Extrude rewritten in it
- **MD-06** sketches on faces, Add / Remove / Intersect, other end types, then more features
