# Sketchor: features to add

Ideas to build later. Nothing here is built yet unless its box is ticked. Build order: `docs/next-features-plan.md`.

## [x] Mouse wheel double-click fits everything

Double-clicking the mouse wheel (middle button) fits the whole drawing in 2D and the whole model in 3D, like
AutoCAD's zoom extents. In a layout it fits the sheet.

- Left double-click stays as it is: it focuses an object, or opens text, dimensions, hatches, blocks and groups for editing.
- Works with any tool active, without interrupting a half-drawn shape.
- Holding the wheel and dragging still pans; a drag must not count as a click.
- Add it to the fixed shortcuts list and the README.

Where: `apps/web/src/viewport/Viewport.tsx` (`fitView`), `apps/web/src/model3d/ModelViewport.tsx` (`fitAll`),
`FIXED_SHORTCUTS` in `apps/web/src/keybindings.ts`.

## [x] Settings / preferences panel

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

Built so: the buttons used while drawing stay in the status bar, and theme, touch mode and shortcuts keep their buttons;
language, GPU drawing, automatic updates and statistics moved into the panel.

Where: `apps/web/src/App.tsx` (top bar), `apps/web/src/update/UpdatePanel.tsx` (GPU, updates and statistics switches),
`apps/web/src/ShortcutsPanel.tsx` (a panel to model it on).

## [x] Open FreeCAD 3D models (`.FCStd`)

Today an `.FCStd` file opens as a 2D drawing: only its sketches are read, each on its own layer, with constraints.
The solid parts are ignored. Add the 3D model as a view-only 3D tab, like a STEP file: orbit, measure, hide and
isolate parts, "To 2D".

How it could work: an `.FCStd` is a zip that normally holds each object's finished shape as an OpenCascade file
(`.brp`) beside `Document.xml`. Sketchor already has a zip reader and an OpenCascade BREP reader, so FreeCAD itself is
not needed.

- Show the finished bodies, not every step of the feature tree (pad, pocket, fillet and so on).
- Use the names, visibility, positions and colours from FreeCAD; keep assemblies as a tree in the Structure panel.
- Keep opening the 2D sketches with their constraints; that import works and must not be lost.
- Units are mm and Z is up.
- If the file has no saved shapes, say so, and show the picture saved in the file when there is one.
- Later: a file association and Explorer thumbnails (FreeCAD can save a preview picture in the file).

To check first, with real files from several FreeCAD versions:

- shapes saved in the binary form (`.bin`): read since 2027-01-01
- whether positions are already inside the saved shapes or have to be applied
- links to other files, and assemblies
- where colours are stored (`GuiDocument.xml` and the files it names)

To decide: when a file has both solids and sketches, open the 3D model with a button for the sketches (suggested),
or ask each time?

Not included: editing the FreeCAD model or its history, and saving back to `.FCStd`.

