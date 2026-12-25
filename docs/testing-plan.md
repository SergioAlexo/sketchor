# Testing plan

What Sketchor's test suite covers, what it doesn't, and why each part is worth
testing, ordered by how much a regression there would cost.

## Where things stand

`npm test` runs vitest over `packages/**/*.test.ts`, `apps/web/src/**/*.test.ts`
and `apps/site/src/**/*.test.ts` (`vitest.config.mts` aliases `@sketchor/core`,
`@sketchor/plugin-sdk` and `@sketchor/embed/three` to their TypeScript sources,
so tests exercise the same code the app builds). The environment is `node`; a
file that needs `DOMParser`, `localStorage` or a window opts into jsdom with a
`// @vitest-environment jsdom` docblock. The Rust crates under `native/` and the
Tauri shell have their own `cargo test`.

**Status (2026-12-24):** Tiers 1 to 5 are implemented. What is still untested is
listed under "Still open" at the end. This document explains the older core
modules; newer features (blocks, hatching, dimensions, layouts, EPS, PDF, 3D)
keep their reasons in the docblock of their own test files.

### Defects these tests found

- **`SketchDocument.groupEntityIds` overflowed the stack on a group cycle.**
  Fixed with a `visited` set (Tier 1).
- **`parsePathD` looped forever on stray numbers after a `Z`.** `Z` consumes no
  arguments, so `M0 0 L10 0 Z 5 5` left the token index where it was and
  appended a point every pass — the process died of a heap OOM in about nine
  seconds. Reachable from any user-opened SVG. Fixed with a forward-progress
  guard (Tier 2).
- **A closed path gained a duplicate vertex on import.** Most exporters (ours
  included) write an explicit line back to the start *and* a `Z`, so the
  importer's single trailing-point trim left one behind, giving the shape a
  zero-length closing segment. It now drops every trailing duplicate (Tier 2).
- **"Fix all" in Heal undid its own work.** Every fix was worked out on the
  original drawing, so a line with a gap at both ends kept only the last one,
  two T-junctions on one line left it in the drawing twice, and collinear lines
  lying on top of each other were "joined" into nothing. Joined and split lines
  also lost their colour and linetype. Each fix now starts from what the
  earlier ones left (Tier 3).
- **"Remove duplicates" cut off partial overlaps.** Of two lines sharing a
  stretch, one was deleted whole. The kept line now grows to cover both (Tier 3).
- **Heal, duplicates and crossings compared sheets with the model** and took
  endless construction lines for edges (Tier 3).
- **One absurd coordinate blanked a DXF thumbnail** (`1e999` or `inf` in a single
  line), and a drawing without width or height sat in the corner (Tier 5).
- **`themeTarget` threw** on a theme address whose file name is not valid UTF-8.

---

## Tier 1 — The one architectural rule (critical) — DONE

CLAUDE.md's central rule is that every mutation goes through a `Command` and
every command derives its own inverse. Nothing verified that; an undo bug here
silently corrupts a user's drawing.

### `packages/core/src/solver/solve.test.ts`

The parametric engine (T-40). Its two silent failure modes are solving to a
valid-but-unintended configuration (a rectangle inside out, a circle jumping
to the far side of a tangent line) and misreporting degrees of freedom — the
number that tells a user whether their sketch is done. So the tests assert the
*geometry* that comes back, and the DoF / conflict / redundancy verdicts on
sketches whose answers are known by hand: one constraint at a time (including
an arc endpoint, which reaches through centre, radius and angle), the
four-line rectangle at every stage of being constrained, drag-solve, and the
degenerate cases that must not throw or hang (empty sketch, constraints on
deleted or unconstrainable entities, unsatisfiable constraints).

### `packages/core/src/constraintBuilder.test.ts` · `constraintDisplay.test.ts`

Turning a selection into constraints (T-41). A constraint applied to the
wrong pair of endpoints doesn't look wrong until the sketch is dragged, and
then the geometry folds in a way the user can't explain — so these assert
*which points* each constraint attached to, which selections each kind
accepts and refuses (with the message a disabled button shows), and they
solve every new constraint type end to end, because a constraint the solver
can't satisfy is worse than no constraint. `constraintDisplay` pins where
the glyphs land: both entities of a pairwise constraint, the point itself
for point constraints, nothing when the geometry is gone.

### `packages/core/src/commands.test.ts`

- Every command type applies correctly: `add-entity`, `delete-entities`,
  `move-entities`, `update-entity`, `transform-entities`, `group-entities`,
  `ungroup`, `add-constraint`, `remove-constraint`.
- **Round-trip property: `execute(c)` then `undo()` restores the document
  state, for every command type.** The single highest-value test in the repo —
  written table-driven so a new command type has to be added to it.
