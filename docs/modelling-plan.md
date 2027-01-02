# 3D modelling: design (MD-02)

Written 2027-01-01, before any modelling code in the app. What the user wants is in `notes.md` ("3D modelling from
sketches"); this document settles how it is built. Steps MD-03 to MD-06 follow it.

Each decision is marked **settled** (the code may rely on it) or **proposed** (right as far as known, to be confirmed by
the step that builds it). Saved files depend on sections 1 to 4, so those change only with a new file version.

## In short

1. A face is remembered by **where it came from** (this extrude, this sketch line), never by a number. If it cannot be
   found again, the feature fails and says so. It never picks a neighbour.
2. A feature is a **record in a document table**, changed by the commands that exist today. The solid is never saved as
   the truth; it is worked out again from the records.
3. `.sketchor` is the JSON document that crash recovery already writes, with a header.
4. A sketch owns its shapes, constraints, dimensions and its plane. Layers, styles, variables and blocks belong to the file.
5. Rebuilding runs in a worker, which keeps the solid after every feature and starts again at the first one that changed.

## 1. Remembering faces and edges

**Settled.** Every face has one or more *origins*, which are text:

| Face | Origin |
|---|---|
| side of an extrude | `<feature>/side/<curve>` |
| its two ends | `<feature>/start`, `<feature>/end` |

- `<feature>` is the feature's id, not its name, so renaming changes nothing.
- `<curve>` is the id of the sketch entity. A polyline's segments are `<entity>.<n>`.
- Join, cut and intersect carry origins along: a face that is cut in two gives two faces with the same origin; two faces
  merged into one flat face give one face with both origins.

**Settled: how a saved reference is looked up.** A reference holds the origin plus a hint (a point on the face and its normal,
when it was picked).

1. Faces with that origin: none → the feature fails: "the face this was built on is gone". One → that is it.
2. Several (the face was split) → the one that contains the hint point, else the nearest, but only if it is clearly
   nearer than the next. Otherwise the feature fails and asks for the face to be picked again.

The hint only ever chooses between faces of the right origin. It never finds a face by position alone: that is how a hole
silently moves to another wall.

**Proposed: edges; built: vertices (MD-06, an extrude may end at a corner).** An edge is named by the two faces it separates, a vertex by the faces that meet in it. That
needs nothing new in the engine. Two edges between the same two faces are told apart by the hint. Needed first by
fillet (MD-06).

**Sketch entities must keep their ids.** An origin is only as steady as the id in it, so:

- Editing, moving and constraining a shape already keeps its id.
- Trim, split, fillet and "join" replace shapes today and give new ids. **Proposed, not built:** the largest remaining
  piece keeps the id. Until then, trimming a line that a face reference depends on makes that reference fail, visibly.
- Moving a shape to another sketch keeps its id, so what was built from it follows. This is what the notes ask for.

**Settled: which regions an extrude uses.** Not a region's number, which changes when a line is added. Either:

- `"all"`: every closed region with holes left open (shapes inside shapes, every second level filled). This is the default and
  survives any edit; or
- a list of regions, each saved as the set of curve ids around it plus a point inside. It is found again by the point when the
  region there still shares at least one curve with the saved set; else by the best-matching set of curves; else the feature
  fails.

## 2. Commands

**Settled.** Two new tables, `sketches` and `features`. Everything is done with `put-table-record`, `delete-table-record`
and `rename-table-record`, which already undo, redo, save and notify. New commands are macros over these in
`packages/core/src/modelling/ops.ts`, as `blocks/ops.ts` does it: `add-sketch`, `move-to-sketch`, `merge-sketches`,
`add-feature`, `update-feature`, `reorder-features`, `delete-feature`.

```ts
interface FeatureRecord extends TableRecord {
  name: string;            // the table key, and what the user sees ("Extrude 1")
  id: string;              // never changes, never reused: what origins are made of
  order: number;
  type: string;            // "extrude"
  inputs: Record<string, FeatureValue>;  // numbers, text, references; an expression is kept as its text
  suppressed?: boolean;
}
```

- The rollback bar and the folders are not features. The bar is view state, like the active layout tab: looking back must not
  make the file "changed".
- The kernel's result (solid, triangles, error text) is **never** in a command or in the document. Undo restores records; the
  rebuild follows.
- Variables are used by inputs as expressions, so the table registers a rewriter in `paramRename.ts`.
- The assistant gets features the same way as shapes: by commands, shown as a proposal. The sketch text grows a `feature` block
  later; the command line program and the assistant do not see features yet.

## 3. The `.sketchor` file

**Settled.**

```json
{ "format": "sketchor", "app": "0.47.0", "version": 4, "entities": [], "groups": [], "constraints": [], "tables": {}, "settings": {} }
```

- It is `SketchDocument.toJSON()` with `format` and `app` in front. `fromJSON` reads versions 1 to 3 already; files without the
  header (crash recovery, block files) keep opening.
- **Version 4 only when it is needed:** a file with no features and one sketch is written as version 3, so older Sketchor opens it.
- A file from a newer version opens with a warning and its unknown tables kept, as now. A feature type this build does not know is
  shown in the list as "not supported", and nothing after it is rebuilt: a half-right part is worse than none.
- No solid inside at first: it can always be rebuilt. Saving the last result for quick opening and thumbnails is a later addition, and
  then the file becomes a zip with this JSON in it.
- Text in, text out: the file is indented JSON with entities in document order, so two versions can be compared.

**Saving a drawing with features as DXF, SVG or EPS** writes the sketches and warns that the 3D features are left out, naming
`.sketchor`. The DXF keeps the records in its Sketchor data as it does for constraints (`sketchorData.ts`), but that
is a safety net, not the promise.

## 4. What belongs to a sketch

**Settled.**

| A sketch has its own | The whole file shares |
|---|---|
| shapes, hatches, text, pictures | layers, linetypes, colours |
| constraints and dimensions between its shapes | dimension and text styles |
| groups made with the Group command | blocks (the definitions) |
| its plane, and its place on it | variables, units, settings |
| | layout sheets |

- An entity names its sketch in a new field `sketch`, as it names its layout in `space`. **Absent means the first sketch, on the XY
  plane.** So every drawing that exists today is already a valid model with one sketch, and nothing is converted on opening.
- The coordinates of an entity are those of its sketch's plane. Moving a sketch to another plane changes one record and no entity.
- A constraint or dimension may only join shapes of one sketch. A move or split that would cut one in two is refused with the list of
  what would be lost, and the user may confirm.
- Layers are independent of sketches: hiding a layer hides its shapes in every sketch.
- 2D exports write one sketch: the open one, else the first. Layout viewports show one sketch or the model; that choice is in
  MD-04.

**Planes.** A plane is an origin, an x direction and a normal. A sketch's plane is either one of the three main planes, one of
those with an offset and turns, or a face reference (section 1) and then follows the face. The x direction of a sketch on a face
is the model's X laid on the plane when the face looks mostly up or down; on walls it runs level, so that y points up. It is *not* the longest edge: the longest edge changes when the
part is edited, and the sketch would spin.

## 5. Rebuild speed

**Settled.**

- A modelling worker of its own, not one of the import pool: it has to stay alive, because the solids live inside it.
- Each feature gets a key: a hash of its inputs (after variables are worked out), the geometry of the sketch regions it uses, and the key
  of the feature before it. Same key → the kept solid is used. So an edit rebuilds from the changed feature on, and undo is
  usually instant.
- Only the newest request counts. A rebuild that is overtaken stops before its next feature (one kernel call cannot be interrupted).
- While a depth is being dragged, the preview is a plain prism drawn by the viewer without the engine; the solid is built when the
  mouse is let go.
- The engine can run out of memory or crash. Then the worker is started again, the model is rebuilt once, and if it
  fails again the feature being built is marked as failed.

**Triangles** are made only for what is shown, through the same `buildModel` as opened files, so picking, measuring, hiding and "To 2D"
work on a modelled part from the start.

## 6. The engine (MD-01)

OpenCascade 7.6.1, the build that reads STEP files today, with our own small layer on top
(`native/occt-import-js-build/modeller/js-modeller.cpp`): extrude, join / cut / intersect, describe, triangles, STEP. Solids stay
inside under a number.

Measured 2027-01-01 on a 4-core PC:

| | Before | With modelling |
|---|---|---|
| Module, as a file | 11.95 MB | 14.5 MB |
| Module, as downloaded (gzip) | 3.9 MB | 4.7 MB |
| Opening 16 STEP, IGES and BREP files | 11 s | the same time, and exactly the same result |

| Square plate with | 1 hole | 100 holes | 400 holes |
|---|---|---|---|
| Find the profile | 10 ms | 0.3 s | 0.5 s |
| Extrude | 40 ms | 30 ms | 70 ms |
| Cut a slot through it | 0.2 s | 0.3 s | 0.6 s |
| Triangles | 40 ms | 0.6 s | 4 s |
| STEP text | 0.1 s | 0.2 s | 0.7 s |

So one module does both jobs: a second one would cost a second download for 0.8 MB saved. Ordinary parts rebuild in well under a second.
One flat face with hundreds of holes is the slow case, and it is the triangles that take the time, not the solid; while something
is being dragged the preview should therefore use coarse triangles or only the changed body.

## 7. One workspace (MD-04)

**Built**, except the single selection store: entities and picked faces still have a store each.

- One component owns the window; `Viewport` (flat canvas) and `ModelViewport` (three.js) become its two layers instead of
  alternatives. With a sketch open, the 2D canvas lies over the 3D view, which is turned square to the sketch and faded. Zoom and
  pan drive both from one view state.
- A tab with no features and one sketch never loads three.js or the engine. A plain drawing must open as fast as today.
- The feature list appears with the first extrude or the first change of plane.
- Selection becomes one store with entries of two kinds (entity, or face / edge / vertex of the model).

This is the largest and riskiest step: both views have their own mouse handling, selection and measuring. Its parts, each of which
leaves a working app:

| Step | Gives |
|---|---|
| MD-04a | `.sketchor` in Open and Save, with today's drawings (built 2027-01-01) |
| MD-04b | `sketches` / `features` tables, their commands, rebuild worker, feature list beside a 3D view of the drawing (built 2027-01-01) |
| MD-04c | sketches on other planes, moving shapes between sketches (built 2027-01-01) |
| MD-04d | the two views as layers, tool sets that follow the work (built 2027-01-01) |

**As built in MD-04b.**

- A sketch is every model-space shape that names it, hidden and locked layers included, so that hiding a layer does not change the part.
- An input's expression is stored as `{ "expr": "h * 2" }`, so that a renamed variable is found in features of any type. An input
  this build does not know makes the feature "not supported", as an unknown type does: building without it would give another part.
- Chosen regions are stored by their curves and a point inside. A region is found again by the point if it still shares a curve with what was
  chosen, else by the one best match of curves; else the feature fails and asks for a new choice.
- A failed feature is left out and the rest is built; only an unsupported one stops the list.
- The worker keeps the solid after each feature, by a key made of everything that went into it, so an edit builds from the changed
  feature on, and undo and the rollback bar build nothing. An engine that stops is started again; a feature that stops it twice is marked as failed.
- The 3D view keeps its camera through rebuilds and drops its selection.
- Folders in the list are not built.

**As built in MD-04c and MD-04d.**

- The open sketch is view state (`SketchDocument.openSketch`), not saved and not a command. New shapes get its id; selection, snapping,
  drawing and the flat exports see only its shapes.
- `PartStage` draws the part below, `Viewport`'s canvas lies over it. With a sketch open the canvas leads and the camera follows
  (`cameraLink.ts`); otherwise the canvas is away and the 3D view has the mouse. Edges of the part that lie in the sketch plane, and
  corners seen from it, can be snapped to, but nothing drawn from them follows the part later.
- While a feature or a sketch's plane is changed, the part is rolled back to just above it.

## 8. Feature script (MD-05)

**Built (2027-01-01)** for the features Sketchor comes with. `script.ts` is the language, `library.ts` holds Extrude in it.

- A record names the feature type and its inputs, never code. So a script may be rewritten as long as the same inputs give the same part:
  a new input needs a default that means "as before", and a default is never changed. An input or choice this version does not know
  makes the feature "not supported", which stops the build.
- A script declares its inputs (`regions choice length angle number yesno face corner`, a default, and `when` they matter) and a body.
  The dialog is made from the inputs; one that does not matter is not saved.
- It runs in the modelling worker in our own interpreter with a step budget and a depth limit, never as JavaScript. It reaches
  the engine only through the functions `solids.ts` gives it: `sketches extrude reach distance upto join combine`.
- Features written by users, and a place to edit them, are not built.

**Results and ends (MD-06).** `result`: add (default), remove, intersect, new. `end`: blind (default), all, next, face, part, corner. Saved
only when not the default. Not built: draft, start offset, a second end, thin and surface results, choosing which parts are changed.
A remove that touches nothing gives no warning.

## 9. MD-03: the first visible step

Extrude one drawing into one part. No feature list, nothing saved with the drawing yet.

- "Extrude" in a drawing takes the selected shapes, or the whole drawing. A small window shows the closed regions; a click turns one on or
  off. Holes are left open to begin with.
- Depth (numbers, units, variables), symmetric, flip.
- The part opens as a 3D tab with everything the viewer can do, and can be saved as STEP.
- The code that finds regions and names their curves (`packages/core/src/modelling/profile.ts`) is the final one, as are
  the engine calls. The separate tab is gone since MD-04b; the window stays until regions are picked in the drawing itself (MD-04d).

## Not planned here

Assemblies, sheet metal, surfacing, threads, rendering. Reading another program's feature history.
