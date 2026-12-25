# Sheet Metal Nesting — plan

Status: in progress (2026-09-25). Item IDs `N-xx` are stable — reference them in commits/issues.

Done: **N-01–N-04** (`fa1e422`), **N-10/11/13** (`a7ef44e`), **N-20/21/22** (`155eb65`),
**N-12** (`d0989a1`), **N-30/31**, **N-40/41/44**, **N-14** — the true-shape engine
is built and wired into a working 4-tab panel; canvas output now lives on four
layers (`Nest Sheet`/`Nest Parts`/`Nest Holes`/`Nest Labels`) so DXF export (all
sheets, stacked like the canvas, or one sheet in local coordinates) and the
PDF/print report (cover summary, one page per sheet with a numbered part table,
parts ordered-vs-placed) read the exact same entities as the drawing — no
separate re-derivation.

**N-47 — critical fix: part extraction only found circles/closed polylines on a real DXF** (`packages/plugin-nest/src/partExtraction.ts`).
Root cause: `extractParts`'s default join/close tolerance was `1e-6` mm —
"exact" in the sense of a document's own internal geometry, but a DXF is
ASCII text with a fixed number of decimal digits, so an outline's own
corners routinely round-trip a few hundred-thousandths of a millimetre
apart even when the authoring program drew them exactly coincident
(confirmed on a real customer part: an arc endpoint computed as `2.308032`
came back as `2.308031`). At `1e-6` that gap never joins, so a part's
outline — almost always lines/arcs chained together — silently vanished
into `openChains` with nothing in the UI loud enough to explain why, while
already-closed entities (circles, closed polylines — i.e. holes) came
through fine. Reported as "uploading a DXF only imports the circles, not
the whole part." Fix: raised the default to `DEFAULT_JOIN_TOLERANCE = 0.02`
mm — ~10x the worst rounding gap seen, still far under the "few hundredths
to a few tenths of a millimetre" that NF-03's own docs call a real open
gap, so a genuinely unclosed contour is still reported. The user-facing
"Join tolerance" setting (NF-03) is unchanged — it still raises the
tolerance further for a sloppier file; it just no longer has to be touched
for an ordinary DXF to import as one part. Regression test:
`partExtraction.test.ts` → "N-47: DXF round-off doesn't lose the outline".