- `redo()` reproduces the post-command state, and recomputes the inverse so
  undo→redo→undo→redo cycles stay correct.
- `execute` clears the redo stack; `canUndo`/`canRedo` track correctly.
- **The solver middleware (T-40):** no constraints means no solve at all; a
  constraint that moves geometry joins the *same* undo entry; an ordinary
  edit is pulled back onto its constraints; a conflict is reported rather
  than fitted; `redo` re-solves and `undo` re-diagnoses (so a warning does
  not outlive the constraint that caused it); `solveSilently` previews a
  drag without touching history.
- `batch`: child inverses apply in reverse order (`unshift`); nested batches.
- Commands naming missing ids are no-ops with a coherent inverse: stale
  `delete-entities` id, `move-entities` on a deleted entity, `ungroup` of an
  unknown group, `remove-constraint` of an unknown constraint.
- `update-entity` on an id that doesn't exist yet inverts to a *delete*.
- `onChange` fires once per `execute`/`undo`/`redo`; the unsubscribe closure works.

Note: the round-trip comparison is order-insensitive (sorted by id). A
delete + undo re-inserts the entity at the end of the `Map`, so document
*order* is deliberately not part of the invariant.

### `packages/core/src/document.test.ts`

- `toJSON`/`fromJSON` round-trip with groups and constraints; `version: 2` is
  emitted; `fromJSON` tolerates missing `groups`/`constraints`.
- `revision` increments on every mutation (renderers dirty-check on it).
- `groupContaining`, `topLevelGroupOf` through a nested chain, and
  `topLevelGroupOf` with a parent cycle (it has a `seen` guard).
- `groupEntityIds` flattens nested groups and skips members that no longer exist.
- **`groupEntityIds` with a member cycle (g1 -> g2 -> g1).** This used to throw
  `RangeError: Maximum call stack size exceeded` — `topLevelGroupOf` guarded
  against cycles but `groupEntityIds` did not. Group ids arrive as `Command`
  values, so a plugin or a hand-edited file could trigger it. Fixed alongside
  this test with a `visited` guard.

### `packages/core/src/entities.test.ts`

- `translated` / `rotated` / `transformed` for all five entity types, including
  that they preserve `id`, `name`, `layer`, `color`, `fill`.
- `rotated` on an arc rotates `startAngle`/`endAngle` and leaves `radius` alone;
  `transformed` scales `radius`; polyline `bulges` survive both rotation and
  uniform scale unchanged (both documented invariants).
- `transformed` composition order (scale, then rotate, then translate) about a
  non-origin pivot.
- `polylineSegments`: open vs `closed` segment counts, bulge index alignment,
  the wrap-around segment, and an absent `bulges` array.
- `polylineLength`: bulged segments contribute arc length, not chord length
  (a semicircular bulge of 1 gives pi*r).
- `entityPoints` for a circle (four quadrants) and an arc (two endpoints);
  `centroidOfEntities([])` is the origin.
- `newEntityId` uniqueness across rapid calls.

### `packages/core/src/sketchtext.test.ts`

This is the AI-facing surface — `window.sketchor.applyCode` runs on it.

- Round-trip: `parseCode(toCode(doc))` reproduces every entity type's geometry.
- `assignNames`: explicit `name` wins; unnamed entities get L1/C1/A1/P1/PL1 in
  insertion order; **collision skipping** (an entity explicitly named `L2`
  pushes the next unnamed line to `L3`).
- `nextEntityName` returns the first free slot.
- `fmt`: 4-decimal rounding, and `-0` normalised to `0`.
- Parser rejections with the right line number: reserved keywords
  (`param`/`constraint`/`dim`), unknown statements, malformed rows with a
  helpful "expected:" message, duplicate names, non-positive circle/arc radii,
  polylines with fewer than two points.
- Parser acceptances: `#` comments, blank lines, the header, signed and
  scientific-notation numbers, the `cw` arc suffix, the `closed` polyline suffix.
- `diffToCommands`: unchanged code produces **zero** commands (an idle code panel
  must not dirty the document); a geometry edit produces `update-entity` keeping
  the same id; a new name adds; a removed name produces one `delete-entities`.
- `diffToCommands` preserves `layer` and a polyline's `bulges` across an edit.
- The documented lossiness: a bulged polyline round-tripped through code comes
  back straightened — pinned so the loss stays deliberate.

---

## Tier 2 — File IO (high; this is where data loss lives) — DONE

### `packages/core/src/dxfExport.test.ts` (+ round-trip against `dxf.ts`)

Note on precision: coordinates are rounded to six decimals *in file units*, so
the error back in millimetres scales with the declared unit — half a micron for
a millimetre file, ~1.5e-4 mm once the numbers are written as feet. The
round-trip tests assert against that bound rather than a fixed epsilon.