Where: `packages/core/src/fcstd/` (today's sketch import), `apps/web/src/model3d/occt.worker.ts` (`ReadBrepFile`),
`apps/web/src/model3d/stepImport.ts` (`modelFormatOf`), `apps/web/src/io/formats.ts` (listed as 2D only),
`apps/web/src/io/drawingFile.ts`. The sketch import is item IO-01 in `docs/peer-research-roadmap.md`.

## [x] Open Inventor assemblies (`.iam`) in 3D

Today an `.iam` shows only the preview picture saved in the file. Inventor parts (`.ipt`) already open as exact 3D.
Open the whole assembly as one 3D model: every part in its place, sub-assemblies as a tree in the Structure panel.

An `.iam` holds no part geometry of its own (all 16 tested files): it only points to part files. The cadmpeg reader
Sketchor already uses can read where each part sits, but Sketchor has to find and open the parts itself.

- **Desktop:** look for the parts beside the `.iam` and in its subfolders. If some are not found, let the user pick a folder.
- **Browser and Android:** a page cannot open neighbouring files by itself, so ask for the folder, or accept the
  `.iam` and its parts dropped together.
- Read each different part once and reuse it for every copy. Show progress while parts load.
- Missing or unreadable parts: show the rest, and list what is missing.
- Leave out suppressed and hidden components, as for SolidWorks assemblies.
- If nothing can be placed, keep showing the preview picture.

To check first: that the placements are right on real assemblies, nested sub-assemblies, patterns and flexible
sub-assemblies, Content Center parts (bolts, bearings), parts changed by the assembly, and speed and memory with
hundreds of parts. `patrickiel/solidcraft-autodesk-import` (Apache-2.0) also places assemblies; compare the two.

Where: `native/ipt-reader/src/lib.rs` (has to return placements), `apps/web/src/model3d/iptReader.ts`,
`apps/web/src/model3d/occt.worker.ts`, `apps/web/src/model3d/stepImport.ts` (sends `.iam` to the picture today).
Earlier research and test files: `docs/inventor-3d-notes.md`.

## [ ] Open Inventor drawings (`.idw`)

Today an `.idw` shows only the preview picture. Open it as a real 2D drawing: view lines, dimensions, text, title block,
one layout tab per sheet.

This is research first: nothing in Sketchor reads the contents of an `.idw`, and the earlier Inventor work did not
cover it.

1. Collect sample `.idw` files, each with a PDF or DXF made by Inventor to compare with.
2. Find out whether the finished view lines are saved in the file. If they are not, they would have to be worked out
   from the 3D parts, which is a much bigger job.
3. Then decide whether to build it, and what comes first: lines, then text and dimensions, then the title block.

Also check Inventor drawings saved as `.dwg`: Sketchor opens DWG files, but nobody has checked what it shows for these.

Until then: say in the picture's tab that only the preview is shown, and suggest exporting DXF, DWG or PDF from Inventor.

Suggested order: assemblies first, because most of the pieces exist; drawings after the research.

Researched 2027-01-01 (`docs/inventor-3d-notes.md`): dimensions, leaders and centre marks can be read exactly, but the lines of the
views were not found in the file. Advice: do not build it now. Inventor drawings saved as `.dwg` do contain their view lines, but
Sketchor opens them as an empty sheet today; that can be fixed and is the better next step.

## [x] View cube that looks like Onshape's (open edges, faceted corners)

Today the 3D view cube has Onshape's layout and controls, but it looks like a plain box: six flat square faces that
meet in sharp edges. The edge and corner click areas already work, but they only show when the mouse is over them.

Wanted look:

- **Open edges:** the faces are separate, slightly smaller panels, with a visible gap or bevel strip along all 12 edges.
- **Faceted corners:** all 8 corners are cut off, each showing its own small triangle.
- Every face, edge and corner is a separate piece that lights up as one piece when the mouse is over it.
- Slightly different shades on pieces facing different ways, so the shape reads as 3D.

Keep as it is: the 26 click directions, the arrows with their Shift and Ctrl steps, the named views menu, the X / Y / Z
axes, and face names in all three languages. Check that long names still fit on the smaller faces, that edges and
corners are easy to hit with a finger, and that the cube looks right in light and dark themes.

From an Onshape screenshot (small, 102 x 96 pixels, light theme; sizes are estimates):

- **Faces:** white panels with rounded corners and dark lettering ("Top", "Left", "Front").
- **Edges:** solid light grey bevel strips, not see-through. Each strip stops short of the corners. Width is roughly a
  sixth of the cube's side.
- **Corners:** small white facets between the ends of the strips, so they stand apart from the grey edges.
- **No dark outline** around the cube; ours has a grey line around each face.
- **Axes:** thin lines from one bottom corner along the cube's edges: X red, Y green, Z blue, with the letter at the end.
- **Arrows:** pale grey triangles on the left, right and bottom, well clear of the cube.
- **Curved arrows:** two pale arcs above the cube, left and right. Sketchor has none. They look like "roll the view";
  check in Onshape what they do. Rolling needs free rotation (see "Free rotation in the 3D viewer").
- **Menu:** a small grey cube icon with a down arrow at the lower right; ours is only an arrow.

Still to see: the hover colour, and Onshape's cube on a dark background.

Where: `apps/web/src/model3d/ViewCube.tsx`, `apps/web/src/model3d/viewCubeMath.ts` (`faceMatrix` places only the six
faces; the 12 edge and 8 corner pieces need their own), `.viewcube-*` in `apps/web/src/styles.css` (colours are fixed there).

## [x] Turn perspective off in the 3D viewer

Today the 3D view always uses perspective: far parts look smaller, and parallel edges seem to meet. Add a switch to a
flat view without perspective (orthographic), where parallel edges stay parallel and equal sizes look equal at any
distance.

- **Where the switch goes:** "Perspective" on / off in the view cube's menu, a shortcut that can be changed, and the
  default in the new Settings panel.
- Switching keeps the same view direction, centre and apparent size, so the model does not jump.
- The choice is remembered for all models.
- Everything must work the same in both: orbit around the point under the mouse, wheel zoom to the cursor, pan, fit,
  view cube, picking edges and points, hover, measure lines, and double-click focus.
- Zooming close in the flat view must not cut the model open.
- Measured values do not change; only the picture does.

Decided: perspective is on when Sketchor is first opened, as now.

Where: `apps/web/src/model3d/ModelViewport.tsx` (creates the perspective camera; wheel zoom moves the camera, and
picking uses its angle, so both need a flat version), `packages/embed/src/three/modelScene.ts` (`frameOrthographic`
exists already and is used for thumbnails), `apps/web/src/model3d/ViewCube.tsx` (menu).

## [x] Free rotation in the 3D viewer (turn off the orbit lock)

Today the 3D view always keeps Z pointing up: the model turns around the vertical axis and tilts, but stops when you
look straight down or straight up, and can never be tipped sideways or upside down by dragging. Add a way to switch
that lock off, so the model can be turned freely in any direction, as in Onshape.

- **Switch:** "Keep Z up" on / off in the view cube's menu, a shortcut that can be changed, and the default in the new
  Settings panel. The choice is remembered.
- **Lock off:** dragging turns the model any way, past the top and bottom without stopping. It still turns around the
  point under the mouse.
- **Roll:** tilting the picture left and right, with the curved arrows above the view cube. They only make sense with
  the lock off.
- **Getting straight again:** the named views and a click on a cube face put the view upright. Turning the lock back
  on does the same, smoothly and without changing the zoom.
- Pan, wheel zoom, fit, picking, measuring, the cube and its axes, and "To 2D" from the current view must work with the
  model at any tilt. "Fit" must keep the tilt.
- Works with fingers too, and with perspective on or off.

Decided: the lock is on when Sketchor is first opened, as now.

Where: `apps/web/src/model3d/ModelViewport.tsx` (three.js `OrbitControls`, which cannot turn past the poles, so the
free mode needs its own rotation or other controls; `frame` and `turnTo` set Z up again),
`apps/web/src/model3d/viewCubeMath.ts` (`anglesOf` and the arrow steps assume Z up), `apps/web/src/model3d/ViewCube.tsx`.
Build it together with the perspective switch: both change the same camera code.

## [x] Hide and unhide parts under the mouse with `Y` / `Shift+Y` (3D viewer)

Today `H` hides the last selected part, so you have to click it first. `Shift+H` shows everything again. Add hiding by
pointing: no click needed.

- **`Y`:** hides the part under the mouse, in the model or in the Structure panel. With nothing under the mouse, it
  hides the selected parts. Press it again to hide what was behind.
- **`Shift+Y`:** holding the mouse over a hidden part's row in the Structure panel, it brings back that part. Over the
  model, it brings back the last part hidden, one per press.
- The next part under the mouse is highlighted right after hiding, without having to move the mouse.
- A hidden part must not stay selected through its faces or edges, nor stay highlighted.
- `H`, `Shift+H` (show all) and `I` (isolate) keep working. "Unhide last" should also undo an isolate in one step.
- Both keys can be changed, and are listed in the Shortcuts panel. `Y` and `Shift+Y` are free today (`Ctrl+Y` is redo).

Decided: `Shift+Y` brings back the last hidden part, one per press. No see-through ghosts.

Where: `apps/web/src/model3d/ModelViewport.tsx` (keys, hover), `apps/web/src/model3d/viewerStore.ts` (`hidden` is a
plain set, so the order parts were hidden in has to be kept too), `apps/web/src/model3d/StructurePanel.tsx`,
`apps/web/src/keybindings.ts` (`H` and `I` are fixed keys in the viewer, not listed there).

## [x] `B` for isometric view + focus (3D viewer)

One key that turns the model to the isometric view and focuses it. Today `1` turns to isometric and fits everything
that is visible; no key focuses a selected part.

- **Something selected:** isometric view, zoomed to the selected parts.
- **Nothing selected:** isometric view, zoomed to everything visible (the same as `1`).
- The view also comes back upright if it was tilted with free rotation.
- `1` stays as it is. The key can be changed, and is listed in the Shortcuts panel.
- 3D viewer only, where `B` is free. In 2D drawings `B` stays the Block tool and `Shift+B` stays Split, because a flat
  drawing has no isometric view.

Where: `apps/web/src/model3d/ModelViewport.tsx` (`frame` already takes both an area and a view),
`apps/web/src/keybindings.ts` (a 3D key and a 2D key must be able to share `B`).

## [ ] 3D modelling from sketches: Extrude first, on our own feature script

The biggest item here: Sketchor stops being only a 2D editor with a 3D viewer. A 2D sketch becomes a 3D part by adding
a feature to it, as in Onshape. Extrude is the first feature; each one is written in Sketchor's own feature script.

**What Sketchor has**

- Constraints, driving dimensions and variables, so sketches can already drive a model.
- Finding closed shapes in a sketch (`packages/core/src/regions.ts`, `packages/core/src/hatch/boundary.ts`).
- A 3D viewer with picking, measuring and a Structure panel.

**What is missing**

- **A 3D modelling engine.** The OpenCascade build in Sketchor only reads files. OpenCascade itself can extrude, join
  and cut, so our build (`native/occt-import-js-build/`) needs those functions added. The download gets bigger.
- **3D models that can be edited and saved.** A 3D tab is view-only today, with no document behind it.
- **Sketches in space.** Every drawing is one flat plane today.

### How it works for the user

The main idea: **start in 2D, and go to 3D whenever you want.**

1. **Draw in 2D**, as today. No plane to choose first, and no 3D questions.
2. **Draw several groups of sketches.** Each group is a sketch of its own, with a name, that can be shown, hidden and
   edited separately. Several can lie on the same plane.
3. **Change the plane** and draw the next group there: another main plane, a plane at a distance or an angle, or a flat
   face of a part. The groups already drawn stay visible in their place.
4. **Extrude** any closed shapes from any group, in any order. Several groups can go into one part.
5. **Keep mixing:** go back to a sketch, add another group, extrude again.

- **Orientation does not matter while drawing.** Front, back, left and top are only names for view directions. You can
  turn the whole model at any time and say "this side is front" or "this way is up". That changes the views, the view
  cube and the exported file's up direction; it does not move sketches against each other or break any feature.
- A sketch group can be moved to another plane later, and what was built from it follows.
- The **feature list** on the left shows sketch groups and features in order. It appears with the first change of plane
  or the first extrude, so a plain drawing looks as it does now.
- Editing a sketch rebuilds the part. Double-click a sketch or feature to edit it. Features can be renamed, reordered,
  suppressed and deleted. A rollback bar shows the model as it was at any step.
- A feature that fails turns red and says why; the rest of the list stays.

### Sketches: features that work like groups

A sketch is an entry in the feature list, like a sketch feature in Onshape, but as loose and easy to rearrange as a
group:

- **New sketch** adds an entry, and what you draw goes into the open one. The first drawing is simply "Sketch 1".
- **Rearrange the list:** drag sketches and features up and down, rename them, and put them into folders.
- **Rearrange what is inside:** move shapes from one sketch to another, split a selection off into a new sketch, or
  merge sketches that lie on the same plane.
- **Move a whole sketch** to another plane, or to another place on its plane.
- Constraints and dimensions move along with their shapes. If one would be cut in two by a move or split, say which
  before doing it.
- What was built from a shape follows it into its new sketch.
- A feature cannot stand above the sketch it is made from. Dragging it there is refused, with the reason.
- Every rearrangement is one undo step.

### One environment, different tool sets

There are no separate 2D and 3D apps, modes or tabs to move work between. It is one workspace with one model, and only
the tools change with what you are doing:

- **Sketch tools:** line, circle, trim, constraints, dimensions. Shown while a sketch is open, looking straight at it.
- **Feature tools:** Extrude first, later revolve, fillet and so on. Shown when no sketch is open.
- **Drafting tools:** layers, hatches, blocks, text, layout sheets, for plain 2D drawings.
- **View and measure tools:** always there.

Rules:

- The tool set follows the work: opening a sketch brings the sketch tools, finishing it brings the feature tools. It can
  also be switched by hand.
- The rest stays put: same window, tab, side panels, selection, undo history, shortcuts, mouse controls, units and
  variables. Going from sketch to 3D turns the camera smoothly; nothing closes or reloads.
- The 3D model stays visible, faded, behind an open sketch, and its edges can be snapped to.
- One key can do different things in different tool sets (`B` is Block in 2D and isometric view in 3D). The Shortcuts
  panel has to show which.
- Opened STEP, Inventor and other 3D files use the same workspace, with the tools that make sense for them.

What it takes: 2D and 3D are two separate views in the code today (`Viewport.tsx` draws on a flat canvas,
`ModelViewport.tsx` uses three.js, and `App.tsx` shows one or the other), with their own mouse handling, selection and
measuring. They have to act as one. Sketch mode can keep the fast 2D canvas on top of the 3D view, as long as the user
cannot tell. Existing Sketch / Drafting mode in the status bar becomes part of this.

### Extrude, as in Onshape

- **Pick:** one or more closed regions of a sketch, or flat faces. Shapes inside shapes become holes.
- **Type:** solid, surface or thin wall.
- **Result:** New, Add, Remove, Intersect, with a choice of which parts are affected.
- **End:** Blind (a depth), Symmetric, Up to next, Up to face, Up to part, Up to vertex, Through all.
- **More:** flip direction, a second end in the other direction, start offset, draft angle.
- Depth takes numbers with units, variables and expressions.
- Live preview, with an arrow to drag for the depth.

First version: solid; New / Add / Remove; Blind, Symmetric and Through all; flip direction. The rest follows.

### Our own feature script

Like Onshape's FeatureScript in idea: a feature is a small program with a list of inputs, and its dialog is built from
that list. Built-in features use the same language as user ones, so Extrude is the first real test of it. A sketch of
how it could read (not final):

```
feature "Extrude" (
  profile: regions,
  result: choice(new, add, remove) = new,
  depth: length = 25 mm,
  flip: yesno = no
) {
  body = extrude(profile, direction: normal(profile), distance: depth, reversed: flip)
  combine(body, result)
}
```

- Our own name, wording and code. Similar ideas are fine; do not copy Onshape's code or documentation.
- Units are part of values, so 1 in + 5 mm works.
- The same inputs always give the same part.
- Scripts can come from other people: no access to files, the network or the app, and limits on time and memory.
- It has to fit the existing text form of drawings (`param`, `line`, `circle` ...), so the assistant and the command
  line tool can use it as well.

### Hard parts, to settle before building

1. **Remembering faces and edges.** A feature may refer to "this face", and faces change when an earlier sketch is
   edited. This needs a design from the first day, because saved files depend on it.
2. **One rule stays:** every change goes through a command, so undo, saving and the assistant keep working.
3. **File format:** drawings are saved as DXF, SVG or EPS today, and none of these can rebuild a feature list.
   Sketchor needs its own drawing file, `.sketchor`, in Open and Save; today such files only work for bringing in
   blocks and dimension styles. The full drawing as text already exists in the code (`SketchDocument.toJSON`, used for
   crash recovery), so this is mostly the open and save side. Saving to DXF, SVG or EPS must warn that the 3D features
   are left out. Parts are exported as STEP.
4. **What belongs to which sketch group:** a drawing also has layers, blocks, dimensions, hatches and layout sheets. Decide
   what each group has of its own, and what the whole file shares. Groups made with today's Group command are something
   else: those only select objects together.
5. **Speed:** rebuild only from the changed feature on, away from the main thread.

### Suggested order

1. Trial: a build of OpenCascade that can extrude and cut. Measure its size and speed. **Done:** 0.8 MB more to download, ordinary parts well under a second.
2. Extrude one drawing into one part, without a feature list: pick regions, give a depth, see the part, export STEP. **Done** (the Extrude button).
3. One workspace for 2D and 3D with switching tool sets, the `.sketchor` drawing file (**done**), the feature list with saving, undo and rebuilding (**done**), sketches on planes and one window (**done**).
4. The feature script, with Extrude rewritten in it. **Done** (built-in features only so far).
5. Sketches on faces, Add / Remove / Intersect, the other end types. **Done**, except draft, start offset, a second end, and choosing which parts are affected.
6. More features: revolve, fillet, chamfer, shell, hole, pattern, mirror. Then features written by users.

Build before or with step 3: free rotation, perspective off, the new view cube, and hide / unhide.

Decided: work starts in 2D, with no plane or orientation to choose; planes, extrudes and the orientation come later, in
any order. Every drawing can grow 3D features. There is no separate part file or part tab. It is one environment, and only
the tool sets change.

The design is in `docs/modelling-plan.md` (2027-01-01).

Decided: sketches are features in the list that behave like groups, and can be rearranged at any time.