**N-40/41/44** (`packages/plugin-gcode/src/toolpath.ts`, `write.ts`) — a real
toolpath builder and G-code writer, wired to a per-sheet "Export G-code" button.
Ordering: a part's holes are cut before its outer profile, a part nested inside
another part's hole (N-12) is cut completely before that hole is opened, and
everything else is visited by a nearest-neighbour walk. Kerf is baked into the
path itself (`offsetPath`, not G41/G42) — outward on outer profiles, inward on
holes — and every cut pierces off the true edge with a straight lead-in onto it,
on the longest straight edge (or, lacking one, into the hole's own centre).
Chosen this pass (per user decision): laser process, a single **generic** post
(`GENERIC_LASER_PROFILE` — plain G0/G1/G2/G3, G20/G21, M3/M5, no Z axis), and
G-code follows the app's own global unit. N-44's round-trip (emit → the existing
`gcodeToEntities` reader → compare) is a real test in `write.test.ts`. Deferred:
**arc lead-ins** (line only — the plan's own default anyway), **other N-42 post
profiles** (LinuxCNC/Mach3/4/plasma — no profile picker or editor UI yet), and
**N-43's on-canvas toolpath preview** with dashed rapids (export-only, no preview).

**Critical fix found while building N-14's own perf test** (`packages/plugin-nest/src/trueShape/nfp.ts`):
the engine's NFP-vertex candidates were computed with no spacing/kerf allowance at
all, so the instant `spacing > 0` — the ordinary case, every real job has *some*
kerf or handling gap — every touching candidate was rejected by the spacing-aware
overlap check with nothing to replace it, silently capping *every sheet* at just
its own 4 corners (2500 identical parts opened 625 near-empty sheets instead of
packing densely onto a handful). `NfpCache` now grows the stationary side by
`spacing` (`offsetPolygon`) before computing the NFP, so a candidate on its
boundary already keeps the required clearance. This shipped invisibly in
N-10/12/13/30/31/40/41 — the existing overlap/inside-sheet tests never caught it
because 4 correctly-non-overlapping parts still "pass" those checks; only a
packing-*density* assertion (now in `trueNest.test.ts`) catches it.

**N-14** (`packages/plugin-nest/src/trueShape/search.ts`) — Quick/Normal/Thorough search.
"Quick" is exactly the previous single deterministic pass (no behaviour change
unless a job opts in). "Normal"/"Thorough" spend a time budget (3s/15s) trying
alternate instance orderings (area-ascending, bbox-descending, then seeded
shuffles) and keep whichever placed the most (ties broken by utilisation), with
progress messages and a Cancel button in the panel. Every plugin already runs in
its own worker (`PluginHost.ts`), so a long search doesn't freeze the app's UI —
only the panel waiting on it, which the progress/cancel wiring is for. The
400-instance cap is raised to 600, backed by a perf test: the density fix above
means a large identical-part job can now genuinely pack onto one sheet, and the
candidate-based placement scales roughly cubically with how many instances end up
sharing a sheet (~9s at 600 on a dev machine) — raising the cap further needs an
algorithmic change (spatial indexing), not just a bigger number.

**N-53** (micro-joints/tabs) planner: `packages/plugin-gcode/src/tabs.ts` is pure (`planTabs` + `splitLoopAtTabs` split a closed contour into cut runs and uncut bridges). Wired (`buildCutPlan` `tabs` option -> `CutFeature.runs` -> `writeGcode`; count/width fields in both nest panels; a tabbed contour starts at a tab edge, N tabs = N pierces).

N-54 (save/reopen job file) is already done in the Sheet Nesting plugin (RN-42, ticked 2026-11-04).

**NT-06 — multi-material from a CSV, Amada machine files** (2026-11-27). The groups mode is now "Multi-material (list / CSV)":
`partsCsv.ts` (`parsePartsCsv`, `groupsFromCsvRows`) reads a CSV parts list - header in any order (Part/File, Qty, Material,
Thickness, optional Rotation/Priority/Due/Sheet), units from the header or the cell (`3 mm`, `1/8"`, `16 ga`), bare numbers in the
job's unit system - and groups it by material + thickness. "Load CSV..." groups the file in one step; a CAD BOM whose material
cells say `SHEET ...` still goes through the old `parseSheetText`. List items resolve to DXFs in the picked folder, then to drawings
added with "Add drawings..." (no folder needed). Each group runs as `groupRunJob`: its own thickness (`JobGroup.thicknessUnit`,
absent = inches) and kerf - the group's own `kerf`, else the selected machine file's row for that material/thickness, else the job's.
The result keeps the kerf per sheet (G-code offsets each sheet by its group's kerf), DXF ZIPs get one folder per group and single
DXF / G-code files a group prefix. `amadaPresets.ts`: Amada fiber laser machine files (LCG/ENSIS/REGIUS, 3015/4020 beds, 3/6/9 kW
cut tables for mild steel, stainless, 5052/6061, 1-25 mm, with assist gas) added from the Machines tab as editable copies -
typical starting values, labelled estimates, not Amada's cutting-condition data. No Amada NC post-processor: the control's own
codes vary by model, so G-code stays on the editable N-42 posts. Tests: `partsCsv.test.ts`, `amadaPresets.test.ts`, and
`sheetNestingMulti.test.ts` (the plugin through its messages with a fake host: CSV with three groups -> nest -> ZIP/G-code).

**N-52** lives in the Sheet Nesting plugin (it owns the Stock on hand model): `packages/plugin-nest/src/remnants.ts` finds the largest rectangle clear of every placed part bounding box per sheet (min side 100 mm, min area 25000 mm2), and "Save offcuts as stock" adds them as qty-1 `Remnant W x H` rows (material/thickness carried, identical ones merged) and takes the inventory sheets the job used out of the list.

**N-42** (`packages/plugin-gcode/src/posts.ts`, commit `58f7720`): post profiles are data (`PostProfileSpec`) with built-ins for generic laser (the old output), generic plasma, LinuxCNC, Mach3/4 and GRBL laser, each round-tripped through `gcodeToEntities`; the Sheet Nesting panel has a Post-processor picker carried on the job. Custom profiles (this pass): **Edit…** beside the picker opens an inline editor prefilled from the selected profile (name, beam on/off, pierce dwell unit, comment style, header lines, program end); saving a built-in makes the user's own copy (`custom-` id, never shadowing a built-in), saving their own replaces it, Delete removes it, up to 20 kept in plugin storage (`Custom.posts`). Every save goes through `validatePostSpec` and stored profiles are re-validated on load (`parseCustomPosts`), so only plain G-code words reach a machine; export resolves built-in, then custom, then the default (`resolvePost`). Open: the older Sheet Metal Nest panel still always uses the default (new functionality ships in Sheet Nesting, raster plan decision 5).

**N-43** (`packages/plugin-gcode/src/preview.ts`): `toolpathPreview(plan.features)` draws a sheet's cut plan as geometry on three layers — `Toolpath Cut` (lead-ins + contours, holes blue, outer profiles green), `Toolpath Rapid` (beam-off travel, red `DASHED`) and `Toolpath Order` (a numbered marker at every pierce) — walking the features exactly as `writeGcode` emits them, so the test runs the real writer and reader and demands the same cut and rapid length. The Sheet Nesting panel's **Toolpath** button (next to G-code, same sheet picker) opens it in a tab of its own (`Toolpath – <sheet>`), so the result drawing is never edited, and reports cuts, pierces, cut length and rapid length. Rapids stay dashed with a whole sheet in view because they carry a per-entity linetype scale sized to the sheet (`toolpathPreviewScale`): the new `linetypeScale` entity field (DXF group 48, AutoCAD's "Linetype scale" property — read from AC1032/other writers, written by the AC1032 writer, editable in Properties, honoured by the canvas, SVG, PDF and EPS). Open: the older Sheet Metal Nest panel has no preview button (new functionality ships in Sheet Nesting, raster plan decision 5), and the preview isn't animated.

**Arc lead-ins** (2026-11-20): Sheet Nesting's G-code options have **Lead-in: Straight / Arc (tangent)**. Arc makes each lead-in a quarter circle of the lead-in length that joins the path tangentially (`buildCutPlan({ leadIn: "arc" })` → `CutFeature.leadInArc`, emitted as G2/G3 with I/J, drawn by the Toolpath preview and counted in the cutting time). It is checked against its own contour - every sample in scrap, nothing of the contour closer than half the clearance a straight edge would give - and falls back to the straight lead-in where it does not fit (small holes) and on contours with tabs (the tab code re-aims and checks a straight lead-in). Default stays Straight, so existing programs are unchanged.

Remaining: a real algorithmic
improvement if jobs need more than ~2000 instances sharing one sheet — done as N-50 (2026-11-20): the candidate search is incremental per sheet and orientation, a placement only touches the frontier of the fill, the cap is 10000 (2000 parts on one sheet: 4.9 s → 0.06 s).

Goal: select parts, enter quantities, nest them true-shape onto any number of sheets drawn from a library of standard sizes, with per-part rotation freedom (locked / 90° / any), part-in-part filling of large cut-outs, and output as a printed/PDF report (cutting time, utilisation, scrap), DXF, and G-code.

## What already exists

| Piece | Where | State |
|---|---|---|
| Nesting engine | `packages/plugin-nest/src/nest.ts` (removed 2026-12-24, RN-90) | Bottom-left-fill on bounding-box candidates; holes ignored; one sheet size; one global rotation mode; 400-instance cap |
| Nest panel | `apps/web/src/plugins/builtins/nestPlugin.ts` | Sheet presets, spacing, "Nest" layer output |
| G-code | `packages/plugin-gcode/src/parse.ts` | Reader only — no writer |
| PDF | `packages/core/src/pdf.ts`, `entitiesPdf.ts` (`PdfBuilder`, `drawEntitiesToPdf`) | Tested, used by the truck planner |
| DXF out | `packages/core/src/dxfExport.ts` (`entitiesToDxf`) | Works |
| Print | `sketchor.ui.print(html, {fileName, pdf})` | On-page preview + PDF autosave to a folder |

Decision: **upgrade `plugin-nest` in place** into "Sheet Metal Nest" rather than adding a second nesting plugin. Keep `nestParts()` as a thin compatibility wrapper so existing tests stay green; migrate persisted state.

## Phase 0 — Foundations

- **N-01 Part extraction with holes.** From the selection, build `{outer, holes[], sourceIds, name}`. A closed shape inside another selected closed shape becomes its **hole**. Open line/arc chains get joined via existing `joinExplode.ts`.
- **N-02 Keep true arcs.** The engine works on flattened polygons (chord tolerance 0.05 mm), but the result stores only a **transform (rotation + translation) per instance**, applied to the original geometry — so DXF/PDF/G-code output keep real arcs/bulges.
- **N-03 Robust polygon ops.** Add `clipper2-js` (Boost license — fine for the public repo) for spacing offsets, Minkowski sums and clean-up, rather than stretching `offset.ts`.
- **N-04 SDK `ui.saveFile(name, data, filters)`.** Plugins have `filesystem.writeFile` but no save dialog. Additive `HOST_API_VERSION` bump; File System Access in the browser, native dialog in Tauri.

## Phase 1 — Engine (`packages/plugin-nest`)

- **N-10 True-shape nesting (no-fit polygons).** Replace bbox candidates with NFP (Minkowski difference) + inner-fit polygon of the sheet, placing on NFP vertices by gravity — the SVGnest/Deepnest approach. NFP cache keyed by (part A, rotation A, part B, rotation B).
- **N-11 Per-part rotation.** Locked `[0]` · 90° `[0,90,180,270]` · Any = step N° (default 15°, down to 1°) plus the part's minimum-bounding-box angle · optional *mirror allowed* flag.
- **N-12 Part-in-part.** After placing a part with holes, each hole (offset inward by spacing) becomes a free region; small parts try holes first. Per-part "allow inside holes" flag + minimum-hole-size threshold.
- **N-13 Multi-sheet stock inventory.** Job stock rows `{size, material, thickness, qty available | ∞, cost}`. When a sheet fills, open the next from inventory; after nesting, re-nest the last sheet on the smallest stock size that fits.
- **N-14 Search.** Quick / Normal / Thorough time budgets: multiple orderings/rotations (GA-lite), keep best, progress messages + cancel. Runs in the plugin worker. Raise the 400-instance cap with a perf test.
- **N-15 Tests.** No overlap + inside-sheet invariants (randomised), hole-fill case, locked rotation respected, inventory limits, unplaced reporting.

## Phase 2 — Panel + canvas output

- **N-20 Panel, 4 tabs.**
  - *Parts*: thumbnail, name, size, area, **qty**, rotation dropdown (Locked / 90° / Any), mirror, in-holes; "Add selection".
  - *Sheets*: standard-size library (same "Manage sizes…" pattern as the truck planner). Seeds: 48×96, 60×120, 48×120 in; 1250×2500, 1500×3000 mm; each with material + thickness. Job picks stock quantities from it.
  - *Settings*: spacing, edge margin, kerf, search mode, gravity direction.
  - *Results*: per-sheet cards + unplaced-parts warning; buttons for DXF / PDF / Print / G-code.
- **N-21 Canvas layout.** Sheets stacked on the `Nest` layer, titled ("Sheet 2/5 – 60×120 10ga A36"), numbered parts, each sheet grouped. Reports reflect the computed nest (truck-planner convention); a **Check nest** action flags overlaps after manual drags.
- **N-23 Manual nesting on the layout tab (2026-11-23).** Every part on the layout is one group (outline, holes, number), so a click picks up the whole part and a drag snaps it to the other parts and the sheet edge, as in Truck Nesting. Turn it with the group's rotate handle (45° steps, Ctrl for any angle) or the panel's **Rotate selected** buttons (90° / 45° either way, or a typed angle). Parts the nester could not fit wait in a **To nest** tray below the sheets; a part deleted from the canvas shows as **Still to nest** with **Put N in tray**. After every edit the canvas is read back (`nestManual.ts`: rigid fit of each part's entities, its sheet by overlap, identical sheets counted ×N) and parts that overlap or stick off the sheet are tinted **red**, parts placed by hand in the margin, on the clamp strip or closer than kerf + web **orange** — host highlight outlines (`HighlightMark.outline` / `tone`), so the flags never enter the undo history. A drawing that stands for identical sheets is headed **CUT ×N** on the canvas, in the panel and in the report (one page per identical group, Qty column). Report, DXF, G-code and toolpath use the canvas as edited. Host fix: a plugin's `document.onChange` now follows the active tab.
- **N-22 Metrics (`metrics.ts`, tested).**
  - *Utilisation* = net part area (outer − holes) ÷ sheet area, per sheet and job total.
  - *Scrap* split into **reusable remnant** (clean rectangle past the last part, above a minimum size) vs **true scrap** — area, weight (area × thickness × density) and cost.
  - *Cutting time* = cut length ÷ feed + pierces × pierce time + rapid length ÷ rapid speed, from an editable **cut table** (material, thickness, feed, pierce time, kerf). Seed values are **marked as estimates** — machine values win. Once Phase 4 lands, time comes from the real toolpath so report and program agree.
  - *Done (Sheet Nesting, 2026-11-20):* time now comes from the real cut plan — `cutTimeSec` (`plugin-gcode/src/preview.ts`) over the same walk `toolpathPreview` and the G-code make (lead-ins, tab restarts, actual rapids, the trip home). Speeds: **Cutting speeds** under Cutting parameters (feed and rapid per minute, pierce seconds, per machine, persisted); a blank field uses the built-in laser estimate, shown greyed in the field (`resolveCutSpeeds`). The table is estimated for any thickness, not only its seed rows (`cutRowForThickness`: log-interpolated feed between rows, proportional past the thickest) — before, 1/8 in (3.175 mm) missed the 3 mm row's 0.05 mm tolerance and every inch-gauge job showed "—". Waterjet / router / other get a time only from their own feed rate (the table is laser data). Shown as a **Cut time** KPI in the panel, a **Cutting time** KPI and a **Cut speeds** header row in the report, per sheet in the stock table; the G-code feed uses the same speeds.

- **NT-05 Bars / Tubes: preview, mitres, report (2026-11-23).** Tube cut rows take a mitre angle at each end (degrees from square; 45 / 45 = frame piece, 45 / -45 = parallelogram; length long point to long point) and the face the mitres run across. `miterNest.ts` plans them: mid-depth lengths into the 1D planner, then each bar sequenced exactly over the pieces and their four orientations (as drawn, end for end, upside down, both) so neighbouring mitres share one cut; pieces that no longer fit go to the next pass; square-ended jobs match `planBars` exactly. Tube-laser time counts the real cuts (shared cuts once) at their length through the profile at that angle (`miterCutLength`). Bars get a saw-time estimate (seconds per cut, per bar loaded). Every bar pattern is previewed in the panel (pieces coloured by label, turned ones marked `*`, trim and drop shaded, **CUT ×N** for repeated patterns), can be drawn to scale on a canvas tab, and printed as a report (HTML + PDF: job header, KPIs with time, stock to get, one drawing + cut list per pattern).

- **NT-06 Bars / Tubes arranged by hand (2026-11-24).** In the cut list, drag a piece along its bar to reorder it, onto another bar to move it, or into the **To cut** tray to take it off (and back from the tray onto any bar); the panel scrolls while dragging near its edge. Click a piece to turn it end for end or upside down. Per pattern: split one bar off a **CUT ×N** pattern to edit it alone, remove a bar (its pieces go to the tray), or add an empty bar of any stock length. The layout is laid exactly as arranged (`layPieces`: no reordering, slanted kerf, shared mitre cuts only where the ends are parallel) and re-costed on every change: yield, buy list, cut and saw / tube-laser time, a bar the pieces overrun is flagged red with how much ("too long by"), pieces on no bar stay in the tray, pieces beyond the order are listed. **Update** recalculates with the hand layout after editing settings; **Re-plan automatically** discards it. The hand layout is saved with the calculator input and used by **Draw on canvas** and **Print report** (an overrun bar prints marked TOO LONG).

## Phase 3 — Report, PDF, DXF

- **Report drawing in ink (2026-11-20):** parts are drawn in the report's black ink whatever colour their file gave them. DXFs exported with AutoCAD colour 7 import as white, and those parts printed as bare part numbers with no outline on the white page. The canvas layout keeps the file's colours.
- **N-30 PDF / print** via `PdfBuilder` + `drawEntitiesToPdf`: cover summary (job, sheets by size, total utilisation, scrap, cutting time, cost) · one page per sheet (drawing with part numbers + part/qty/rotation/area table) · parts summary (ordered vs placed). Same HTML + PDF to `ui.print`, so autosave works for free.
- **N-31 DXF export** per sheet or all sheets in one file; layers `SHEET`, `PARTS`, `HOLES`, `LABELS`, optional `TOOLPATH`; `$INSUNITS` set. Saved through N-04.

## Phase 4 — G-code (writer in `packages/plugin-gcode`)

- **N-40 Toolpath ordering.** Holes before outer, innermost-first for part-in-part, nearest-neighbour between parts; kerf compensation baked into the path (not G41/G42) so any controller works.
- **N-41 Lead-in / lead-out.** Line or arc, default on the longest straight edge from the scrap side; G2/G3 emitted from original bulges.
- **N-42 Post-processor profiles.** Generic laser, generic plasma, LinuxCNC, Mach3/4 — templates for header/footer, torch on/off, pierce dwell (G4), G20/G21, comment style. Editable and persisted.
- **N-43 Output + preview.** One `.nc` per sheet; toolpath preview on the canvas with dashed rapids.
- **N-44 Round-trip test.** Emit → parse with the existing `gcodeToEntities` → compare to the nest within tolerance.

## Phase 5 — Later

Common-line cutting (done, N-51: parts one kerf apart, shared straight edges cut once) · remnant library (done, N-52: an offcut library across jobs, cut from matching offcuts first, updated after cutting) · micro-joints/tabs (done, N-53) · save/reopen nest job file · part priority / due dates (done, N-55: priority + due date per part, nested first, shown in the report).

## Risks

- NFP robustness with arcs and slivers → flatten with fixed tolerance, Clipper clean-up, randomised overlap tests.
- "Any angle" cost explodes → step limit, NFP cache, time budget.
- Seed cut table won't match the real machine → marked as estimate, editable.

## Order of work

N-01 → N-02 → N-03 → N-10 → N-11 → N-13 → N-20/21/22 → N-12 → N-30/31 → N-40–44.

## Open questions (needed before Phase 4)

1. Laser, plasma or waterjet? (lead-ins, pierce handling, seed cut table)
2. Which controller/post dialect? (first real profile)
3. Default units — inches + US sheet sizes, or mm?
