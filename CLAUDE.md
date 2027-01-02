# CLAUDE.md

Sketchor — parametric 2D CAD sketcher. Web-first (React + Vite + Canvas2D),
desktop via Tauri 2, designed for AI integration. `README.md` is thorough — read
it for features, file formats, controls, and the roadmap. This file captures what
isn't obvious from the README: how things are wired and how to build/run them.

## Repo layout (npm workspaces)

```
packages/core        framework-free document model, command bus, DXF/SVG/DWG IO, geometry analysis (pure TS)
apps/web             React UI + custom Canvas2D viewport
apps/web/src/model3d STEP/IGES viewer: OpenCascade wasm in a worker pool, three.js, IndexedDB cache
packages/cli         `sketchor` headless CLI over core (scripts, sketch code, convert, inspect); see its README
packages/embed       <sketchor-view> embed (E-xx) + the shared pure 3D renderer in src/three/
apps/site            sketchor.sergioalexo.com (Next.js, not a workspace): landing page + web app at /app + embed at /embed; see its README
apps/web/src-tauri   Tauri 2 desktop shell (Rust); same UI as a native app
native/dxf-parse     dependency-free Rust DXF parser + fit-to-box projection (shared)
native/step-wire     dependency-free STEP wireframe extractor (B-rep edges + assembly transforms, no kernel)
native/dxf-thumbnailer   Windows Explorer thumbnail COM shell extension for DXF + STEP/IGES (Rust)
native/dxf-quicklook     macOS Finder Quick Look thumbnail extension (.appex; Rust FFI + Swift)
```

## The one architectural rule

The document is **only ever mutated through serializable `Command` values**
(`add-entity`, `move-entities`, `add-constraint`, `batch`, …). `CommandBus`
(`packages/core/src/commands.ts`) applies them, derives inverses for undo/redo,
and notifies subscribers. Tools, the future constraint solver, and the future AI
assistant are all just command producers — none get privileged access. Anything
that changes the drawing must go through a Command.

AI-facing surface: the two-way sketch text (`packages/core/src/sketchtext.ts`),
reachable at runtime as `window.sketchor.toCode()` / `applyCode(text)`.
Named parameters are `param name = expression` lines
(`sketchParams.ts`; code with no `param` line leaves them alone);
`constraint`/`dim` keywords are still reserved.

## Assistant (`packages/core/src/assistant/`, `apps/web/src/assistant/`)

The model's tools (`tools.ts`) act on a scratch copy; the outcome is one `Proposal` (`proposal.ts`), always rebuilt by
replaying *all* its commands as one batch, so preview and Accept solve alike. `acceptProposal` replays it on the current
document and refuses unless the diff equals the previewed one. A scratch `CommandBus` claims the active block/dim/linetype
slots: wrap such work in `withActiveDocument`. No tool may reach outside the document, and a `dataUrl` from the model is
refused (the canvas would fetch it). Wire history is append-only (the API binds thinking blocks to it); a turn that does not
finish is rolled back whole (`turn.ts`, `conversations.ts`). The API key lives only in `apiKey.ts` (closure, optionally
localStorage): never put it in a store, IndexedDB (plugin workers share the origin), an error or metrics.

## Entity kinds (`packages/core/src/kinds/`)

Every entity `type` is one registered `EntityKind` (Z-01). Generic code — bounds,
selection, hit testing, snapping, grips, drawing, SVG/PDF/DXF-R12 export — asks
the registry, and a kind needs only `tessellate` to work everywhere
approximately; `bounds`/`transform`/`path`/`snaps`/`hitDistance`/`grips` make it
exact. The seven built-ins live in `kinds/builtin.ts`. **Adding a type: follow
`docs/new-entity-checklist.md`.**

## Dimensions and text styles (`packages/core/src/dimensions/`, plan §7)