- `entitiesToDxf` -> `parseDxf` round-trip preserves geometry and layers for
  every entity type.
- **The `scale` + `insUnits` pairing**: exporting as inches
  (`insUnits=1, scale=1/25.4`) and re-importing yields the original millimetre
  coordinates. The doc comment warns that a mismatch silently produces a file
  25.4x the wrong size — exactly the bug a test should own.
- HEADER `$EXTMIN`/`$EXTMAX` match `boundsOf`; the TABLES/LAYER section lists
  every layer in use, exactly once.
- An empty entity list still produces a parseable DXF.

### `packages/core/src/dxf.test.ts`

864 lines, the most complex file in the repo.

- Unit detection: all 24 `$INSUNITS` codes land as mm; missing/unitless
  `$INSUNITS` falls back to `$MEASUREMENT`, then to a unanimous vote of
  acad.dwt/acadiso.dwt template defaults (`unitSource: "inferred"`), then to
  the caller's `assumeUnits` (`"none"`); declared mm with `$DIMALTF` 1000
  reads as metres (`"conflict"`); binary DXF warns.
- LWPOLYLINE with bulges: correct per-segment `bulges` indices, `closed` from
  group code 70.
- Legacy `POLYLINE`/`VERTEX`/`SEQEND` stitching.
- ARC angle convention (degrees, CCW); CIRCLE / LINE / POINT basics.
- ELLIPSE flattening; SPLINE via de Boor (a known cubic with clamped uniform
  knots), including a rational/weighted case.
- TEXT/MTEXT lowered to strokes via `font.ts`; `cleanMtext` strips formatting.
- INSERT/BLOCK: insertion point, rotation, x/y scale; nested blocks; and the
  `MAX_BLOCK_DEPTH` cutoff on a self-referencing block (a hang guard).
- `DxfImportReport`: unsupported types listed and deduped; `KNOWN_IGNORED` types
  never surface as warnings.
- Robustness: empty, truncated, CRLF, unknown sections — return a result, never
  throw.
- `boundsOf`: arcs use `arcExtentPoints` (an arc bulging past its endpoints
  bounds correctly); an empty list gives `null`.

### `packages/core/src/svg.test.ts`

- `entitiesToSvgDocument` -> `parseSvgText` round-trip. Note what this actually
  guarantees: import undoes the Y flip but cannot recover the viewBox origin, so
  a round-trip preserves shape and size *exactly* and lands the drawing
  translated by a fixed offset (`padding - minX`, `-(maxY + padding)`). The
  module docstring's "round-trips exactly" means dimensionally, not positionally.
- Export is a rendering, so some records degrade on the way back and the tests
  pin that deliberately: a point returns as a small circle, an arc and a bulged
  polyline segment return as tessellated polylines.
- `parseTransform`: `translate`, `scale`, `rotate`, `matrix`, and a composed
  chain; `matScale` for stroke/radius scaling.
- `arcEndpointToCenter`: SVG `A` to centre/angles across all four
  large-arc x sweep combinations.
- `parsePathD`: `M/L/H/V/C/Q/A/Z`, relative variants, implicit repeated
  coordinates, subpaths; unsupported commands warn rather than throw.
- `escapeXml` on names/layers containing `&<>"`.

---

## Tier 3 — Analysis and geometry — DONE

All in `packages/core/src`.

- **`geometry.test.ts`**: zero-length segments and points past both ends; the
  inclusive end of `shortestTurn`/`reduceToHalfTurn`; equal arc angles as a full
  turn; `angleInSweep` across zero in both directions; `bulgeToArc` ends, sweep
  and side for either sign; only the quadrants an arc passes in
  `arcExtentPoints`.
- **`heal.test.ts`**: what the scan reports and where its tolerances end, one
  fix at a time, then the properties that matter: a rectangle with a gap at
  every corner closes completely, several T-junctions split one line without
  doubling it, repeated passes over random drawings run out of work without
  eating the drawing, and one undo restores everything. Dangling ends have no
  automatic fix, so they are what may remain after "Fix all". A known limit: an
  open end closer than the tolerance to the next corner of its own chain is
  pulled onto that corner.
- **`duplicates.test.ts`**: what counts as a copy, transitive clusters, a partial
  overlap kept in full, nothing left for a second pass, undo.
- **`crossings.test.ts`**: a real crossing against corners, T-touches, parallel
  and overlapping lines.
- **`regions.test.ts`**: loops from lines in any order and direction, slots from
  arcs and from bulges, the documented limit (a corner shared by three edges),
  the innermost hit.
- **`boxSelect.test.ts`**: window against crossing for each basic entity type,
  including a circle whose centre is outside and one around the whole box.
- **`connectivity.test.ts`, `font.test.ts`, `groups.test.ts`**: open ends and
  their tolerance; text scale, advance and pivot; whole-group selection.

---