`DimensionEntity` (9 kinds) stores `defPoints` (always valid) plus optional
associative `refs`/`target`/`targets`; `dimensions/layout.ts` is the one pure
layout (strokes, filled arrow polygons, centred text) that the canvas draws and
`explode.ts` turns into ordinary lines/polylines/TEXT for every writer without
a DIMENSION record (R12/2018 DXF, SVG, PDF, EPS). Registry methods only see the
entity, so references resolve against the *active document*
(`dimensions/context.ts`, set by `CommandBus` next to `setActiveBlocks`; bare
documents use `withDimHost`); placed block copies drop `refs` (ids are
definition-local) and block-definition dimensions export through
`styleOnlyHost`. Styles: `DimStyle` in the `dimStyles` table (ISO-25/ANSI/GOST
presets in `style.ts`); text styles (`textStyle.ts`, `textStyles` table) give
`TextEntity` `style/halign/valign/widthFactor/oblique`, and the DXF STYLE table
round-trips. New entity fields that sketch code cannot express must be carried
in `diffToCommands`. Dimension *creation* is pure too (`dimensions/build.ts`:
smart-DIM classification, baseline/continue, QDIM); `tools/dimTools.ts` only
collects picks (tool `dim` = smart DIM; DLI/DAL/DAN/DRA/DDI/DAR/DOR/DJO/DBA/DCO/QDIM
on the command line). D-10: DXF writes real DIMENSION + `*D` block + DIMSTYLE (`dxfDim.ts`, `dxfVars.ts`), exact data in the SKETCHOR record. D-03: `DimStyle` is the full DIMVAR set (`style.ts`; the manager form is data in `styleFields.ts`, edits go through `styleOps.ts` + `put-table-record`; `dimstyle`/`ddim` opens `dimstyles/DimStyleManager.tsx`); child styles via `dimStyleOf(rec, overrides, kind)`.
D-07: centre marks/centrelines are `DimensionEntity` kinds `centermark` (target circle/arc) and `centerline` (refs to two lines' ends) - no new entity type; both have no DIMENSION record, so DXF writes them exploded (CENTER linetype). D-09: `dimensions/edit.ts` holds the pure edits (reset/move text + leader, flip arrows, oblique ext lines, DIMSPACE, restyle, reassociate) returning replacement dimensions; `updateCommands` makes them one undo step, `tools/dimEditCommands.ts` binds them to the command line (`dimreset dimleader dimflip dimspace dimoblique dimupdate dimreassoc`). Fields `textLeader/flipArrows/oblique` ride the SKETCHOR dims record and `diffToCommands`.
D-05: leaders, multileaders and balloons are `DimensionEntity` kind `leader` (`defPoints` = tip, bends, attach point; `branches`, `balloon`, `landing`, `leaderSpline`; content in `textOverride`); `dimensions/leader.ts` is the pure layout, `leaderOps.ts` the pure build/edit, tools in `tools/leaderTool.ts` (`leader`, `balloon`, `leaderadd`; `leaderremove/leaderalign/leadercollect` act on the selection). D-10: AC1032 writes a plain leader as LEADER + associated MTEXT and branches/balloons as MULTILEADER + MLEADERSTYLE (`dimensions/dxfLeader.ts`); the reader folds a LEADER's annotation (group 340) into the leader.

D-06: GD&T feature control frames are `DimensionEntity` kind `tolerance` (`defPoints[0]` = left edge of the first row, `angle`, content in `textOverride` as `position|Ø0.5(M)|A|B` rows); `dimensions/gdt.ts` is the pure parse/layout (strokes only)/DXF-string code, AC1032 writes a real TOLERANCE, tool `tolerance` (`tol`/`gdt`) takes the typed content.

Lay dimensions out through `layoutOf`, never bare `layoutDimension`: `dimensions/resolve.ts` (`layoutInStyle`, `drawnDimStyle`) looks up the style's text style and arrow block. `dimTextAt(layout)` is where the text sits (`text.at` is only the upper row of a stack). `arrowBlock.ts`: tip at the base point, body towards -X, one unit = the arrow size, the same numbers in any DXF unit. `styleFile.ts` imports styles with their text styles and arrow blocks.

**Variables:** a new place that stores an expression must register a rewriter in `paramRename.ts` (constraints: `registerConstraintRefRewriter`), or renaming a variable freezes it. Numeric UI fields go through `typedNumber`.

## Draw order (`drawOrder.ts`, H-08)

Every entity may carry `drawOrder` (absent = 0, lower paints first, ties in document order). Anything new that
paints or writes a list of entities must sort it with `inDrawOrder` (or group with `layerRuns` when it groups by
layer), and anything picking at a point should prefer the higher one.

## Drawing big drawings fast (`packages/core/src/render2d/`)

`displayListOf(doc, space, anno)` (order, colours, linetypes, bounds, a block instance's plain parts) is rebuilt only when `doc.revision` changes; a
new thing that affects how an entity looks must bump the revision or be read per frame. `StrokeBatcher` shares one path between
entities that look alike without changing what paints over what (`PaintGrid`); anything that is not a plain stroke goes through
`other(bounds, draw)`. The opt-in "GPU drawing (experimental)" (`apps/web/src/viewport/gpu/`, off by default, switch in the Settings panel)
draws `strokeBuffers.ts` data with WebGPU in stages between which the canvas draws its entities; the layer is copied into the one 2D
canvas, so `render()` stays the interface, and any failure falls back to the canvas. `STROKE_WORDS`/flags are mirrored in `strokes.wgsl.ts`.
Change how strokes look in both. Measure with `apps/web/bench-render.html` (never `getImageData` the measured canvas: Chromium moves it to the CPU).

## MTEXT (`packages/core/src/mtext/`, plan D-04)

`MTextEntity.text` holds the MTEXT inline codes verbatim; `parse.ts` (`parseMtext`/`serializeMtext`, never throws) is the grammar, `layout.ts` (`layoutMText`) the one pure word-wrap layout (text measured by `setMTextMetrics`, default = stroke-font estimate) that the canvas draws and `explode.ts` turns into TEXT runs + rules + solid HATCH background. `explodeDimensions` also explodes MTEXT, which is how R12 DXF, SVG, PDF and EPS show it; AC1032 writes a real MTEXT (`dxfw/entities.ts`). The web editor (`apps/web/src/mtext/`) is a contentEditable bridged by `domCodec.ts` - the DOM is a view of the codes, never the source of truth.

`layoutMText().runs` are estimated word positions for exporters; canvases draw `.segments` through `flowSegment` (`mtext/flow.ts`), which follows the real font. Paragraph properties are `MParagraph.props`; columns are `MTextEntity.columns` (`mtext/dxfColumns.ts`).

## Transparency (`transparency.ts`, SV-03)

`transparency` (absent or 0 = opaque, 1 = invisible, -1 = BYBLOCK). Anything deriving an entity copies it, as it does `linetypeScale`; transparent entities are not `isPlainStroke`; a hatch applies its own. `dxfLosses.ts` finds what an import would drop silently; a new `dxf.ts` warning needs its message in all three languages.

## Hatching (`packages/core/src/hatch/`, plan §6)

`HatchEntity {loops, paint, style}`: loops are chains of exact edges
(line/arc/ellipse/spline, tessellated through the kind registry by
`loops.ts`); `paint` is `pattern | solid | gradient` — named `paint`, not
`fill`, because generic code reads `entity.fill` as a colour string. A pattern
is a list of `.pat`-style line families (`pat.ts` parse/write); `fillLines.ts`
(`hatchFill`) clips them to the loops under the island style with dash phase
anchored to the family origin, and returns a density-guard result
(`truncated`/`inkPerArea`) instead of strokes when a region would need more than
200k — the renderer then draws a tint (`viewport/hatchRender.ts`). The canvas asks `hatchFillForDisplay`, which hands fills estimated over 20k strokes to `viewport/hatchFill.worker.ts` (installed by `hatchOffload.ts`) and draws the tint until they land. The built-in
library (`hatch/library/*.ts`, 70 patterns) is authored clean-room through the
`fam()`/`dots()` DSL — never paste acad.pat/LibreCAD pattern numbers (licence,
plan §0.9). `boundary.ts` (`detectBoundary`, `boundaryFromObjects`) finds the
region under a click with a planar-graph face search and returns loops with
exact edges; the Hatch tool (`tools/hatchTool.ts`, key H, panel
`fill/HatchPanel.tsx`) is its only caller. Sketch code: `hatch H1 pattern
ANSI31 scale 1 angle 0 boundary (x, y) … | …` (`loops N` for curved boundaries).

## Blocks (`packages/core/src/blocks/`, plan §5)

A `BlockDefinition` is a record of the `blocks` table (`types.ts`: base point,
local `entities`, `attributeDefs`, `explodable`, …); an `InsertEntity` names it
and carries `insert/scale{x,y}/rotation/attributes/array`. `evaluate.ts`
(`evaluateInsert`) is the one place a placement is computed — translate ·
rotate · scale · translate(-base), arrays along the rotated axes, nested inserts
cycle-/depth-guarded, layer "0"/BYBLOCK inherited from the insert. **Registry
methods only receive the entity**, so `kinds/insert.ts` resolves the block table
from the *active document* (`context.ts`: `CommandBus` sets it on construct,
execute, undo and redo; code on a bare `SketchDocument` wraps calls in
`withBlocks(doc, fn)`) — a test that builds an insert without a bus must do the
same or it evaluates to a marker cross. Editing a definition (`update-block`)
changes `tablesRevision`, which invalidates every cached evaluation, so all
instances update live. The block commands (`define-block`, `update-block`,
`rename-block`, `delete-block`, `explode-insert`) are macros in `ops.ts` that
expand into table/entity commands. Writers take the definitions as an option
(`entitiesToDxf2018({blocks})`, `entitiesToDxf(..., blocks)`, SVG
`{blocks}` → `<symbol>`/`<use>`); `io/drawingFile.ts serialize()` keeps blocks for DXF 2018, plain SVG and "DXF R12 (keep blocks)" (`dxf-r12-blocks`); print renders them as SVG `<use>`; plain R12, laser SVG and EPS pass entities through `flattenInserts` on purpose. `parseDxf` keeps BLOCKS/INSERT by default
(`{blocks:"explode"}` for callers with no block host: thumbnails, overlays);
a unit rescale must use `scaleEntityKeepingInserts` + `scaleBlockDefinition`,
never `transformed` on an insert (its scale is a ratio). Any new field that names a
block must register a `registerEntityRefRewriter("blocks", …)`.

**Block editor (B-04):** editing a definition opens a `DocSession` with
`blockEdit` set (tab "Block: NAME") whose document is `blockEditDocument()` — the
local entities plus the drawing's other tables. Every change on its bus is
mirrored straight into the parent's definition *without history*
(`liveSyncBlock`, `CommandBus.notify()`), so instances are live; Save restores
the old body then runs one `update-block`, Discard/closing restores it. Code that
treats "a tab" as a file (save, `isSessionBlank`) must respect `session.blockEdit`. Opened from an instance (double-click), the session also carries `contextInsert`: `blockEditBackdrop()` (core `inPlaceBackdrop`) maps the rest of the drawing through the inverse placement and `render` draws it faded behind the definition (REFEDIT view; toggle in `BlockEditBar`).

**Dynamic blocks (Phase 6, B-20..B-25):** `BlockDefinition.dynamic` holds a `DynamicSpec` (`blocks/dynamic.ts`: params linear/polar/xy/rotation/flip/visibility/lookup/`dimension`, ordered actions move/stretch/polar-stretch/scale/rotate/flip/array/lookup, visibility states, lookup tables); an insert stores only `params` (values). `evaluateDynamic(def, values)` is pure and memoised per definition record; `evaluate.ts expandBody` runs it so placement/arrays/nesting need no special case. The parametric route is a `dimension` param = a named handle on a distance/radius/angle constraint (stored or derived from a driving dimension), solved before the actions. Instance UX: `paramGrips`/`applyParamGrip` (insert kind adds `param` grips, values snap to the value set), `paramFields`/`withParamValue` feed the Properties "Custom" section. Authoring: pure edits in `blocks/authoring.ts`, UI `blocks/DynamicPanel.tsx` (session field `blockEdit.dynamic`, mirrored live like attribute defs). Export (`blocks/dynamicExport.ts`, shared by AC1032, R12 and SVG): base def as a normal block, one anonymous `*U<n>` per distinct non-default state, INSERT XDATA `block=`/`params=` so the AC1032 reader maps it back to a live instance (spec rides the SKETCHOR record). Fixtures for tests: `dynamicFixtures.ts`. B-23: `blocks/shippedLibrary.ts` is the shipped block set (dynamic, lookup-driven families; Block library panel source "Sketchor library"). B-24: `contributes.blocks` = data-only block packs (`plugin/blockBundle.ts`, installed via `blocks/packStore.ts`, listed under "Sketchor library"). B-26 import (`blocks/dynamicImport.ts`, glue in `dxf.ts`): AutoCAD BLOCK*PARAMETER/BLOCK*ACTION objects behind the base block record's `ACAD_ENHANCEDBLOCK` map to a spec; an INSERT of a `*U` state becomes a live instance only when its XDATA names the base block and values, else it stays a static expansion + warning.

## Paper space (`packages/core/src/layouts/`, plan §10 L-xx)

A layout is a `layouts` table record (`LayoutRecord`: paper size/orientation/units, margins, plot settings); an entity is on a sheet when its `space` field names it (absent = model space; read it with `spaceOf`, never `e.space` on the union). Commands `add-layout / rename-layout / delete-layout / reorder-layouts / move-to-space` are macros in `layouts/ops.ts`. `CommandBus.activeSpace` stamps every new `add-entity` that names no space, so tools and plugins draw on whichever sheet is showing; paste drops the copied `space` for the same reason. Model-space exports (`modelEntities`) skip paper entities. UI state (which tab, which viewport is entered) is `apps/web/src/layouts/layoutState.ts` - not saved, not a command; `inActiveSpace` filters selection, snapping and rendering. `ViewportEntity` (L-03: window centre/size in paper mm, `viewCenter` + `scale` = paper per model unit, optional `clip` polygon, `frozenLayers`, `locked`, `twist`) draws the model clipped through `viewportScreenView` (`viewport/sheetRender.ts`); `View.rot` is the twist (L-07). `worldToScreen`/`screenToWorld` handle it; code that draws more than points must go through `turnCanvas` (`drawEntity` and `withPass` do), culling uses `viewportModelWindow`, and `viewTurnedTo` restores the turn after a fit. MSPACE keeps `viewRef` = the entered viewport's model view and the sheet fixed at `paperViewRef`; `syncMspace` turns any zoom/pan into the viewport's own scale/centre (debounced `update-entity`). L-04: title-block fields are `blocks/fields.ts` expansions; an insert with a `space` is evaluated under `layoutFieldContext` (`layouts/fields.ts`: sheet = layout index, scale = viewport under the insert, `{{param:NAME}}`, sheet-set attributes from `settings.sheetSet` + the layout record's `attributes`), and `planTitleBlock` / `planSheetSet` (`layouts/titleBlock.ts`) are the pure edits behind the layout bar's "Title block" and "Sheets..." buttons. DXF: AC1032 writes paper space in plot units (`paperScale`: inches for inch/foot drawings, else mm) and model space in file units, so a paper insert's scale carries the ratio; the reader mirrors it. L-08: `planLayoutFromModel` (`layouts/fromModel.ts`) builds layout + title block + framed viewport as one batch (web: `LayoutWizard.tsx`, "From model..."). L-09: `contributes.layoutTemplates` = data-only `.dxf`/`.sketchor` sheets (`plugin/layoutTemplateBundle.ts`, host API 0.12.0, installed via `layouts/templateStore.ts`); `planFromTemplate` adds their layouts + paper entities (fresh ids) + missing blocks and refits viewports to the drawing.

## Annotative scaling (`packages/core/src/annotative/`, plan D-08 / L-05)

`annotative` + `annoScales` (names; absent = every scale) on text, mtext, hatch, insert and dimension (leaders/centre marks are dimensions) store the *paper* size. `annotatedFor(entity, scaleName, {allVisible})` is the one place that turns that into what is drawn at a scale (text/mtext height, hatch pattern scale, insert scale, dimension `scale` x model-per-paper factor) or `null` = hidden; the canvas (`renderer.ts`: model space at `settings.annotationScale`, each viewport at `viewportAnnotationScale(vp)` = its explicit `annotationScale` else its own ratio), the layout PDF (`layouts/plot.ts`) and print all call it, so a new renderer must too. Picking, snapping, grips and zoom measure the drawn size too (`annotationViewOf`/`shownIn`; web `shownEntity`/`selectableShapes` - never write those copies back, a grip edit returns through `fromAnnotated`); SVG and EPS export it. `annoAllVisible` (ANNOALLVISIBLE): absent = shown in model space, hidden in viewports. `annoOffsets` (per-scale position overrides) are applied in `annotatedFor` and undone in `fromAnnotated`, like the size. DXF keeps flags + scales in the SKETCHOR record (`annotative`, `annotation`), not AutoCAD object-context data.

## Document tables and settings (`packages/core/src/tables.ts`)

`SketchDocument` also holds named **tables** (`layers`, `blocks`, `dimStyles`,
`textStyles`, `linetypes`, `hatchPatterns`, `layouts`, `params`) and
**settings** (`$INSUNITS`, current styles, `LTSCALE`, annotation scale) — all
changed only by `put-table-record` / `delete-table-record` /
`rename-table-record` / `set-settings`. An entity refers to a record by name;
`rename-table-record` rewrites every reference in one undo step through the
rewriters a feature registers (`registerEntityRefRewriter` — a new entity field
that names a table record must register one). The format is **v3**
(`toJSON`/`fromJSON`; v1/v2 load unchanged; unknown tables are kept). Layers
live in the `layers` table: the store's `layers` array is a projection
(`layerList(doc)`) refreshed after every command, so layer toggles are undoable
and saved with the drawing.

## `.sketchor` files (`packages/core/src/sketchorFile.ts`, MD-04a)

The whole document as JSON with a small header. Anything stored in the document is saved without extra work, so a new field needs no
writer, but the reader treats the file as untrusted: unknown or unmeasurable shapes are dropped with a note, and a picture must
be a `data:` URL. Opening replaces the tab's document (`adoptDocument` in `store.ts`), it does not add entities one by one.

## DXF writers

Two, on purpose. `dxfExport.ts` writes R12 (AC1009) — flat geometry, no
handles, what CAM/laser shops want. `dxfw/` (X-01) writes AC1032 ("DXF
2018") — handles + owner pointers on every record, the TABLES/BLOCKS/OBJECTS
skeleton modern CAD expects, and `SKETCHOR` XDATA carrying each entity's
sketch-code name, so a file this writer wrote round-trips names through
Sketchor's own parser (`dxf.ts`'s `sketchorXdataName`) where R12 export
never could. `apps/web/src/io/drawingFile.ts` picks AC1032 for a new save
and R12 only for a tab that was *opened* from an R12/earlier file (or an
explicit "Save As DXF R12"), tracked per-session in `dxfSourceVersions`.
`tools/dxf-audit/` runs the AC1032 writer's output through ezdxf's auditor
(`npm run dxf:audit`) — a local/manual check, not wired into CI;
`npm run dxf:scorecard` writes a drawing corpus, audits it and re-imports it
(`docs/dxf-fidelity-scorecard.md`).

**Sketchor-only data (X-05/X-08/X-09, `sketchorData.ts`, `foreign.ts`).**
Per entity, `1001 SKETCHOR` XDATA carries name (untagged first string),
`id=`, `fill=`, `construction=1`; ids are restored on import (duplicates get
fresh ids; add-imports re-id collisions and drop id-keyed extras). Per
document, one `SKETCHOR_DATA` XRECORD in the root dictionary holds JSON
(groups, constraints, `params`, per-block extras). Groups are also real DXF
`GROUP` objects (members carry the `ACAD_REACTORS` back-reference). A new
field that a DXF cannot express must join one of these carriers, with a
round-trip test in `dxfw/sketchorRoundTrip.test.ts`. Unmodelled ENTITIES
records land in the `foreign` table and are re-emitted by the AC1032 writer
(only when the output unit equals the source's). Binary DXF is converted to
ASCII text in `dxfBinary.ts` before parsing.

**Handles that point at other records.** `dxfw/index.ts` writes `handleRef(...)` placeholders where a record names one
that has no handle yet (hatch 330 sources, SORTENTSTABLE rows) and `resolve` fills them last; `dxfw/golden.test.ts` fails
on a duplicate handle or a pointer to nothing. Any new entity field holding another entity's id must join
`rewireReferences` (`clipboard.ts`), or a copy stays tied to the original. A leader's `contentInsert` is the insert it
shows: both are written as one MULTILEADER with block content and read back as two entities. Colour `BYBLOCK` is legal
only inside a block definition: draw with `ownColor`/`resolveColor`, never `e.color` alone. Colour-book names (group 430)
are `settings.colorNames`, keyed by hex. `ViewportEntity.twist` is kept for the file and warned about, never drawn.
Tables stay a block (no ACAD_TABLE is written): ezdxf's auditor accepts even a nonsense record, so nothing here can vouch
for one.

## Saving

A save target is bound to one file load of a tab (`DocSession.loads`), not to the tab. Desktop writes go through
`src-tauri/src/save_file.rs` (temporary file, then swap). `print/printHtml.ts`: a print body holding the
`PDF_FRAME_ID` iframe prints that PDF, not the page.

## GPU strokes (opt-in, `render2d/stroke*.ts`, `viewport/gpu/`)

`updateStrokeBuffers(prev, list, opts)` shares untouched blocks and must equal `buildStrokeBuffers`
(`strokeUpdate.test.ts`); a block's `geo` is immutable, and `strokeMemory.ts` places blocks in GPU buffers. Display
lists are compared by entity identity, so never mutate an entity; `lineage` marks lists of one document and space.
Flags and record layout in `strokeWriter.ts` are mirrored in `gpu/strokes.wgsl.ts`: change both. `hatchStrokes.ts`
decides which hatches the GPU draws. Bench: `bench-render.html?gpu=1&edit=move|recolor|append|delete`,
`kinds=hatched`; `?look=1&gpu=1` compares the two pictures.

## Theming

`packages/core/src/theme.ts`'s `ThemeTokens` (`ui`/`canvas`/`model3d`/`code`)
is the one place colour is defined; `DEFAULT_DARK` is byte-identical to what
used to be hard-coded three separate times (`styles.css`'s `:root`,
`viewport/renderer.ts`'s `COLORS`, `model3d/modelScene.ts`'s
`STAGE_BACKGROUND`/`EDGE_COLOR`/`SELECT_COLOR`). `apps/web/src/theme/themeStore.ts`
(zustand, Dark/Light/System, `localStorage` `sketchor.theme.v1`) resolves a
mode and pushes it to all three: CSS custom properties on `:root`, the
renderer's mutable `COLORS` via `setCanvasTheme`, and the 3D viewer's mutable
colour exports via `setModel3dTheme` (lazy-imported so three.js doesn't load
until something actually sets a theme touching it). A part's own 3D colour
is baked into its mesh at import time and isn't re-themed — `model3d` tokens
are deliberately identical in both themes. `Viewport.tsx`'s and
`ModelViewport.tsx`'s redraw effects both depend on the resolved theme so a
switch repaints immediately.

**`sketchor://theme?theme=<id | https URL>`** (TH-05) is the desktop twin of `/app?theme=`. The scheme is declared only in
`tauri.windows.conf.json` (`plugins.deep-link`): the bundler writes and removes the registry keys, there is no deep-link
plugin, and the link arrives in argv (`launch_request` in `lib.rs`, also for a second launch). A command line that holds a
link never opens a file. `theme/themeLink.ts` holds the rules: the user confirms before the switch, the download and the install.

## Linetypes, lineweight and construction (Z-04)

`dashed: boolean` is gone — split into `linetype?: string` (a name into
`packages/core/src/linetypes.ts`'s nine built-ins: CONTINUOUS, DASHED,
HIDDEN, CENTER, PHANTOM, DOT, DASHDOT, BORDER, DIVIDE, authored clean-room
from ISO 128; a custom name is a record of the `linetypes` table (`.lin`
import via `parseLin`, or a DXF LTYPE record) that `builtinLinetype` resolves
through the active document - `setActiveLinetypes`, set by `CommandBus` like
the block/dim-style contexts - and an unknown name renders solid), `lineweight?: number` (mm), and
`construction?: boolean` (excluded-from-export-weight, independent of
linetype now). Absent `linetype`/`lineweight` means BYLAYER:
`layerTable.ts`'s `resolveLinetype`/`resolveLineweight` walk entity → the
`LayerRecord`'s own default → CONTINUOUS. `entities.ts`'s
`migrateDashedEntity` (called from `document.ts`'s `fromJSON` and
`clipboard.ts`'s paste) turns an old document's `dashed: true` into both
`construction: true` and `linetype: "DASHED"`, since the one old field meant
both at once.

The renderer (`viewport/renderer.ts`) turns a resolved linetype into real
screen dashes via `linetypes.ts`'s `screenDashPattern` (world mm × `$LTSCALE`
× zoom, with an LOD fallback to solid once the pattern would be sub-pixel
noise) — `drawEntity`'s BYLAYER resolution only happens in the main render
loop, which has a document to resolve against; transient previews (tool
preview, grip drag, measure) just use the entity's own `linetype`. SVG/PDF
export (`svg.ts`, `entitiesPdf.ts`) use the same real mm pattern, scaled to
each format's own units. Both DXF writers (`dxfExport.ts`, `dxfw/`) write a
real `LTYPE` table (CONTINUOUS + every linetype actually used) and groups 6
(name, BYLAYER when absent)/370 (lineweight, hundredths of a mm); `dxf.ts`
reads both back (`rawLinetype`/`rawLineweight`), preferring neither over a
layer default it has no way to resolve at parse time. X-04: `LayerRecord.color`
is the BYLAYER colour (`resolveColor`; the canvas and `withByLayerStyle` use
it), and the AC1032 writer / reader round-trip the LAYER table (colour, off =
negative ACI, locked, default linetype and lineweight) via `layerRecords` /
`ParseResult.layers`; R12 writes the same state with nearest ACI (`entitiesToDxf(..., layerRecords)`).

`linetypeScale` (N-43) is AutoCAD's per-entity "Linetype scale" (DXF group
48, absent = 1). Every pattern-to-dashes conversion goes through
`effectiveLtscale(drawingLtscale, entity)`; only the AC1032 writer emits 48
(R12 predates it), and the reader takes it from the `AcDbEntity` subclass
only. Anything that copies `linetype` onto a derived entity (trim/split
`inherit`, fillet, join/explode, block evaluation, explode) copies this too.

A new entity field that sketch code can't express (this trio plus
`linetypeScale`, plus colour/fill) must be carried through `sketchtext.ts`'s `diffToCommands` by hand when
it reconstructs an entity from a parsed code edit — it doesn't happen for
free, and a gap here silently strips the field on the next code-panel edit
(a real bug this way, found and fixed while building Z-04).

## SVG (`svg.ts`, `svgStyle.ts`; SV-03..SV-09)

Import resolves style the way a viewer would, minus a CSS engine: presentation
attributes < `<style>` rules (ordered by `specificity`, matched with the DOM's
own `Element.matches`) < `style=""`, inherited through `<g>`; `stroke` →
colour (black = automatic, so it never becomes a literal black on a dark
canvas), `fill` → `fill` on closed shapes, `stroke-width` → `lineweight` mm,
`stroke-dasharray` → nearest builtin linetype. `<defs>`/`<symbol>`/gradients
are never drawn in place; `<use>` of a `<symbol>` imports as an insert of a real block with
`parseSvgText(text, {blocks:"keep"})` (default `"explode"` expands geometry on the use's layer). Layers come from `data-layer`, Inkscape
`groupmode="layer"`, or Illustrator top-level `<g id>`. Anything that walks the
DOM must use `elementChildren` (sibling links, not the live `children`
collection — quadratic in jsdom), respect `MAX_NESTING`, and the result is
filtered to finite numbers. Export writes Inkscape layers, exact `A` arcs and
`mode: "laser"` (hairline, one colour per layer, no fills/text). New SVG
behaviour gets a fixture in `src/fixtures/svg/` + `svgFixtures.test.ts`.

## EPS import (`packages/core/src/eps/`, plan F-01)

No Ghostscript: `interp.ts` is a restricted PostScript interpreter (stack, dict
stack, control, matrices, path/paint/colour/text operators; `Interp` takes the
raw bytes + an origin and returns entities in mm). **Illustrator's AGM/CoolType
prolog is never executed** — `importEpsParts` starts the interpreter at
`%%EndPageSetup` (when the header names `Adobe_AGM_Core`) and the AGM
shorthands (`mo li cv cp clp f ef @ ct lw cmyk sepcs sep add_res get_res img nf
msf sh …`) are native ops. Unknown operators are counted (`unsupported`) and
skipped; every loop ticks an op budget, the operand stack is capped, and
non-finite coordinates are rejected, so hostile input terminates. `paint.ts`
turns subpaths into entities (all-line run → polyline, all-curve → exact cubic
spline, four quarter-turn Béziers → circle, compound fill → one solid hatch;
fill-then-stroke of the same path becomes one entity). Colours: black stays
"automatic" (no colour field), spot colours name the layer. `dsc.ts` strips the
DOS binary header (`C5D0D3C6`) and sniffs the creator (Photoshop → the TIFF
preview becomes an image entity; PDF-based `.ai` → a message, no crash).
`apps/web/src/io/epsImport.ts` reads files in **ranges** (`RangeReader`; Rust
`read_file_range`) — never `arrayBuffer()` a whole EPS: Photoshop ones reach
260 MB. Real customer files are never copied into the repo; tests use inline
synthetic fixtures (`eps.test.ts`). `export.ts` writes EPS (`entitiesToEps`, and `entitiesToEpsFile` with an optional DOS header + TIFF preview): geometry is translated to the lower-left corner and `%%SketchorOrigin x y mm` carries the offset so the importer restores absolute positions — `export.test.ts` pins the 0.001 mm round trip; keep it green when touching either side. It also writes hatch lines, gradients (`shfill`) and pictures.

**Pictures and embedded fonts (shared by EPS and PDF).** `packages/core/src/image/` decodes and re-encodes raster data (JPEG bytes pass through, everything else becomes a compressed PNG; `place.ts` turns a matrix into an image entity) under one pixel budget per file. `type1.ts`, `cff.ts` and `ttf.ts` read embedded fonts; `eps/glyphs.ts` turns glyph outlines into entities. EPS text in an embedded font becomes outlines, else stays TEXT; PDF text becomes outlines *only* when it has no Unicode mapping. Font and PDF fixtures are built by `testFonts.ts` and `pdf/testPdf.ts` - never commit a real font.

## PDF import (`packages/core/src/pdf/`, plan F-08)

`importPdf(bytes, {page})` reads **one page's vector content** (page 1 by
default) into mm entities, page lower-left at the origin (CropBox ∩ MediaBox,
`/Rotate` baked into the base matrix). Dependency-free: `objects.ts` (lexer/parser,
depth-capped), `doc.ts` (`PdfDoc`: classic xref + xref streams + `/Prev` and
hybrid `/XRefStm`, object streams, filters Flate/LZW/ASCIIHex/ASCII85/RunLength
with PNG/TIFF predictors, page tree with inheritance, and a **linear rebuild
scan** when the xref is wrong or missing), `inflate.ts` (own *synchronous*
DEFLATE, output-capped — `DecompressionStream` is async-only), `font.ts`
(ToUnicode CMaps, `/Differences`, `/Widths`/`/W` advances; `GlyphDrawer` = outlines as a fallback),
`interp.ts` (content-stream interpreter). Painting goes through `eps/paint.ts`
exactly like the EPS importer (polyline / exact cubic spline / circle / solid
hatch; B = one entity carrying fill + stroke; black stays automatic). Form
XObjects recurse (depth + cycle guard); optional-content groups (`/OC … BDC`,
`/OCProperties /OFF`) name the layer and hidden ones are skipped; text becomes
one TEXT entity per `Tj`/`TJ` (composite fonts without ToUnicode fall back
to glyph outlines when the font is embedded, else a warning). Pictures become image
entities; tiling patterns become the nearest hatch line families (`tiling.ts`) or an
average colour. Not imported (counted in `warnings`): JPX/CCITT/JBIG2 pictures.
Encrypted files return `error` ("password-protected…") — never decrypted. It
never throws: failures come back as `result.error` (also in `warnings`).
Hostile input terminates: op budget (20 M), entity cap, q-depth 256, Form depth
12, operand stack cap, finite/|v|<1e9 coordinate filter. Tests build PDFs inline
(`pdfImport.test.ts`); never commit real files. Web: `.pdf` is in the format
registry (Open / drop / overlay, no OS association or Explorer thumbnail yet);
`io/drawingFile.ts` feeds the result through `importEpsResult`.

## Build & run

```bash
npm install
npm run dev        # web app at http://localhost:5173
npm run build      # build @sketchor/core then @sketchor/web
npm run desktop    # Tauri dev window (needs Rust toolchain)
```

Rust: if `cargo` isn't on PATH in a shell, `source "$HOME/.cargo/env"` first.

### Desktop release build (macOS, local)

The committed config sets `createUpdaterArtifacts: true`, which needs the
minisign signing key. For a local build without the key, disable it:

```bash
cd apps/web
npx tauri build --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'
# -> apps/web/src-tauri/target/release/bundle/macos/Sketchor.app
```

`tauri.conf.json` is cross-platform. Windows-only bundle settings (NSIS target,
the `.dll` resource, the PowerShell `beforeBuildCommand`) live in
`tauri.windows.conf.json`, which Tauri auto-merges on Windows. macOS-specific
Info.plist keys live in `apps/web/src-tauri/Info.plist` (Tauri merges it).

The Rust shell (`src-tauri/src/lib.rs`) is fully cross-platform: it emits opened
files to the UI (DXF/SVG as text, DWG and STEP/IGES as base64) and exposes
`list_drawings_in_dir` / `read_drawing_file` / `write_drawing_file` commands.

## Android

`src-tauri/src/lib.rs` is the shell for both desktop and Android (`main.rs` only calls it); updater, process and
single-instance are desktop-only. The generated project `src-tauri/gen/android` is committed and hand-edited:
`MainActivity.kt` (files from "Open with"/"Share", the save dialog, insets, Back), the intent filters in
`AndroidManifest.xml`, and release signing in `app/build.gradle.kts`. A new format with its own MIME type goes
in both intent filters. The web half is `src/android/androidBridge.ts`; file inputs need
`pickerAccept(...)`, or Android greys out `.dxf` and friends. Window side panels are drawers under 700 px.

**View mode** (`src/viewer/`): the app starts here on every launch (`viewMode.ts`); elsewhere it is the "View" button of touch mode.
`ViewerChrome.tsx` is its whole interface. In `Viewport.tsx` one finger always pans and a tap goes to `viewTap` (`tapMeasure.ts`: an
object's size, or two snapped points), never to a tool; editing keys are off. It does not use `bus.locked`, because hiding a layer is a
command; such a change does not mark the tab unsaved (`syncFromBus`). Back asks `viewerBack.ts` first. A new panel or toolbar in
`App.tsx` must be left out when `viewing`.

## 3D model tabs (`apps/web/src/model3d/`)

**E-01:** the pure pieces — `types`, `topology`, `buildModel`, `modelScene`, `upAxis` (and their tests) — live in `packages/embed/src/three/`; the files of the same name in `apps/web/src/model3d/` are one-line re-exports (alias `@sketchor/embed/three` in the app tsconfig, Vite and Vitest configs). Edit them in the embed package. `modelScene` imports `core/src/theme` directly, not `@sketchor/core`, so the embed bundle stays free of the core barrel. The embed (`packages/embed`, README there) parses meshes on the main thread through the same `parseAnyMesh → segmentMesh → buildModel` path as `handleMesh` below.

A STEP/IGES file opens as a *view-only* tab: `DocSession.model` is set (with
`modelLoading`/`modelError` while it isn't yet) and `App.tsx` swaps the
`Viewport` for the lazily-loaded `ModelViewport`. Nothing goes through the
command bus — there is no document behind a model tab and nothing to save.

The pipeline is built for one fact measured on real Onshape exports:
**reading the STEP dominates and tessellation density barely matters**
(0.7 MB → ~0.7 s, 3 MB/1,700 parts → ~3 s, 6 MB/3,000 parts → ~4.5 s in
wasm). Those numbers are with **Sketchor's own build of occt-import-js**
(`apps/web/vendor/occt-import-js/`, reproducible from
`native/occt-import-js-build/`): the upstream npm package looked up every
face's colour with a linear scan of all labels, O(faces × parts), which
made the same files take 28 s and 93 s. Don't reinstall the npm package —
the worker imports the vendored `.mjs`/`.wasm` directly. So:

- `occt.worker.ts` runs occt-import-js; `stepImport.ts` is a pool of up to
  three workers with a queue where *opens* preempt *thumbnails*, and requests
  for identical bytes share one parse.
- `buildModel.ts` (pure, tested) merges every mesh into **one** vertex/index
  buffer plus a part table of ranges, and bakes vertex colours. Hiding works
  on those ranges — two draw calls for any assembly, and picking is
  box-prefiltered + `drawRange`-scoped raycasts.
- `topology.ts` (pure, tested) recovers the **B-rep** from the tessellation:
  `brep_faces` tags give faces; a welded triangle edge shared by two
  *different* faces is a B-rep edge; those segments chain into edges (a
  junction or an open end ends a chain), each chain is fitted to a line,
  circle or arc, and chain endpoints become vertices. Faces carry
  area/perimeter/centroid/normal/planarity, parts carry area and volume.
  Everything is flat typed arrays (`FaceTable`/`EdgeTable`/`VertexTable`),
  so a model still structured-clones out of the worker and into IndexedDB.
- `modelCache.ts` persists models and thumbnails in IndexedDB keyed by
  `LAYOUT_VERSION:sha256(bytes)`; bump `LAYOUT_VERSION` whenever `Model3D` or
  the extraction changes. LRU-evicted past 768 MB.
- `modelThumbnail.ts` renders the file-browser's isometric PNG through one
  shared offscreen WebGL context (browsers cap live contexts).
- Z is up *as displayed*. View presets live in `modelScene.ts`. A STEP file's
  own up axis is detected from its FILE_NAME header (`upAxis.ts`:
  SolidWorks/SwSTEP → Y-up; the worker stamps `Model3D.detectedUp`, and
  `native/step-wire` `is_y_up` mirrors the rule for Explorer's wireframe).
  The user can override per file (toolbar "Z up / Y up", `view.toggleUpAxis`,
  saved in localStorage `sketchor.modelUpAxis.v1` by hash). The turn is
  applied to the **model data** — `reorientModel()` returns a copy with every
  coordinate array rotated — not to a scene matrix, so picking, measure,
  overlays, fit and thumbnails all agree without each needing the matrix.
  If you add a coordinate-bearing field to `Model3D`, add it to
  `reorientModel` (its test lists what must move).
- Files over `COARSE_THRESHOLD_BYTES` (30 MB) tessellate coarser, get no
  thumbnail parse (`THUMBNAIL_MAX_BYTES`), and hold back thumbnail workers
  while they open.
- **Selection is Onshape's**: a click picks the topology under the cursor —
  vertex, then edge, then the face the ray hit (`picking.ts`, pure: the
  viewer passes a world→pixel projector, so the search is testable without a
  camera). Shift/Ctrl adds, up to 8. `measure.ts` (pure, tested) turns the
  selection into the bottom-right readout: one pick gives length, diameter,
  area or volume, two give distance and angle. `viewerStore.ts` (zustand)
  holds selection/hover/hidden so the canvas and the Structure panel drive
  the same state; `StructurePanel.tsx` is the assembly tree, which replaces
  the Layers panel in a model tab (layers mean nothing to a STEP file).
  Highlighting: faces/parts repaint the shared colour attribute, edges and
  vertices go into overlay `LineSegments`/`Points` with `depthTest: false`.
- **There is no separate measure tool** — selecting *is* measuring, and
  `measure3d.ts` (the old free-point one) is gone. `measureSelection`
  returns `{ rows, segment }`: the segment is the two points the distance
  was actually taken between, so every pair measurement also yields
  ΔX/ΔY/ΔZ *from the same two points the line is drawn between* — the
  picture and the numbers cannot disagree. The viewer draws it as a
  screen-space SVG overlay (direct span + three dashed axis legs, a leg
  under 3 px suppressed), re-projected in the `afterRender` hook and also
  synced immediately when the selection changes, so a measurement never
  appears a frame late.
- **Shortcuts have a scope** (`scopeOf` in `keybindings.ts`): `model.*` work in a 3D tab, `app.*` everywhere, the rest in
  a drawing, so `B` can be Block in 2D and isometric in 3D. Anything reading `ACTIONS` by key must check it.
- Every change of `viewerStore.hidden` must keep `hideLog` in step, or `Shift+Y` brings back the wrong part.
- **Camera** (`viewPose.ts`, pure): the view is one `Pose` (target, orientation, distance) that `placePerspective` or
  `placeFlat` turns into a camera. Move it only through `Scene.setPose` / `fitTo`; never write to a camera, and never read
  a distance off `camera.position` (the flat camera just stands clear of the model). `viewControls.ts` maps mouse and
  fingers to pose changes. Code that measures depth or pixels must handle both projections, and a view may be tilted.
- **Isolate**: `viewerStore.isolate(parts, partCount)` hides everything
  else and bumps `fitRequest`, which the viewer answers with a fit — the
  point of isolating a screw is to see it. Reachable from the Structure
  panel's right-click menu (a part row, or a whole sub-assembly node,
  which isolates its subtree), the toolbar, or `I`. Show all reverses it.
- **Explorer previews** (Windows): every rendered thumbnail is also mirrored
  via the `write_thumbnail_cache` command to `%LOCALAPPDATA%\Sketchor\thumbs\<sha256>.png`; `native/dxf-thumbnailer` (`src/model.rs`) hashes the file
  and serves that PNG, else falls back to `native/step-wire` — a text-level
  B-rep edge extractor that resolves NAUO/CDSR/ITEM_DEFINED_TRANSFORMATION
  placements and MAPPED_ITEMs (both rep_1/rep_2 orderings seen in the wild
  are handled by matching against the child's representations). The DLL
  registers `.dxf .step .stp .iges .igs .eps .ai` (`EXTENSIONS` in lib.rs; `.eps`/`.ai` read the DOS-EPS TIFF preview directly — `eps.rs` — and their HKLM markers are created only when missing, so Illustrator's handler is never overwritten). It also serves the saved preview of `.ipt .iam .idw .sldprt .sldasm .slddrw` (`mcad.rs`, mirrors `core/mcad/preview.ts`), registered so the CAD program's own handler wins. Verify
  end-to-end with `cargo run --release --example verify_shell_thumb -- file.step out.png`;
  the shell caches by path+mtime, so test a fresh copy after changing a sidecar.
- **Two Explorer gotchas that cost a release (0.14.2):** (1) Explorer keeps
  the DLL mapped, so an installer can't overwrite it — the NSIS pre-install
  hook renames it to `.old` first; `DllCanUnloadNow` counts live instances so
  Explorer can drop the idle old module. (2) **Windows 11 Explorer only
  consults a thumbnail handler for an extension if
  `HKLM\Software\Classes\<ext>\ShellEx\{E357FCCD-…}` exists** (value may even
  be empty; the CLSID resolves from HKCU). `IShellItemImageFactory` and the
  `LocalThumbnailCache` service from any other process do NOT have this
  rule, which is why every probe passed while Explorer showed icons. DXF
  only worked on the dev PC because eDrawings had left that key. The
  per-user installer asks for elevation once (skipped when silent), and
  `desktop/explorerPreviews.ts` asks at launch when the markers are missing
  (on by default; declines respected for a week; never mid-update) via the
  `explorer_previews_status` / `enable_explorer_previews` commands — one
  `regedit /s` import of a generated .reg file, so the UAC dialog reads
  "Registry Editor". To see what Explorer
  actually asks the DLL, create an empty `%LOCALAPPDATA%\Sketchor\thumb-debug.log`
  — every request is appended (opt-in trace in lib.rs).

**Mesh formats (F-05).** STL/OBJ/PLY/3MF/glTF/GLB are read by pure parsers in
`packages/core/src/mesh/` (`parseAnyMesh`) inside the same worker
(`handleMesh` in `occt.worker.ts`), then `segmentMesh` fakes a B-rep: faces =
connected triangle regions under a 20° dihedral, each with its own vertices, in
the occt-import-js result shape — so `buildModel`/`topology.ts` are unchanged.
Mesh files carry no unit (mm assumed; glTF is metres, 3MF has a `unit`).

**BREP and 3DM (F-06).** `.brep`/`.brp` go through the same occt worker with
`lib.ReadBrepFile` (exported by our vendored wasm; the npm typings omit it).
`.3dm` is read by `rhino3dm` (MIT, `model3d/rhino3dm.ts` `rhinoToOcct`,
lazy-imported in the worker; wasm via `?url`): Brep faces use Rhino's stored
render meshes (one `brep_faces` range per face; a Brep saved without render
meshes is skipped with a warning because rhino3dm has no mesher), meshes and
extrusions go through `segmentMesh`, units scale to mm. Curves and
points are *free geometry* (`Model3D.free`): they sit at the end of `edges`/`edgeTable`/`nodes` with part `NO_PART`, so
measuring, highlighting, `reorientModel`, `scaleModel` and View to 2D treat them as ordinary edges - code that
indexes `model.parts[...]` with `partOf()` must check for `NO_PART`. A SubD is its refined control net (approximate).

**2D from 3D (F-07).** `packages/core/src/projection/outline.ts` is the pure
part: `planeBasis` (right-handed, `u x v = n`), `projectEdge` (lines, exact
circles/arcs with sweep from the chain, else polylines) and `flatFaceOutline`
(joins pieces, shifts to the origin, longest straight edge along +X).
`model3d/faceTo2d.ts` feeds it a picked planar face's edges from the topology
tables; the model toolbar's "To 2D" opens the result with `openNamedTab` + one
`batch` of `add-entity`. Not built: view-plane silhouette/hidden-line projection.

Debug: `window.sketchor.openModel(name, arrayBuffer)` / `getModel()`.

**Inventor parts (`.ipt`)** are exact geometry: `model3d/iptReader.ts` runs our wasm build of cadmpeg
(`native/ipt-reader/`, vendored gzipped in `apps/web/vendor/ipt-reader/`) and OpenCascade reads the STEP it returns. The
module is 37 MB, so only *opening* a part may load it, never a thumbnail; each file gets a fresh instance. When it fails,
the model tab shows the error with the saved picture (`DocSession.modelPreview`).

**SolidWorks and Inventor (`packages/core/src/mcad/`).** `streams.ts` reads both
envelopes (OLE2 compound file; SolidWorks 2015+ ZIP-like blocks with
nibble-swapped names), `preview.ts` the saved preview picture, `displayList.ts`
SolidWorks' cached per-face triangle strips. `assembly.ts`
places an assembly's per-component meshes (`FaceTessellations/`) with the
transforms in `swXmlContents/COMPINSTANCETREE`. `.sldprt/.sldasm` go through the
model worker (`swModel.ts`), `.iam` too (below); `.slddrw/.idw` never reach it -
`openModelBytes` opens their preview as an image in a drawing tab. File-browser
thumbnails are the saved preview. Not read: exact B-rep (Parasolid / ASM),
drawing geometry. Test files are public samples
(e.g. cadmpeg's corpus) and are not committed; tests build fixtures inline.

**Inventor assemblies (`.iam`)** hold no geometry: `iptReader.ts` lists components, `mcad/inventorAssembly.ts` finds their files
in a `PartFolder` (`io/partFolder.ts`: dropped files, a picked folder, or the desktop folder), and the worker asks the main thread
for each file (`need` / `FileReply`). Never cached: the parts may have changed. **FreeCAD**: `fcstd/model.ts` (pure) + `fcstdModel.ts`.

## 3D modelling (`packages/core/src/modelling/`, `apps/web/src/modelling/`)

Read `docs/modelling-plan.md` before touching it: saved files will depend on its sections 1 to 4. `profile.ts` turns shapes into closed
regions whose curves are exact and named after the entity they lie on; those names become the face names (`f1/side/<entity>`), so never
name anything by index or order. Regions that touch are extruded apart and joined (`separateNeighbours`). The engine is our addition to the vendored
OpenCascade module (`native/occt-import-js-build/modeller/`), used only inside `modelling.worker.ts`; every call returns `error`
instead of throwing, and every body must be released.

**Features (MD-04b):** the `features` and `sketches` tables hold only inputs (`features.ts`, commands in `ops.ts`); the part is derived and never
stored. `planPart` (pure, runs in the worker) checks and evaluates their inputs, `solids.ts` `PartBuilder` runs each feature's script and keeps solids by key, `partStore.ts`
(per tab) starts a rebuild when shapes, features or variables change. The rollback bar is view state: it must not make a file "changed". An input a
feature type does not know must stop the build, so adding one means declaring it in the script. A new message goes in `FEATURE_MESSAGES`. While
`PartViewport` has the focus (`partHasKeys`), plain keys must not reach the drawing. Every save format but `.sketchor` warns (`lostIn`).

**Sketches (MD-04c/d):** an entity's `sketch` names its sketch (absent = the first, `s1`); `SketchDocument.openSketch` is the open one (view state).
Code that lists model shapes uses `modelEntities(doc)`, which returns one sketch. `PartStage` (3D) lies under the canvas (`.drawing-layer`);
frames come from `frameOfSketch`, and a sketch on a face has none until the worker built that face.

**Feature script (MD-05/06):** `script.ts` is the language and interpreter, `library.ts` the built-in features. Files store type + inputs, so a new input
needs a default meaning "as before" and defaults never change. `ExtrudePanel` is built from `activeInputs`; a script's `fail "..."` text needs a `core.*` entry.

## Printing and autosave (`apps/web/src/print/`, `io/autosaveFolder.ts`)

`printHtml(bodyHtml, { fileName, pdf })` is the one print path — the
toolbar's Print, and every plugin's `sketchor.ui.print` (host API 0.7.0
carries `fileName` and the optional `pdf`). It renders an in-page preview
rather than a popup, because popup blockers and the desktop webview both eat
`window.open`.

Its bar also **autosaves**: a folder the user picks once is kept as a
`FileSystemDirectoryHandle` in IndexedDB (a path string wouldn't carry the
browser's grant with it), and each printed sheet is written there on the
Print click — as the caller's `pdf` when there is one, otherwise as a
standalone HTML document. A plugin can offer that same folder inside its own
panel through `ui.printFolder` / `ui.pickPrintFolder` (the load planner
does); picking a folder is itself the request to file copies there, so there
is no second checkbox to find. Two rules that are easy to get wrong:

- The write must happen **inside the click** that starts the print. A
  restored handle comes back in the `prompt` permission state, and
  `requestPermission` is only granted during a user gesture — and
  `window.print()` blocks, so anything after it has missed the window.
- A remembered folder can be renamed, unmounted or revoked. Every call
  fails soft and reports why in the bar, rather than throwing into the
  middle of printing.

Chromium only (`showDirectoryPicker`); the controls are simply absent
where the API isn't there, and printing behaves as before.

**The PDF is written here, not by the OS dialog** (`packages/core/src/pdf.ts`,
`entitiesPdf.ts`): a hand-rolled PDF 1.4 writer — paths, solid fills, JPEG/PNG pictures (`PdfBuilder.image`) and the
base-14 Helvetica, no dependency — because `window.print()` can only reach a
PDF through the dialog, where the user picks the folder every time, which is
the whole thing autosave exists to avoid. `PdfBuilder` takes page points with
Y **down** from the top-left and flips once on the way into the content
stream; `drawEntitiesToPdf` fits an entity list into a box, mirroring
`entitiesToSvgDocument`. Any change there needs `pdf.test.ts`'s structural
assertions to still hold — a wrong xref offset produces a file that opens as
"damaged" weeks later, when the load it recorded is long gone.

### One drawing, three renderings

The load planner's sheet is **not** a second drawing of the plan. It renders
the entities on the "Load Plan" layer — the same list `entitiesToDxf` writes
— so the printed sheet, the filed PDF and the exported DXF cannot drift
apart. `forPaper()` (in `plugin-truck-nesting/src/layout.ts`) is the only
thing between them, and it only *re-inks*: the dark-workspace lettering goes
black, the white clearance guides and the on-canvas summary block drop out.
Geometry, positions and pallet colours are never touched. The plan's own
lettering is light (`DEFAULT_ANNOTATION_COLOR`) because the workspace is
dark, and the panel lets the user change it — as it does each drop's colour,
which defaults to the Okabe–Ito set (distinct for colour-blind readers and
in grayscale).

**Sheet Nesting reads its layout tab back.** `readManualNest` (`plugins/builtins/nestManual.ts`) compares the layout
tab with the nest on every edit; report, sheet DXFs, G-code and toolpaths all go through `currentNest()`, never the raw
`lastNest`. The plugin has one highlight set (`showMarks`): flags on the layout tab, job parts (tone `info`) elsewhere.

## Settings (`apps/web/src/settings/SettingsPanel.tsx`, ST-01)

The gear's panel holds no state: every row reads and writes the store that owns the preference, which also saves it
(`localStorage`, guarded). A new preference gets a row there, in the three languages, whose test id reports the same action
id as its button or shortcut. Drawing mode, auto-constraints and the command line are saved by `tools/drawingMode.ts`. View
mode has no Settings, so its theme menu keeps the language choice.

## Interface languages (`apps/web/src/i18n/`, plan UX-01)

UI text is `t("id")` with the same ids in `locales/{en,uk,es}.json`; `hardcoded.test.ts` fails on English typed into a component. `@sketchor/core` and the plugins always write English, and only the screen translates it: `coreText(english)` looks up `core.*` (fixed text) and `corev.*` (patterns with values, `{Name}` = itself translated), so rewording a core message means rewording its entry (`coreText.test.ts` finds the forgotten ones). Never parse, compare or store a translated string. Plugin panels get the app's language as `window.sketchorLocale` + a `sketchorlocale` event (`plugins/host/panelLocale.ts`); the planners' and Sheet Nesting's tables (`plugins/builtins/plannerI18n/`, `nestI18n/`) use the shared matcher `panelTranslate.ts`. Drawings, reports, PDFs and file names stay English.

## Tools (`apps/web/src/tools/`)

Drawing tools are state machines on the framework in `tools/tool.ts`
(`Tool`: `prompt/busy/anchor/cancel/pick/doubleClick?/key?/preview`), one
instance each in `tools/index.ts`; `Viewport.tsx` decodes input (object
snap → ortho/polar tracking → typed coordinates → touch deferral) and hands
the tool finished `Pick`s, draws `preview()` dashed, and shows `prompt()`
in the status bar. **Every tool is on the framework** (T-00 done). `plain` tools (select, pan, measure, text, image, straighten) place no point: no tracking, relative zero or typed box. The select tool is the only *gesture* tool: its press starts a drag handled by `press/dragMove/release` (`tools/selectTool.ts`; grips, rotate handle, lasso, box, move with collapse-on-click), `overlay()` tells the renderer what to draw, and `ctx.select` is its window onto the viewport (hit cycling, constraint marks, solver-aware grip preview, un-inferred `executeRaw`). `Viewport.tsx` keeps only the pan/pinch/tool-fence interaction kinds.

## The constraint solver (`packages/core/src/solver/`, roadmap T-40)

Constraints move geometry. The engine is **Sketchor's own**, not planegcs:
a Levenberg–Marquardt least-squares solve over constraint residuals, a few
hundred lines of pure TS, tested like the rest of the core. `solver/index.ts`
exports only `solveSketch` so the engine stays replaceable.

- `num.ts` — scalars that carry their own derivatives (sparse forward-mode
  AD). Residuals are written the way they read; the Jacobian falls out
  correct. This is what lets a constraint on an *arc's endpoint* reach
  through the centre, radius and angle without anyone deriving that by hand.
- `model.ts` — the document ↔ parameter mapping (line 4, circle 3, arc 5,
  point 2, polyline 2·n; text/image none, so they add no phantom DoF).
  `fix` **freezes** parameters rather than adding equations, so a fixed
  entity removes degrees of freedom instead of fighting for them.
- `residuals.ts` — one constraint → its equations, all in mm or radians.
  Parallel/perpendicular divide by the lengths (a bare cross product is mm²
  and grows with the drawing, which quietly biases least squares).
- `solve.ts` — LM with **uniform** damping (λ·max diag). Per-entry damping
  leaves rank-deficient directions barely damped and returns a huge step
  through the null space: the line comes back parallel *and* three times
  longer. Uniform damping gives the minimum-norm step, which is also what a
  user means by "satisfy this constraint". DoF = free params − Jacobian
  rank; a violated row names its constraint (conflict), and dropping a
  constraint without changing the rank names it as redundant.
- **Bus middleware** (`commands.ts`): `execute` solves after applying, and
  the resulting `update-entity` moves join the *same* undo entry — one
  Ctrl+Z, or you'd undo to a sketch satisfying nothing. `redo` re-solves
  for the same reason; `undo` only re-reads the verdict (`maxIterations: 0`)
  because the geometry it restored was already solved. `bus.lastSolve`
  feeds the status-bar DoF readout.
- **Drag-solve**: `bus.solveSilently({ drag })` runs without touching
  history — the viewport's grip drag uses it when the sketch has
  constraints (`gripPointRef` maps a grip to a `PointRef`), so dragging a
  corner drags everything tied to it. A drag is solved in **two passes**:
  once with the cursor's pull as an equation, then again without it.
  Weighting the pull as one soft equation among hard ones is the obvious
  approach and the wrong one — it leaves every constraint slightly
  violated in proportion to how hard the user pulls.

- **Foot parameters** (`footCurves.ts`, C-09): a constraint with no closed
  form (point on a spline, an ellipse/spline tangent to a line/circle) gets one
  extra unknown `t` — the contact point's curve parameter — appended after the
  entity parameters (`SketchModel.aux`, started at the nearest contact each
  solve, never written back). A new curve kind joins by adding a `curveEval`
  case (point + derivative as `Num`s); `solve.ts` calls `addFootParams` once.

**Rigid groups** (SK-08): a `rigid` constraint gives its members three shared unknowns (`model.ts` `RigidGroup`)
instead of their own, so no solver code elsewhere knows about them; `rigidCarry.ts` (bus middleware, before the
solve) carries members a command left behind when another was moved or turned.

**Rounded corners** (SK-15): a `radius` constraint on a *polyline* holds all its arc legs at that radius and tangent
to their neighbours (`roundedCorners.ts`, rows in `residuals.ts`); bulges never change in a solve.

**Patterns on variables** (T-46): `ArrayRecord.expressions` keeps the text of a count/spacing/sweep
(`patternExpressions.ts`); the bus re-spaces the array inside `put-param`/`delete-param` (`followPatternParams`).
Anything the bus *adds* there needs a repeatable id, because redo runs it again.

**Creating them** (T-41) is selection-driven, as in Onshape: select the
geometry, then press the constraint. `constraintBuilder.ts` (pure, tested)
decides what applies — `constraintOptions(selection)` for which buttons
light up and *why* a disabled one doesn't, `buildConstraints(kind, …)` for
the constraints themselves. Where a constraint needs points and the
selection only names entities, `nearestPair` picks the ends nearest each
other, which is what the user was looking at when they asked.
`constraintDisplay.ts` (pure, tested) says where each constraint's glyph
hangs; `constraints/ConstraintPanel.tsx` is the panel (Ctrl+2) and owns
the glyph characters. In the viewport a glyph click selects the geometry a
constraint holds and a double-click removes it.

**Driving dimensions** (D-02b): a `DimensionEntity` with `driving: true` and a
`value` *is* a constraint — `dimensions/driving.ts` derives it (`distance`
with optional `axis`, `radius`, `angle`) and `SketchDocument.solverConstraints()`
(explicit + derived) is what the bus gives the solver; there is no second
record. Editing `value` moves the geometry in the same undo step. Not yet
built: the value-edit UI.

**Inference and DOF feedback** (T-43/T-44): `inference.ts` (`inferConstraints(added, existing)`) reads the
relationships a finished drawing already has to 1e-6 mm (coincident, horizontal/vertical, midpoint, point-on-curve,
perpendicular, tangent, parallel) rather than tracking snap provenance; `tools/autoConstrain.ts` appends them to the
drawing tools' `execute/commit` batch when the AUTOCON toggle is on (Ctrl on the click suppresses). `SolveResult.underDefined`
+ `dofState.ts` give each constrained entity a state the renderer tints (`canvas.dofUnder`/`dofConflict` tokens).

## Typed input and the command line

Typed input has two front ends and one back end: the floating coordinate
box (digits open it) and the docked command line (`tools/commandLine.ts`
parses, `tools/CommandBar.tsx` types, `runCommand` in `Viewport.tsx`
executes). Both commit through `commitTypedText`, which asks the tool to
read the string itself (`typed()` — an angle for rotate, a factor for
scale) before resolving it as a coordinate against the tool's anchor, or
against the **relative zero** (the last point any tool placed) when the
tool has none.

Where a point lands is a pipeline, and its order is load-bearing:
object snap (`viewport/snapping.ts`) → ortho/polar from the tool's anchor
(`tools/tracking.ts`) → object snap tracking (`viewport/objectTracking.ts`,
T-20) → raw cursor. A feature snap the cursor actually touched always wins,
as in AutoCAD; tracking only replaces the fall-through result. Hovering a
feature point acquires it (three deep, newest first), and `trackAlignment`
returns the projection — or, when two acquired alignments cross near the
cursor, their intersection. T-21: hovering a line also acquires it
(`acquireLine`), and `parallelTrack` pulls the cursor onto the ray from the
tool's anchor that runs parallel to it; the "apparent" snap (extended lines
crossing) ranks just below midpoint. All three stages are pure and tested;
`resolvePick` in `Viewport.tsx` is the only place that sequences them.

Selection lives in `packages/core` too, so the rules are testable without a
canvas: `boxSelect.ts` (window/crossing rectangles), `polygonSelect.ts`
(lasso polygons, fence strokes, entity outlines, path thinning) and
`selectFilter.ts` (select-similar and Quick Select). `Viewport.tsx` only
supplies the gesture and the candidate list. Every selection path — click,
box, lasso, fence, Ctrl+A, select-similar — goes through
`selectableEntities()` in `state/store.ts`, which drops hidden **and locked**
layers; a new path that calls `doc.all()` directly is a bug (it would let a
click grab geometry the user locked).

Geometry the editing tools stand on, all in `packages/core` and tested:
`intersect.ts` (entity → `Path` of segment/arc curves, `intersectCurves`,
`trimAt`/`splitAt`/`extendTo`, `entityFromPath`), `fillet.ts`, `offset.ts`
(signed left-offset per curve + re-joining; the join heuristics — drop
inverted legs, drop anti-parallel slot walls, bridge collinear seams —
are the 95 % case, not a full self-intersection cleanup). Tools in
`tools/editTools.ts` only pick and commit `delete + add` batches. T-35: `pattern.ts`
`pathPatternCommands` arrays a selection along a path (tool `arraypath`,
`tools/arrayPathTool.ts`); `PathPattern` is deliberately not in the `PatternSpec`
union the pattern plugin mirrors.

Rules for a new tool (roadmap T-00):
1. Geometry math is a pure function in `packages/core` with a test
   (`arcs.ts` is the model). The tool only collects picks and calls it.
2. Emit `Command`s through `ctx.execute`/`ctx.commit` — never mutate entities.
3. `anchor()` is what relative typed input (`@dx,dy`, a bare length) and
   ortho/polar measure from; return null for a pick that must not be
   constrained (a 3-point arc's on-arc pick).
4. Tool-local keys go in `key()`, which runs before the global bindings —
   but only consume a key while `busy()`, or you steal a tool shortcut
   (polyline's A/T/L are only live mid-polyline; the arc tool cycles modes
   with Tab for the same reason). Digits, `@`, `-`, `.` open the typed
   coordinate box (`typedInput.ts`) and are never tool keys.
5. `cancel()` must leave the tool idle; Esc calls it, then falls back to
   the select tool as before.

`docs/sketching-tools-roadmap.md` is the backlog (T-xx ids); its progress
log at the top says what's done.

## Touch (`apps/web/src/touchMode.ts`)

Gestures work everywhere, regardless of the setting: in the 2D viewport one
finger is the tool (its pointerdown is *deferred* until the finger moves,
lifts, or is joined — a pinch always starts with one finger down, and the
tools act on pointerdown), two fingers pan/pinch-zoom from any tool and keep
a half-drawn entity like a middle-drag pan does, double-tap fits. The 3D
viewer's touch handling is `viewControls.ts` plus tap/double-tap/long-press.
**Touch mode** is only layout: a persisted preference (default: the
`pointer: coarse` media query, toggle in the topbar) that puts `.app.touch`
on the root — the tool rail moves to the bottom as big labelled buttons, and
so does the model toolbar. A "pan" tool exists so one finger can pan too.
## Drawings outside the browser, and plugins handing over data

`render2d/raster.ts` (`RasterContext`) is the canvas for Node (CLI and MCP PNG): a new `ctx` call in `render2d` must
be added there (`raster.test.ts` fails otherwise). `commands.run` reaches only plugin commands declared
`handoff: true`; the receiver must validate its input. Pass the job's `joinTolerance` to `buildCutPlan`, or a nested
part can go uncut; `machineTimeSec`'s `onMove` drives the toolpath playback, so clock and quote cannot differ.

## Usage statistics (`apps/web/src/metrics/`)

Opt-out PostHog analytics; `README.md` says what is sent. The rules that
matter when touching it: events go through `track()` only, `actions.ts` is a
*whitelist* — `TRACKED_BUTTONS` for fixed `data-testid`s, `TRACKED_PREFIXES`
for the runtime-built ones, where the suffix is kept only if it is an app
constant checked against the real list (a tool id, a snap or constraint kind)
and dropped when it is the user's words or a plugin id (`layer-<name>`,
`structure-part-<name>`, `install-<plugin id>`); a family with no rule stays
uncounted. A button and the shortcut, command-line command or palette entry
that do the same thing report the **same** action id and differ only by
`source` (`COMMAND_LINE_ACTIONS` maps the command line's bare words onto
them), so don't invent a second id for a second path. `app_launched` goes out
once per tab (`shouldCountLaunch`, marked in *session* storage): a reload is
not a launch, and `npm run dev` forces one by itself the first time Vite
optimizes a lazily imported dependency. File events carry an
extension and a `magnitudeBucket`, never a
name, errors go through `reportError(err, context)` (window `error` /
`unhandledrejection` are already hooked) and every exception message passes
`scrubText` in `before_send`, and anything new must survive
`setMetricsEnabled(false)` — see `metrics.test.ts`. `POSTHOG_KEY` empty or a dev build without
`VITE_METRICS_DEV=1` makes the module inert, which is what tests run against.

## Testing

```bash
npm test                                        # vitest, whole workspace
npx vitest run packages/core/src/dxf.test.ts    # one file
npx vitest                                      # watch
```

Tests live next to the code they cover (`foo.ts` -> `foo.test.ts`), never in a
separate tree. `vitest.config.mts` aliases `@sketchor/core` and
`@sketchor/plugin-sdk` to their TypeScript *sources*, so tests exercise exactly
what the app builds; both tsconfigs are `include: ["src"]`, so `npm run build`
typechecks the tests too.

The environment is `node`. Code touching a browser API opts in per file with a
`// @vitest-environment jsdom` docblock on line 1 — only `svg.test.ts` does, for
`DOMParser`. Don't switch the global environment to accommodate one test.

`docs/testing-plan.md` is the running survey: what is covered, what isn't, and
which tier each gap sits in. Update its status when you close one out.

### What a new feature has to cover

- **A new `Command` type** must be added to the `CASES` table in
  `commands.test.ts`. That table drives the execute/undo/redo round-trip across
  every command type, and a command missing from it is a command whose inverse
  nothing checks — the one failure mode that corrupts a drawing silently.
- **A new entity field** (e.g. `LineEntity.infinite`) has to be considered in
  `renderer.ts`, `intersect.ts`'s `pathOf`, both exporters, and `sketchtext.ts`'s
  `diffToCommands` (the DSL can't express it, so an edit must carry it over).
- **A new entity type** needs `translated`/`rotated`/`transformed` preserving
  id/name/layer/colour/fill, a sketch-code round-trip (`toCode` -> `parseCode` ->
  `diffToCommands` updating in place with the same id), and DXF + SVG round-trips.
- **Any change to an IO module** (`dxf`, `dxfExport`, `dxfw`, `svg`) needs a *round-trip*
  test, not a golden string: write it, read it back, compare geometry. Assert on
  file text only for what a round-trip can't see — header variables, the layer
  table, the numeric formatting convention.
- **A scan-and-fix module** (`heal`, `duplicates`, ...) needs the idempotence
  property: apply every fix, rescan, get nothing, and a second pass must not
  oscillate. Also assert that undoing the fix batch restores the document.
- **Anything parsing a user-supplied file** must be tested against empty,
  truncated and structurally malformed input. It has to return a result — never
  throw, never fail to terminate. Both defects this suite has uncovered so far
  were this shape — an unbounded loop in an SVG path, a stack overflow on a
  group cycle — and neither was reachable from the UI's happy path.

### Conventions

- Open each test file with a short docblock saying *why this code is worth
  testing* — what breaks in a user's drawing if it regresses, not what the
  functions are named.
- Compare document state order-insensitively (sort by id). Undoing a delete
  re-inserts the entity at the end of the `Map`, so insertion order is not an
  invariant; identity and content are.
- Prefer a property to a literal: "every point moved by the same offset", "the
  curve is unchanged", "the rescan is empty". Literals are for pinning a format
  (a DXF group code, an SVG attribute), not geometry.
- Give `toBeCloseTo` a precision you can justify. DXF coordinates round to six
  decimals *in file units*, so the millimetre tolerance depends on the drawing's
  declared unit — assert against that bound rather than guessing an epsilon.
- When a test pins behaviour that is lossy or surprising (sketch code drops
  polyline bulges; SVG export renders a point as a dot; a clockwise DXF arc comes
  back counterclockwise), say so in the test name and a comment, so the next
  reader knows it is intended and not a bug to "fix".

## Native geometry-thumbnail extensions

Both platforms preview DXF geometry on the file icon, sharing one renderer:

- `native/dxf-parse` is the single source of truth: `parse(&str) -> Vec<Shape>`
  (Line + Circle; arcs/polylines flattened to segments) and
  `project(shapes, size, pad)` (fit-to-box, Y-flip). Colors match everywhere:
  background `#1E1F22`, stroke `#C7D0DC`/`#dfe1e5`, ~10% padding.
- **Windows** (`native/dxf-thumbnailer`): a Rust COM `IThumbnailProvider` DLL,
  built/staged by `native/build-shell-extensions.ps1`, installed per-user via
  `install-thumbnailer.ps1`. Standalone crate; path-depends on `dxf-parse`.
  It is **stream-initialised** (`IInitializeWithStream`) and runs isolated in
  the shell's dllhost surrogate. Never bring back `DisableProcessIsolation` or
  make it file-path-only: inside OneDrive/cloud sync roots the shell only uses
  stream handlers and returns `WTS_E_EXTRACTIONPENDING` for anything else.
  Anything it draws must work from a `Read + Seek`, never a path
  (`read_content` in `lib.rs`, `embedded_in`/`rendered_from` in `native/file-preview`).
  Every bitmap needs alpha 255 (`make_opaque`): GDI leaves 0, and the surrogate
  then shows black while reporting success. Check with `examples/verify_stream.rs` and
  `test-shell-thumbnail.ps1`.
- **macOS** (`native/dxf-quicklook`): a `QLThumbnailProvider` `.appex`. Rust FFI
  (`ffi/`, a `staticlib` over `dxf-parse`) does parse+project; Swift
  (`Sources/`) strokes with Core Graphics. Built **without Xcode** (swiftc +
  codesign) by `build-quicklook-macos.sh`; see `native/dxf-quicklook/README.md`.

### macOS Quick Look: build → embed → test

Tauri can't bundle an `.appex`, so it's embedded after `tauri build`:

```bash
native/dxf-quicklook/build-quicklook-macos.sh              # -> build/DxfThumbnail.appex
native/embed-quicklook-macos.sh /path/to/Sketchor.app     # inject + re-sign
```

Gotchas that cost real time:
- **Not testable via `tauri dev`.** Quick Look only discovers an extension inside
  a Launch-Services-registered app — so build, embed, put the app in
  `/Applications`, launch once.
- **Exact-UTI match required.** macOS has no built-in DXF type; the host app
  exports `com.sketchor.dxf` (`src-tauri/Info.plist`) and the extension lists that
  exact string in `QLSupportedContentTypes`. Verify with
  `mdls -name kMDItemContentType file.dxf`.
- **Retina:** the drawing context is `maximumSize × scale` pixels. `DxfRender`
  sizes from `ctx.width`/`ctx.height` and flattens the CTM so it fills the whole
  thumbnail (getting this wrong renders it small in the bottom-left corner).
- **Stale extension:** after re-embedding, `qlmanage -r && qlmanage -r cache`,
  then `pkill -f DxfThumbnail; killall quicklookd Finder` — macOS caches the old
  extension binary otherwise.
- Inspect the renderer without registering anything:
  `native/dxf-quicklook/render-sample.sh drawing.dxf out.png 512`.

Status: macOS support is arm64-only and ad-hoc signed. Universal (`lipo`) build,
Developer ID signing + notarization, and a spacebar `QLPreviewProvider` are
follow-ups. The Windows crate can only be compiled on a Windows target — verify
`dxf-thumbnailer` there (CI `release.yml`) after touching `dxf-parse`.