## Tier 4 — Web app, pure helpers — DONE

- **`render2d/view.test.ts`** (core; `viewport/view.ts` re-exports it): the
  transform and its inverse, zoom about the cursor also at the limits, fit,
  the 1/2/5 grid ladder. `viewport/view.test.ts` keeps the wheel factor.
- **`units.test.ts`**: every unit for length, area (factor squared) and volume,
  DXF codes both ways, a damaged or blocked `localStorage`.
- **`viewport/snapping.test.ts`**: every object snap, which one wins, the reach at
  different zooms, and geometry being dragged.
- **`plugins/host/registry.test.ts`**: the install gate end to end with real
  Ed25519 signatures. Tampered, unsigned, wrongly signed, too new or unreadable
  bundles never reach the prompt; nothing beyond the manifest is granted.
- **`plugins/host/hostMethods.test.ts`, `assertCommands.test.ts`**: storage kept
  apart per plugin, one undo step per apply, a bad command or a locked drawing
  changes nothing, unknown methods are errors.
- **`browser/thumbnail.test.ts`**: which files list, and an empty frame for a
  damaged one.
- **`theme/themeLink.test.ts`**: a `sketchor://theme` link asks for one theme over
  https and does nothing, not even a request, before the user agrees.
- **`state/*.test.ts`, `update/updateService.test.ts`**: the logic that was buried
  in `store.ts` and `updateService.ts` (measurement text, straighten, layer
  sets, import units, version comparison), since extracted into pure modules.
- **`metrics/metrics.test.ts`, `metrics/actions.test.ts`** — DONE. Opt-out
  analytics, so the privacy guarantees are the tests: nothing sent after
  `setMetricsEnabled(false)` (queued events included) and the stored id is
  wiped; events before init are dropped, not queued; a failed SDK load gives
  up for the session; a first launch and a version change are each counted
  once, and a launch once per tab however many times the page reloads or
  `initMetrics` is called; `formatOf` keeps only the extension; `reportError` queues like an
  event, is silent when off and stops at `MAX_EXCEPTIONS_PER_SESSION`;
  `scrubText` removes file names (with spaces), both path flavours and URLs
  from the app's own notice strings while leaving ordinary runtime messages
  alone; every `TRACKED_BUTTONS` entry
  names a real `data-testid` and every `TRACKED_PREFIXES` rule a family a
  component really builds (both checked against the `.tsx` sources), no rule
  is shadowed by an earlier one, a kept suffix is a real tool/snap/constraint
  constant while a layer, part, tag or plugin name is dropped or the id
  ignored, and the app's own `snap-popover`/`install-prompt`/`tool-prompt`
  don't pass as runtime ids; every command-line alias maps to an action id,
  and a button reports the same id as the shortcut for the same feature;
  shortcuts follow rebinding and stay quiet in text fields.

---

## Tier 5 — Rust and CI — DONE

- **`native/dxf-parse`**: draws every DXF icon in Explorer and Finder and can't be
  debugged there. Line and circle counts of a real file, arcs as joined chords,
  old and new polylines, the fit with its margin and Y flip, zero extent, and
  every value of a file replaced by junk in turn.
- **`native/step-wire`, `file-preview`, `svg-raster`**: each covers its format and
  its malformed input. `dxf-thumbnailer` and `dxf-quicklook/ffi` test the path
  from file to picture; the first builds only on Windows.
- **`apps/web/src-tauri`**: which command line opens what, including what a
  `sketchor:` link may never open; needs `shell-ext/dxf_thumbnailer.dll` staged
  (`native/build-shell-extensions.ps1`) and an `apps/web/dist` folder to build.
- **CI**: `.github/workflows/test.yml` runs on pull requests and pushes to `main`:
  `npm run build` (typechecks core, web and cli with their tests), `npm test`,
  and `cargo test` for the four crates without platform code. It raises the
  default per-test time limit to 30 s because shared runners are slow.
  `release.yml` and `android.yml` call the same file and build only if it passes,
  so a version tag on a failing commit publishes nothing.

---

## Still open

- **Not in CI**: the Tauri shell and `dxf-thumbnailer` (Windows), the Quick Look
  extension (macOS, Swift), and the DXF audit (`npm run dxf:audit`, needs
  Python and ezdxf).
- **No component tests**: most `.tsx` files. Tabs (`state/sessions.test.ts`),
  the save path (`io/drawingFile.test.ts`) and plugin panels
  (`plugins/host/uiManager.test.ts`) are covered since 2026-12-25. When something in them deserves a test, move it into a
  pure module first, as `state/` already did.
- **Wall-clock limits** in a few performance tests (`hatch/perf`,
  `projection/hiddenLines`, `mesh/decimate`) are generous, but they are the ones
  to suspect if CI fails on an otherwise untouched branch.
