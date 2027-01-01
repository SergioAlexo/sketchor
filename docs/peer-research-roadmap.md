# Peer Research Roadmap — what FerroCAD, SolidCraft and FreeCAD can teach Sketchor

**Goal:** take the ideas from three other open-source CAD projects that would make
Sketchor better, check each against what Sketchor already does, and turn the ones
that survive into buildable items in this repo's style (pure core function + test,
`Command`s through the bus, tool only collects picks).

Written 2026-11-30 against `main`-line branch @ `f5b2d81`. Sources read at:

| Project | Commit | What it is | Licence |
|---|---|---|---|
| [ferrocad/ferrocad](https://github.com/ferrocad/ferrocad) | `8b39b09` (2026-12-01) | Rust/GPUI reimplementation of FreeCAD's `App` core behind the unchanged `FreeCAD` Python API; own pure-Rust sketch solver | LGPL-2.1 |
| [tangency-labs/solidcraft](https://github.com/tangency-labs/solidcraft) | `f076335d` (2026-12-01) | Parametric 3D CAD in pure Rust; own sketch solver, desktop + browser, headless CLI and MCP server | MIT OR Apache-2.0 |
| [FreeCAD/FreeCAD](https://github.com/FreeCAD/FreeCAD) | `15d345d` (2026-11-30) | The reference open-source parametric CAD. Read: `Mod/Sketcher`, `Mod/TechDraw/App`, `Mod/Draft`, `Mod/CAM/Path/{Dressup,Op}`, `Mod/Part/App/Geometry.cpp` | LGPL-2.1-or-later |

Every item below cites the source file it came from, so whoever builds it can read
the original. Nothing here was taken from memory alone: each feature was found in the
source at the commit above, and each "Sketchor lacks it" claim was checked against
this repo (file named in the item).

### Licence rules for borrowing

Sketchor is AGPL-3.0-or-later. MIT/Apache-2.0 (SolidCraft) and LGPL-2.1-or-later
(FreeCAD, FerroCAD) code may be ported into AGPL code with attribution in
`NOTICE.md`. Two exceptions:

- **`packages/embed` is MIT** (E-08). Nothing ported from FreeCAD or FerroCAD may
  land there; SolidCraft-derived code may, with its MIT notice.
- Hatch-pattern numbers stay clean-room (plan §0.9) whatever the source.

Prefer porting *algorithms* (most of the solver items cite published papers) over
copying code; the TypeScript has to be rewritten anyway.

### IDs

New prefixes, checked unused across `docs/`, `CLAUDE.md` and `README.md`:
**AG** agents and automation · **SK** solver and sketching · **DR** drafting and
annotation · **IO** formats · **MF** manufacturing · **QA** quality and platform ·
**UX** interface. Reference them in commits (`SK-01: autoscale on the first
dimension`) and tick them off in the progress log.

### Progress log

| Date | Items | Notes |
|---|---|---|
| 2026-12-25 | **AG-02** follow-up | The MCP `render` tool returns PNG as well as SVG, and the CLI writes `.png` (`render2d/raster.ts`, pure TypeScript). Lettering is a stroke font in capitals, Latin and Cyrillic; the reply names characters it cannot draw. Driven over stdio, not from a real MCP client. |
| 2026-12-25 | **UX-01** follow-up | Mesh notes, sketch-code errors, `.pat` and theme or pack file problems are in Ukrainian and Spanish. Translations are machine-made and unreviewed. |
| 2026-12-24 | **MF-01** follow-up | `dogbone 6` / `tbone 6`, or Properties with several objects selected, joins a closed loop of lines and arcs and relieves it in one undo step (constraints on the lines are expected to be lost, as with Join). Dogbone checked in a browser. |
| 2026-12-24 | **AI-01** (README roadmap item 1) | Assistant panel in the app (`core/src/assistant`, `apps/web/src/assistant`): Claude API with the user's own key; tools work on a scratch copy and end in one dashed proposal; Accept is one undo step and is refused when the drawing changed underneath. Checked in a browser against a mocked API only; no real API call has been made. |
| 2026-12-24 | **UX-01** last part | The Properties panel, the pallet and truck planners and core messages with values are in Ukrainian and Spanish; plugin panels follow the app's language. Printed sheets and reports stay in English. Mesh-import notes, sketch-code errors and `.pat` / theme-file warnings are still English. |
| 2026-12-24 | **T-45** follow-up | Custom properties another program adds to a DXF written by Sketchor are kept. |
| 2026-12-24 | **SK-14** follow-up | The formulas of a curve can be edited after drawing (Properties, "Formulas"): it is redrawn where it stands, turned and scaled the same way. A hand-edited curve is refused. |
| 2026-12-24 | **UX-01** done | English, Ukrainian and Spanish (`apps/web/src/i18n`): follows the system language, changed in the theme menu, no reload. Two tests guard it: every message exists in all three, and no new hard-coded English. Translations are machine-made and unreviewed. Still English: the Properties panel (being edited), the pallet and truck planners, default file names, and some core messages that contain values. |
| 2026-12-24 | **SK-10** done | The earlier probe looked at triangles only; tangent joints were the real failure. Tangency at a shared point is now a statement about directions there (`solver/tangentJoints.ts`): slot edits drop from about 60 iterations to about 9, flips from 86 to 7 in 600 trials. |
| 2026-12-24 | **SK-11** done | A solve that stops short, or whose edit was large enough to land elsewhere, is redone by shrinking every residual in 16 steps; contradictory sketches are recognised by their flat error and do not walk (the cost that sank the first attempt). `signal`, `maxParameters` and a 250 ms drag budget (`tools/dragSolve.ts`). With SK-10: 9,069 random edits, failures 1,046 to 10, flips 127 to 4 (`flips.test.ts`). |
| 2026-12-24 | **DR-04** done | Pure TS, no wasm rebuild needed. See F-07 in `cad-fidelity-plan.md`. |
| 2026-12-24 | **SK-07** done | Every virtual sharp now shows faint dashed extension lines from the cut legs (screen only, not exported). |
| 2026-12-24 | **SK-09** done | A mirror can be kept linked (press K while mirroring; off by default) and follows its originals and the line it was picked on; a grid can take its column direction from a line and keeps following it (no sketch constraints are added for such a grid). |
| 2026-12-23 | **SK-09** path arrays | An array along a path made with `keep` is now recorded too: its copies follow the originals and the path, and the pattern panel changes the count, spacing and alignment. With the default `replace` the copies stay plain (there is no original left to follow). |
| 2026-12-23 | **MF-01** follow-up | Dogbones now relieve corners beside arc legs too (measured between tangents; the arc is trimmed on its own circle). T-bones stay on straight edges. |
| 2026-12-23 | **QA-02** follow-up | A hatch now has an area (islands out per its style, edges exact): Properties, `measure`, `inspect` and area fields show it - found by writing the hatch reference case, which got none. |
| 2026-12-23 | **SK-02** follow-up | The gap and lean tolerances of Validate sketch are now editable in the panel (kept for the session, used by `autoconstrain` too). Not checked in the browser. |
| 2026-12-23 | **IO-01**, **IO-02** follow-up | FreeCAD B-splines (non-periodic) import as exact splines; KiCad slotted holes import as closed slot outlines. Both tested on hand-written files only. |
| 2026-12-23 | **SK-09** spacing modes | Grid patterns can spread over a total size and put copies on both sides of the originals (two checkboxes in the panel). Still not done: picked direction lines, mirrors and path arrays as records. |
| 2026-12-23 | **SK-10** not started | Probed first: a triangle on a fixed base with both side lengths changed by up to 10x at once, 423 random trials - no mirror flips and no failed solves. Like SK-11 it needs a real failing sketch before a seeding pass earns its complexity. |
| 2026-12-23 | **AG-03** follow-up | The plugin sandbox boundary now runs `validateCommand` too. Found on the way: a NaN coordinate passed validation (bounds skip it), so entity numbers are now checked one by one. |
| 2026-12-23 | **SK-13** done | A 300-line connected sketch took 323 ms (150 ms already solved), over the 50 ms target. Components of 120+ free parameters now use a skyline Cholesky and a sparse row reduction (`solver/sparse.ts`): 85 ms / 17 ms; redundant constraints are read off the reduction's dependencies. The whole core suite passes with the sparse path forced on. A first solve of 300 lines is still above 50 ms. |
| 2026-12-23 | **SK-09** done | Every pattern is recorded in a `patterns` table (`patternRecord.ts`): the Pattern panel updates its count and spacing in place (copies keep their ids, a deleted copy stays deleted), Explode forgets it, copies follow edits to the originals, and the record survives DXF. Sketch-mode constraints are re-made on update. Not done: SolidCraft's extent / centred distance types, picked direction lines, mirrors and path arrays. |
| 2026-12-23 | **SK-08** done | Constraint kind `rigid` (button in the Constraints panel): the members share three unknowns, so the group solves as one body and other constraints may still reference its members; moving or turning one member carries the rest, reshaping one changes the group's shape. No separate frame line and no special handling of dimensions inside the group. |
| 2026-12-23 | **AG-02**, **QA-02** follow-up | MCP `measure` tool (length, area, bounds and totals by id); reference cases can carry constraints (`commands.json`, expected DOF) - added a constrained rectangle and a parameters case. |
| 2026-12-23 | **SK-07** polyline corners | Rounding a polyline corner now moves constraints and dimensions on it to a virtual sharp (held by `point-on-curve` with a new `segment` field naming the leg) and renumbers the references to later vertices - before this they silently held the wrong corner. No extension lines are drawn to the point. |
| 2026-12-23 | **SK-14** done | A curve from formulas keeps them (`equation` on the spline, carried by the native format, sketch-code edits and AC1032) and is redrawn in the same undo step when a variable it uses changes - also after it was moved, turned, scaled or mirrored; a hand-edited curve is left alone. The formulas cannot yet be edited after drawing. |
| 2026-12-23 | **DR-02** done | Fields also work in TEXT and MTEXT (canvas, SVG, PDF, EPS, both DXF writers), take a unit (`{{obj:id.area:m}}`), follow a paste, and survive an AC1032 round trip (`field=` XDATA); `arealabel` uses the drawing's unit. R12 files keep only the number. |
| 2026-12-22 | **SK-07** partial | `virtualSharp.ts` (2 tests): when a fillet or chamfer between two lines cuts a corner that a dimension or constraint uses, a construction point stays at the old corner on both extensions and the references move to it; the old corner joint is dropped either way. Two-line fillet and chamfer only (not polyline corners); no extension lines are drawn to the point; fillet checked in the app. |
| 2026-12-22 | **DR-02** partial | `dimensions/objectFields.ts` (2 tests): `{{obj:<id>.area|length|radius|name}}` in leader text, filled at layout time (canvas and exports), and the `arealabel` command for the selection. Leaders only (not TEXT / MTEXT), mm and mm² only; a label pasted with its shape follows the copy. A reopened DXF keeps the number, not the field. |
| 2026-12-22 | **QA-04** done | `profile.ts` (2 tests): off-by-default spans around solve, DXF parse/write, hatch fill, boundary detection and frame render; `window.sketchor.profile(true/false)` and CLI `--profile trace.json` give a Chrome trace. Kept in memory only. |
| 2026-12-22 | **SK-14** partial | `equationCurve.ts` (2 tests) and the `eqcurve x(t) ; y(t) ; from ; to` command: samples the formulas (drawing variables allowed) and fits one spline. The formula is not kept on the spline, so changing a variable does not re-draw it. |
| 2026-12-22 | **DR-03** done | `dimensions/weld.ts` (4 tests): dimension kind `weld` with fillet / square / single-V on arrow and other side (ISO 2553 B / AWS placement), size, length, all-round, field flag and tail; `weld` command, Properties text field; exports as plain geometry (no DXF weld entity). ISO 2553 system A (dashed line) not offered. Checked in the app. |
| 2026-12-22 | **SK-11** not kept | Tried stepping changed values in 2/4/8/16 steps and did not keep it: conflicting and hard-to-reach sketches look the same to the solver, so over-constrained drawings paid many extra solves (the fuzz suite went from 65 s to 465 s) and redo no longer matched. Needs a real failing sketch first. Cancel and size limits not started. |
| 2026-12-22 | **QA-02** done | `fixtures/reference/<case>/{recipe.sk, expected.json}` with a vitest runner: areas, lengths, bounds and counts worked out by hand (3 cases to start: plate with hole, triangle, arcs). No solver, hatch or fillet cases yet. |
| 2026-12-22 | **AG-04** partial | Part 1 of 2: `window.sketchor.commands()` / `execute()` / `inspect()` answer like the MCP tools (checked in the app). The desktop loopback channel and `mcp --connect` are not built - they need a security decision (a local port that can drive the app). |
| 2026-12-22 | **SK-06** done | `dragConstraints` (2 tests): releasing a grip in Sketch mode with AUTOCON on ties the dropped point (coincident, midpoint or on-curve) in the same undo step; Ctrl drops it free; checked in the app. The snap marker is the preview - no separate constraint glyph while dragging. |
| 2026-12-22 | **SK-12** done | `configurations` table and `configurations.ts` (3 tests): save the current parameter values as a named row, activate it in one undo step; Variables panel section; kept in the native format and AC1032 DXF; CLI `convert --configuration <name>` / `--each-configuration "{name}.dxf"`. |
| 2026-12-22 | **SK-15** done | Rectangle tool has two more Tab modes: rounded (typed radius; one closed polyline with quarter-arc bulges) and frame (typed thickness; outer and inner outline in one undo step). `roundedRect` / `insetRect` in `shapes.ts` (3 tests); checked in the app. No radius constraints are added in Sketch mode. |
| 2026-12-22 | **IO-02** done | `core/kicad` (4 tests): Edge.Cuts lines, rectangles, arcs (KiCad 5 and 6+ forms), circles, polygons and Béziers, board level and in footprints, joined within 0.01 mm; pad and via drills as circles on DRILLS. Open, drag-drop, overlay and CLI. Slotted holes are only counted. Tested on hand-written files, not one saved by KiCad. |
| 2026-12-22 | **IO-01** done | `core/fcstd` (3 tests): every sketch of an .FCStd on its own layer with lines, arcs, circles, ellipses, points, construction flags, and coincident / H / V / parallel / perpendicular / tangent / equal / point-on / symmetric / block / radius / diameter / distance / angle constraints (axes and origin become fixed construction geometry). Open, drag-drop, overlay (geometry only) and `sketchor` CLI. Lengths and radii arrive as driving dimensions (2026-12-23), angles as plain constraints; 3D placement is not applied; B-splines are skipped. Tested against hand-built XML only, not a file saved by FreeCAD. |
| 2026-12-22 | **SK-16** done | `axisAlignment.ts` (2 tests): replaces horizontal / vertical with parallel within each direction and one perpendicular between them, so the sketch can rotate without changing shape; button in the Constraints panel (selection or whole sketch, one undo step). |
| 2026-12-22 | **QA-03** done | `fuzz.test.ts`: seeded random edit sequences (including constraints and validate-sketch fixes) must undo and redo exactly, random drawings survive the native and DXF round trips, and trim / split / extend / offset / fillet never throw or return non-finite numbers. No defects found on the first run. |
| 2026-12-22 | **MF-01** done | `cornerRelief.ts` (5 tests): dogbone and T-bone arcs through the inside corners of a closed polyline read as a pocket; Properties has a cutter diameter with Dogbone / T-bone buttons. Lines only (corners beside arc legs are left); rectangles drawn as four separate lines must be joined first. |
| 2026-12-22 | **AG-03** done | `commandCatalogue.ts`: description and JSON Schema per command (`commandSchema`), `validateCommand` (names the bad field; entities must have a known type and finite geometry), used by the CLI and MCP. Schemas are hand-written and type-checked for completeness rather than generated; record bodies (constraint, table record, layout) are only checked to be objects, and the plugin RPC boundary does not use it yet. |
| 2026-12-22 | **AG-02** done | `sketchor mcp` (`packages/cli/src/mcp.ts`, 4 tests): stdio JSON-RPC written by hand (no SDK dependency); tools list/describe commands, execute, batch with rollback and dry run, get/apply code, inspect, set_param, render (SVG), undo/redo, new/open/save inside `--allow-path`; an agent guide resource. Not done: a `measure` tool, PNG render, tried against a real MCP client. |
| 2026-12-22 | **AG-01** done | `packages/cli` (`@sketchor/cli`, 5 tests): `run` / `apply` / `code` / `convert` / `inspect` / `commands` over core; a failing step names itself, exits 1 and writes nothing. Import-to-document moved into core (`importDocument.ts`) so app and CLI load files the same way. AG-03 has its first half (`commandCatalogue.ts`: a description per command type, enforced by the type system); JSON schemas and `validateCommand` are still open, so a script step is only checked for a known type. Not published to npm. |
| 2026-12-22 | **SK-02** done | `sketchAnalysis.ts` (3 tests): ends that meet within 0.01 mm, lines within 1° of horizontal / vertical, equal lengths and radii (optional, not part of Fix all) and zero-size geometry, leaving out what existing constraints already say. Constraints panel "Validate sketch" (per kind or Fix all, one undo step, over the selection or the drawing); command `autoconstrain`. Verified in the dev server. Tolerances are not yet editable. |
| 2026-12-22 | **SK-05** done | Constraints take `active: false` (left out of solving, dry runs and profile health) and `hidden: true` (no glyph), toggled per row in the Constraints panel through the new `update-constraint` command; both survive DXF. |
| 2026-12-22 | **SK-04** done | `dimensions/repoint.ts` (6 tests): trim, split, join and explode re-point associative dimensions in the same undo step; a reference with nowhere to go becomes a free point where it was, and a driving dimension that lost one becomes a reference. Fillet and chamfer are left to SK-07. |
| 2026-12-01 | **QA-01** done | `io/recovery.ts` (6 tests) + `RecoveryBanner`: every 10 s (and when the page is hidden) each dirty tab whose revision changed is written to IndexedDB as format-v3 JSON, and removed again on save or close; a launch offers snapshots whose writing window stopped beating for 60 s as "(recovered)" unsaved tabs (Restore / Discard), never over the file. A tick only deletes what it wrote itself, 3D and block-editor tabs are skipped, drawings over 250,000 entities or 64 MB are not kept. Serialising is on the main thread (not a worker) - the entity cap is the guard; a worker is the follow-up if that proves slow. |
| 2026-12-01 | **SK-01** done | `dimensions/autoscale.ts` (4 tests): in Sketch mode, typing the value of the only scale-defining dimension (a driving length/radius/diameter; no other distance or radius constraint, no `fix`, not an angle) scales every entity of its space about the drawing's centre and records the value, in one undo step; reference-less dimensions move with the geometry without growing their text. `autoscale off` / `autoscale on` on the command line (document setting, absent = on). The value box itself shows no hint yet that the whole sketch will scale. |
| 2026-12-01 | **SK-03** done | `profileEnds.ts` (4 tests): every end of an open line, arc, polyline, spline or partial ellipse is open (touches nothing), untied (touches another curve's end or body by position only) or tied (coincident / point-on-curve / midpoint constraint). The connectivity toggle now draws a red dot per open end and an amber ring per untied end, and the status bar counts them; the old whole-entity blue tint is gone. Not yet fed into SK-02, nesting or G-code. |
| 2026-12-01 | **DR-01** done (as D-01) | Built under the fidelity plan's D-01 id, with Sketchor's own TrueType reader (`packages/core/src/ttf.ts`) rather than opentype.js: letter outlines for laser SVG and user-loaded fonts (`f0a96a1`), `TXTEXP` explodes text to outlines or strokes (`df84ecd`), user-loaded SHX fonts (`c9f7415`, `06b8027`), loaded fonts in PDF/EPS (`734e67f`). *Open (tracked on D-01):* big fonts; not yet checked with real font files. |
| 2026-12-01 | **SK-09** partial | `66935e5` (T-46, `associative.ts`): in Sketch mode, pattern copies stay tied to their originals by constraints. *Not done:* the stored pattern record with editable quantity/spacing/extent/centre that regenerates copies and keeps their ids, live direction references, Explode pattern. |
| 2026-11-30 | — | Roadmap written. |

---

## 1. What each project is, and where Sketchor already stands

**FerroCAD** proves FreeCAD's public Python API can run on a new core. For a 2D
sketcher the useful parts are its solver (`crates/ferrocad_sketch_solver`, ~2.1k
lines: Levenberg–Marquardt on analytic residuals, Gram–Schmidt rank analysis in
constraint order, islands, soft drag priors), its storage decision for constraints
(stable sketch-local ids `g1, g2…` instead of positional indices, so deleting
geometry never re-targets a constraint — `docs/developer/workbenches/sketch-constraints.md`),
and its candid list of FreeCAD's UX failures
(`docs/project/ideation/freecad-pain-points.md`).

**SolidCraft** is the most directly useful: its sketch crate (`crates/sketch`, ~57k
lines) is far ahead of both others on solver robustness, and its automation story
(one command registry behind the UI, JSON scripts, CLI, MCP server, browser API) is
exactly what Sketchor's "designed for AI integration" promise still lacks.

**FreeCAD** is the feature reference: Sketcher's analysis and editing tools,
TechDraw's annotations and hidden-line projection, Draft's labels and text, CAM's
dressups.

**Already in Sketchor — do not rebuild** (checked; most of these the three projects
also have):

| Idea in the sources | Sketchor already has it |
|---|---|
| Own LM solver instead of PlanGCS (FerroCAD, SolidCraft) | `packages/core/src/solver/` — same decision, made 2026-09-22 |
| Split the sketch into independent islands (all three) | `solve.ts` `components()` (K-02, union-find) |
| DOF / redundant / conflicting diagnosis (all three) | `solve.ts`, status bar, constraint panel |
| Drag that never fights hard constraints (FerroCAD `SoftPrior`, SolidCraft `cursor.rs`) | two-pass drag-solve (`solveSilently({drag})`) |
| Trim/split keep constraints (FreeCAD `SketchObject::trim`) | T-46 `trimConstraints.ts` |
| Inference while drawing (FreeCAD auto-constraints) | T-43 `inference.ts` |
| Driving vs reference dimensions (FreeCAD `isDriving`) | T-42 / D-02b |
| Kerf, lead-ins, holding tabs, common-line cuts (FreeCAD CAM `Tags`, `Profile`) | `packages/plugin-gcode` |
| GD&T frames, balloons, leaders, centre marks, layouts, title-block fields (TechDraw) | D-05..D-07, L-xx |
| Theme tokens as the one colour source (FerroCAD `ferrocad_theme`) | `theme.ts` |

---

## 2. Summary

Sizes as in the other plans: **S** ≤ 2 days · **M** ≤ 1 week · **L** 1–3 weeks.

| ID | Item | Pri | Size | From |
|---|---|---|---|---|
| **AG-01** | Headless CLI over `@sketchor/core` (open, run code/commands, export) — ✅ 2026-12-22 | P1 | M | SolidCraft |
| **AG-02** | MCP server for AI agents — ✅ 2026-12-22 | P1 | L | SolidCraft |
| **AG-03** | Command catalogue with JSON schemas — ✅ 2026-12-22 | P1 | M | SolidCraft |
| **AG-04** | Bridged mode: agent drives the open desktop/browser tab — 🟡 2026-12-22 | P2 | M | SolidCraft |
| **SK-01** | Autoscale the sketch on its first dimension — ✅ 2026-12-01 | P1 | S | FreeCAD |
| **SK-02** | One-shot auto-constrain + "Validate sketch" for imported geometry — ✅ 2026-12-22 | P1 | M | FreeCAD |
| **SK-03** | Profile health: open vs untied ends (replaces the stale R2 hint) — ✅ 2026-12-01 | P1 | S | SolidCraft |
| **SK-04** | Dimensions re-associate after trim/split/fillet — ✅ 2026-12-22 | P1 | M | FreeCAD |
| **SK-05** | Inactive and hidden constraints — ✅ 2026-12-22 | P2 | S | FreeCAD |
| **SK-06** | Constraint suggestions while dragging a grip — ✅ 2026-12-22 | P2 | S | FreeCAD |
| **SK-07** | Virtual sharps: fillets keep the corner dimensions measured to — ✅ 2026-12-24 | P2 | M | SolidCraft |
| **SK-08** | Rigid groups (constrain an imported logo or text as one body) — ✅ 2026-12-23 | P2 | M | FreeCAD |
| **SK-09** | Associative patterns and mirrors with editable parameters — ✅ 2026-12-24 | P2 | L | SolidCraft |
| **SK-10** | Constructive seed before LM (fewer flips, faster) — ✅ 2026-12-24 | P2 | L | SolidCraft |
| **SK-11** | Continuation, cancel and size limits for hard solves — ✅ 2026-12-24 | P2 | M | SolidCraft |
| **SK-12** | Configurations (named parameter sets, batch export) — ✅ 2026-12-22 | P2 | M | SolidCraft |
| **SK-13** | Sparse normal equations for very large components — ✅ 2026-12-23 | P3 | M | SolidCraft |
| **SK-14** | Equation curves (splines from formulas) — ✅ 2026-12-23 | P3 | M | SolidCraft |
| **SK-15** | Rounded and framed rectangles — ✅ 2026-12-22 | P3 | S | FreeCAD |
| **SK-16** | Remove axis alignment (make a constrained sketch rotatable) — ✅ 2026-12-22 | P3 | S | FreeCAD |
| **DR-01** | TrueType/OpenType text to exact outlines (closes D-01) — ✅ 2026-12-01 as D-01 | P1 | M | SolidCraft, FreeCAD |
| **DR-02** | Object fields and area labels (live length/area in text) — ✅ 2026-12-23 | P2 | M | FreeCAD |
| **DR-03** | Weld symbols (ISO 2553 / AWS A2.4) — ✅ 2026-12-22 | P2 | M | SolidCraft, FreeCAD |
| **DR-04** | Hidden-line projection of 3D models to 2D views (closes F-07) — ✅ 2026-12-24 | P2 | L | FreeCAD, SolidCraft |
| **IO-01** | FreeCAD `.FCStd` sketch import, constraints included — ✅ 2026-12-22 | P2 | M | FreeCAD, FerroCAD |
| **IO-02** | KiCad board outline import — ✅ 2026-12-22 | P3 | M | SolidCraft |
| **MF-01** | Dogbone / T-bone corner relief for CNC routers — ✅ 2026-12-22 | P2 | M | FreeCAD |
| **QA-01** | Crash recovery for unsaved drawings — ✅ 2026-12-01 | P1 | M | SolidCraft |
| **QA-02** | Reference corpus with analytic expected values — ✅ 2026-12-22 | P2 | S | SolidCraft |
| **QA-03** | Seeded fuzzing of geometry ops and command sequences — ✅ 2026-12-22 | P2 | M | SolidCraft |
| **QA-04** | Opt-in profiler with Chrome trace export — ✅ 2026-12-22 | P3 | S | SolidCraft |
| **UX-01** | Localisation — ✅ 2026-12-24 | P2 | L | SolidCraft, FreeCAD |

---

## 3. Agents and automation (AG)

Sketchor's AI surface today is `window.sketchor.toCode()` / `applyCode()` inside a
running page. There is no CLI, no MCP server and no command catalogue (checked:
no `mcp`/`bin` anywhere outside `node_modules`). SolidCraft's whole automation story
rests on one fact Sketchor already has — every change is a serializable command —
so most of this is plumbing.

### AG-01 · Headless CLI — **P1, M**

**From:** SolidCraft `docs/scripts.md` (a script is a JSON list of the same commands
the UI runs; `solidcraft-cli run script.json --out part.step`; stops at the first
failing step and exits 1 without writing; `--results` prints each step's result and
the failing step's number, command and error).

**Do:** `packages/cli` (`@sketchor/cli`, Node, depends only on `@sketchor/core` —
core is framework-free, so this needs no browser):

```
sketchor run script.json --in part.dxf --out part.dxf [--results] [--format dxf-r12|dxf|svg|svg-laser|pdf|eps]
sketchor code part.dxf                 # print sketch code
sketchor apply edit.sk --in part.dxf --out part.dxf
sketchor convert a.svg b.dxf
sketchor inspect part.dxf --json        # entities, layers, bbox, DOF, solve verdict
```

A script is `{"commands": [Command, …]}` or sketch code. `--script-relative` resolves
paths against the script (SolidCraft's rule). One step = one `bus.execute`; a failing
step leaves nothing written. Image entities and anything needing `DOMParser`
(`svg.ts`) need a Node shim — list them and test that the CLI reports, not crashes.

**Done when:** `cli.test.ts` runs a script end to end (DXF in → commands → DXF out →
re-read, geometry compared), a failing step exits non-zero with the step number, and
every exporter is reachable.

### AG-02 · MCP server — **P1, L** (needs AG-01, AG-03)

**From:** SolidCraft `docs/mcp.md` (stdio JSON-RPC; an agent "models exactly like a
person does: every tool runs engine commands … and never opens a dialog"; failures
leave the design unchanged; `batch` with `rollback`/`dry_run`; file access limited to
allowed folders).

**Do:** `sketchor mcp` (in `packages/cli`) over one headless session. Tools:

| Tool | Does |
|---|---|
| `list_commands`, `describe_command` | the AG-03 catalogue |
| `execute`, `batch {rollback=true, dry_run}` | `bus.execute` / one undo step; a batch that fails rolls back |
| `get_code`, `apply_code` | the existing two-way sketch text, with its line-level errors |
| `inspect` | entities, layers, tables, constraints, DOF, conflicts |
| `measure` | length/area/perimeter of entities or a region (`curveMeasure.ts`, `regions.ts`) |
| `set_param` | T-45 parameters (and SK-12 configurations) |
| `render` | SVG of the drawing or a window (PNG later via a wasm rasteriser) |
| `open`, `save`, `export`, `undo`, `redo` | file tools, paths checked against `--allow-path` |

Use the official TypeScript MCP SDK. Ship a short agent guide (sketch code grammar,
units, the "select then constrain" model) as an MCP resource.

**Done when:** a scripted MCP session (spawned server, JSON-RPC over stdio) draws a
constrained bracket, exports DXF, and the DXF re-imports with the same geometry;
paths outside `--allow-path` are refused.

### AG-03 · Command catalogue with JSON schemas — **P1, M**

**From:** SolidCraft `list_commands` / `describe_command` (every command's parameters
with a JSON Schema; a call is checked against it before anything runs).

**Do:** generate `commands.schema.json` from the `Command` union (the precedent is
`tools/gen-theme-schema.mjs` → `theme.schema.json`), plus a hand-written one-line
description per command type. `validateCommand(value)` in core, used by AG-02 and by
the plugin RPC boundary. A drift test fails when a `Command` type has no schema entry
(the same shape as `commands.test.ts`'s `CASES` table).

### AG-04 · Bridged mode — **P2, M** (needs AG-02)

**From:** SolidCraft `docs/browser-api.md` (`window.solidcraft.commands()/execute()/inspect()`
on the same undo history) and the `--connect` MCP mode (drive the open app so the
user watches).

**Do:** (1) extend `window.sketchor` with `commands()`, `execute(command)`,
`inspect()` — same results as the MCP tools. (2) Desktop: a loopback control channel
in the Tauri shell, **off by default**, with a per-launch token; `sketchor mcp
--connect` forwards tool calls to the active tab, one undo step per agent call.

---

## 4. Solver and sketching (SK)

### SK-01 · Autoscale on the first dimension — **P1, S**

**From:** FreeCAD `Sketcher/Gui/EditDatumDialog.cpp` + `SketchObject::getSingleScaleDefiningConstraint()`.
When the sketch has exactly one scale-defining dimension (any dimensional constraint
except an angle), no external geometry and no blocked geometry, setting its value
scales the *whole* sketch about its centre by `new / old` instead of stretching one
edge.

**Why:** the Onshape/FreeCAD habit — sketch the shape roughly, type the first real
size, and everything comes out in proportion. Sketchor's quick edit (T-08) and
double-click value box (T-42) move only the dimensioned geometry. Not present
(checked: no `autoscale` in the repo).

**Do:** `autoscaleCommands(doc, dimId, newValue)` in `dimensions/drivingEdit.ts`
returning one `scale` of every unfixed entity in the sketch (respecting
`activeSpace`) plus the value change; the value box offers it when the rule holds
(Sketch mode only, a setting to turn it off, as FreeCAD has).

**Done when:** a tested rule (one length dim → scales; a second length dim, a `fix`,
or an angle-only sketch → does not), one undo step, and the solver verdict unchanged.

### SK-02 · One-shot auto-constrain + "Validate sketch" — **P1, M**

**From:** FreeCAD `Sketcher/App/SketchAnalysis.h`: `detectMissingPointOnPointConstraints`
(with a tolerance), `detectMissingVerticalHorizontalConstraints(angleprecision = π/8)`,
`detectMissingEqualityConstraints`, `detectDegeneratedGeometries`/`removeDegeneratedGeometries`,
`getOpenVertices`, and `autoconstraint()` which applies them in one go.

**Why:** a DXF from a laser shop arrives with no constraints. Sketchor only infers
constraints for geometry a drawing tool just made (`tools/autoConstrain.ts` checks
`DRAWING_TOOLS.has(app.tool)`), so an imported drawing can only be constrained by
hand.

**Do:** generalise `inferConstraints` with `{ tolerance, angleTolerance }` and a
whole-selection mode; `analyseSketch(doc, ids, opts)` → findings by kind (missing
coincident / H / V / equal, degenerate, open ends from SK-03). Panel "Validate
sketch" (constraints panel tab): per-kind counts, *Fix all* or *one by one*, each one
batch. Command line `autocon` / `validate`.

**Done when:** idempotence (CLAUDE.md scan-and-fix rule): apply all, rescan, nothing
left; undo restores; a rotated-by-0.1° rectangle gets H/V only within the angle
tolerance.

### SK-03 · Profile health: open and untied ends — **P1, S**

**From:** SolidCraft `crates/sketch/src/ends.rs`: an **open end** touches no other
profile curve; an **untied end** touches one only by position — "the loop closes now,
but nothing keeps it closed when a dimension changes".

**Why:** Sketchor's connectivity hint (`connectivity.ts`, R2) predates the solver — its
tooltip in `App.tsx` still says "no solver yet" — and it only looks at lines and arcs,
so a polyline, spline or ellipse arc with a free end is never flagged.

**Do:** `profileEnds(doc, tol)` in core over every open curve kind (through the kind
registry's endpoints), classifying open / untied / tied (tied = coincident, shared
polyline vertex, point-on-curve, midpoint). Replace the R2 overlay: red dot open,
amber ring untied. Feed SK-02 and the nesting/G-code "is this part closed?" checks.

### SK-04 · Dimensions re-associate after topology edits — **P1, M**

**From:** FreeCAD TechDraw `DimensionAutoCorrect.cpp` + `GeometryMatcher.h`: when a
dimension's reference no longer resolves, find the geometry that matches the old one
and re-point it.

**Why:** the T-46 log says it plainly: "associative dimension `refs` on the trimmed
entity are not re-pointed". Trim, split, fillet, join and explode replace entities,
so every associative dimension on them silently becomes non-associative.

**Do:** `repointDimensionRefs(oldEntities, newEntities, dims)` in
`dimensions/edit.ts`: a ref to a point follows the piece that still has that point
(same rule `trimConstraints.ts` uses for constraints); a ref to a whole curve follows
the piece on the same carrier (same line / same circle). Unmatched refs drop and the
dimension keeps its `defPoints` (today's behaviour). Wire it into the same batch as
T-46.

### SK-05 · Inactive and hidden constraints — **P2, S**

**From:** FreeCAD `Sketcher/App/Constraint.h` (`isActive`, `isVisible`,
`isInVirtualSpace`), `SketchObject::setActive/toggleActive`.

**Why:** "what if I drop this one?" without deleting it; hiding busy glyphs per
constraint, not only all-or-nothing. Sketchor's `Constraint` has neither flag.

**Do:** optional `active?: false`, `hidden?: true` on constraints; the bus passes
only active ones to `solveSketch`; the panel greys inactive rows. New command
`update-constraint` → add to `commands.test.ts` `CASES`; carry both flags in the
`SKETCHOR_DATA` record with a round-trip test (`dxfw/sketchorRoundTrip.test.ts`).

### SK-06 · Constraint suggestions while dragging — **P2, S**

**From:** FreeCAD `Sketcher/Gui/DrawSketchHandlerDragAutoConstraint.{h,cpp}` (new in
2026): after the cursor dwells during a drag, suggest coincident / point-on-object
constraints for the dragged element and create them on release.

**Do:** in the select tool's grip drag (Sketch mode, AUTOCON on): when the grip snaps
to an endpoint or onto a curve, show the inference glyph; on release append the
`inferConstraints` result for that one point to the same `update-entity` batch. Ctrl
suppresses, as T-43.

### SK-07 · Virtual sharps — **P2, M**

**From:** SolidCraft `crates/sketch/src/model.rs` `virtual_corners()` and the engine's
`sketch_corner_tests.rs`: a fillet or chamfer on a corner that dimensions measure to
leaves a point "used by no curve, held on two or more lines or arcs (their
extensions)"; the dimensions move to it and keep driving the part. A fillet with
nothing measuring to its corner leaves no virtual corner.

**Why:** today a Sketchor fillet adds coincident + tangent (`filletCurveConstraints`)
but anything measured to the old corner loses its reference.

**Do:** `fillet.ts`/`chamferCurves.ts` return, when constraints or dimension refs name
the corner, a construction `point` + two point-on-curve constraints on the extensions
and re-pointed refs; the renderer draws the short extension lines and the dot (the
usual drafting "virtual sharp"). Export: the point is construction, so nothing extra
is cut.

### SK-08 · Rigid groups — **P2, M** (extends K-01)

**From:** FreeCAD `Sketcher/App/Constraint.h` new types `Group` (20) and `Text` (21);
`Sketch.cpp` skips the members ("geometries that are in groups are going to be
ignored by the solver") and solves only the frame line (`getGeoId(0)` must be a
line), moving the members with it.

**Why:** K-01 plans constraints on inserts and text anchors. A rigid group covers the
rest: an imported logo, exploded text, a hole pattern — locate it with two dimensions
and an angle without blocking it or constraining every edge.

**Do:** constraint kind `rigid` holding member ids + a construction frame line; the
solver model gives the frame its 4 parameters (or 3 with the length frozen — choose
and document) and the members none; after the solve the members get one
`transformed` by the frame's motion. Members are excluded from other constraints
while grouped (refuse with a reason, as `constraintBuilder` does).

### SK-09 · Associative patterns and mirrors — **P2, L** — ✅ 2026-12-24 (see the progress log)

**From:** SolidCraft `docs/sketch-patterns.md` + `crates/sketch/src/pattern.rs`
(stored parameters and stable entity ids for editing an existing pattern): per
direction quantity, spacing, **extent** (spread N copies over a length), **centre**
(copies on both sides, original fixed), flip, and picked lines that "remain live
references as they change".

**Why:** Sketchor's README: patterns are "ordinary independent entities … no live array
object"; T-46 "Pattern constraints still open".

**Do:** a pattern record in a `patterns` table (source ids, kind, parameters, copy ids);
`update-pattern` regenerates copies keeping their ids where the count allows, so
dimensions on copies survive; SolidCraft's four distance types; Properties shows the
pattern when a copy is selected; Explode pattern = drop the record. DXF: copies are
plain entities, the record rides `SKETCHOR_DATA`.

### SK-10 · Constructive seed before LM — **P2, L** (supersedes part of K-02)

**From:** SolidCraft `crates/sketch/src/construct.rs`, `loci.rs`, `decompose.rs`:
before Levenberg–Marquardt, every point the constraints pin relative to already
placed points goes to the intersection of its two loci (circle∩circle, circle∩line,
line∩line), choosing the mirror-image solution that keeps the reference layout's
orientation (Owen 1991 §2.4.3, §5); points rigid relative to placed ones but not
reachable point by point are placed by cluster merging (Fudos & Hoffmann 1997).
Placed values stay constants for LM; rank analysis runs only on what remains.

**Why:** K-02 still lists "the flip cases: tangent arc choosing the wrong side, angle
180° ambiguity" as open. Exact placement on the orientation-preserving branch is the
standard fix, and it shrinks the LM system.

**Do:** `solver/seed.ts`: read distance / H / V / radius / coincident relations
between points into loci, propagate, hand LM the remaining unknowns. Keep LM as the
fallback for everything the seed cannot place. Regression suite of the classic flips
(K-02) must pass before and after.

### SK-11 · Continuation, cancel and limits — **P2, M**

**From:** SolidCraft `lm_memo.rs` (an edit the one-jump solve cannot reach is stepped
there in 2, 4, 8, 16 steps), `cancel.rs` (a token checked every iteration; a cancelled
solve "fails and leaves the geometry as it was"), `limits.rs` (a largest-sketch limit
every add path asks for).

**Do:** when a driving-value edit fails to converge, retry by interpolating the value in
2/4/8/16 steps from the current state before reporting a conflict; `solveSketch(…,
{ signal })` honoured per iteration (used by drag-solve to drop a stale frame); a
configurable component size above which the bus solves silently in a worker or asks.

### SK-12 · Configurations — **P2, M**

**From:** SolidCraft `docs/configurations.md` (a table of named rows of parameter values;
activating a row is one undoable step; `matches` says whether the design still has the
active row's values).

**Why:** a laser shop wants the same bracket at 40/60/80 mm. Sketchor has T-45 params
and dynamic-block lookup tables, but no drawing-level variant table.

**Do:** a `configurations` table (rows: name → `{param: expression}`), `activate-configuration`
macro → `put-table-record`s on `params` (one undo step); panel next to Variables; CLI
`sketchor run --each-configuration --out "{name}.dxf"` (AG-01) for batch export.

### SK-13 · Sparse normal equations — **P3, M** (only if K-02's benchmark fails)

**From:** SolidCraft `sparse.rs`: sparse Cholesky of `JᵀJ + λW` with minimum-degree
ordering, structure computed once per LM run, dense fallback near singular.

**Why/when:** `solve.ts` uses dense Gaussian elimination per component ("sketches have
tens of unknowns"). That is right until one component reaches hundreds of entities
(an imported, auto-constrained drawing — SK-02 makes that likely). Add a benchmark of
one 300-entity component first; build this only if it misses the 50 ms target.

### SK-14 · Equation curves — **P3, M**

**From:** SolidCraft `equation.rs`: a fit-point spline whose points come from formulas
using the design's parameters; the points are fixed for the solver, other geometry may
share its ends.

**Do:** `equationCurve { x(t), y(t), t0, t1, samples }` evaluated with `expr.ts`
(T-45) into a `SplineEntity` with the formula kept beside it (carried through
`diffToCommands` and `SKETCHOR_DATA`). Covers involute gear flanks, cams, sine
edges — no gear generator needed.

### SK-15 · Rounded and framed rectangles — **P3, S**

**From:** FreeCAD `DrawSketchHandlerRectangle.h` (`roundCorners`, `makeFrame`,
`radiusFrame`, thickness).

**Do:** two more Tab modes on the rectangle tool: corner radius (one closed polyline
with bulges + equal-radius/tangent constraints in Sketch mode) and frame (inner
offset by a typed thickness). Pure functions in `shapes.ts`.

### SK-16 · Remove axis alignment — **P3, S**

**From:** FreeCAD `SketchObject::removeAxesAlignment`: replace horizontal/vertical
constraints in a selection by parallel/perpendicular ones between its own lines, so
the fully constrained shape can then be rotated.

**Do:** pure `removeAxisAlignment(constraints, ids)` + command-line `unalign`; one
undo step; DOF must not change (test).

---

## 5. Drafting and annotation (DR)

### DR-01 · TrueType/OpenType text to exact outlines — **P1, M** — ✅ 2026-12-01 (built as D-01; see the progress log)

**From:** SolidCraft `crates/sketch/src/text.rs` ("TrueType quadratic Béziers … and
OpenType (CFF) cubic Béziers … both exact. A glyph's counters are loops inside its
outline"; embedded Liberation Sans, SIL OFL 1.1); FreeCAD Draft `shapestring.py`;
FerroCAD `ferrocad_text` (font outlines as 2-D contours in mm).

**Why:** D-01 is `[~]` with "open: opentype.js geometry"; SV-05's "laser text as
outlines" waits on it. Today TTF text renders only on the canvas; R12/laser output uses
the stroke font.

**Do:** as D-01 planned, opentype.js (MIT) in core: glyph contours → degree-2 / degree-3
`SplineEntity` (exact) or lines; holes kept as inner loops so the hatch/boundary code
and nesting see counters. "Text → outlines" command (one batch, keeps layer/colour),
laser SVG and R12 export option. Embed one OFL font (Liberation Sans, as SolidCraft)
so output is identical on every machine; a user font file overrides. Bidirectional
text is a later step (SolidCraft does it; not needed first).

**Done when:** "O" yields two loops whose areas subtract correctly in `regions.ts`;
exported R12 re-imports with the same outline within file precision.

### DR-02 · Object fields and area labels — **P2, M**

**From:** FreeCAD Draft `draftobjects/label.py` `get_label_types()`: Name, Label,
Position, Length, Area, Volume, Tag, Material, and combinations; TechDraw
`DrawViewDimension` type `Area`.

**Why:** Sketchor fields (`blocks/fields.ts`) cover params and sheet attributes only —
nothing reads a drawn entity. "Area of this plate, kept current" is a common need for
quoting and for floor plans.

**Do:** field syntax `{{obj:<entity id>.length|area|perimeter|radius|name}}` in TEXT,
MTEXT and leader content, resolved against the active document with the display unit;
the reference is an entity id, so it needs a `registerEntityRefRewriter`-style hook for
paste/re-id. A leader preset "Area label": pick a closed region, place the leader. AC1032
writes the evaluated text (and the field expression in the SKETCHOR record).

### DR-03 · Weld symbols — **P2, M**

**From:** SolidCraft `docs/weld-symbols.md` (`Weld`: independent `arrow_side` and
`other_side`, all-round and field marks, single-line tail; fillet / square butt /
single-V butt; size kinds never converted between meanings; tail text not validated
against ISO 4063/5817); FreeCAD TechDraw `DrawWeldSymbol` + `DrawTileWeld`.

**Why:** Sketchor has GD&T (D-06) but only one weld block (`SK_WELD_FILLET` in
`blocks/shippedLibrary.ts`).

**Do:** like D-06: `DimensionEntity` kind `weld` (`defPoints` = arrow tip, bend, reference
line start), content in `textOverride` as a small grammar; `dimensions/weld.ts` pure
parse + layout (strokes only); tool `weld`; exported exploded everywhere (no DXF
entity exists for it). Start with SolidCraft's three elementary shapes; ISO vs AWS
arrow-side convention as a style option.

### DR-04 · Hidden-line projection to 2D views — **P2, L** (closes F-07)

**From:** FreeCAD TechDraw `GeometryObject.cpp` (`HLRBRep_Algo` exact and
`HLRBRep_PolyAlgo` fast hidden-line removal); SolidCraft `docs/view-dxf.md` (export the
current view as DXF, hidden edges omitted or dashed, zero point = camera target or
model origin, cancellable).

**Why:** CLAUDE.md: "Not built: view-plane silhouette/hidden-line projection". Sketchor
already ships OpenCascade as wasm (`apps/web/vendor/occt-import-js`, reproducible from
`native/occt-import-js-build/`).

**Do:** add an `HLR` entry point to the vendored build (check `TKHLR` is compiled in; add
it to the build if not), run in the existing worker pool: STEP bytes + view direction →
visible / hidden / outline edges, lines and circles kept exact, the rest as polylines.
Model toolbar "To 2D view" (front / top / right / iso / current) opens a 2D tab with
`VISIBLE` and `HIDDEN` (HIDDEN linetype) layers. Third-angle/first-angle projection
groups and section views are a later step.

---

## 6. Formats (IO)

### IO-01 · FreeCAD `.FCStd` sketch import — **P2, M**

**From:** FreeCAD's own serialisers (checked in source): an `.FCStd` is a zip whose
`Document.xml` holds each `Sketcher::SketchObject` with a `<GeometryList>` of
`<Geometry type="Part::Geom…">` entries (`Part/App/PropertyGeometryList.cpp`) —
`<LineSegment StartX…>`, `<Circle …>`, `<ArcOfCircle CenterX… AngleXU… Radius…
StartAngle… EndAngle…>`, `<Ellipse>`, `<ArcOfEllipse>`, `<BSplineCurve>`, `<GeomPoint>`
(`Part/App/Geometry.cpp`) — and a constraint list of `<Constrain Name Type Value
IsDriving IsActive First FirstPos Second SecondPos Third ThirdPos …>`
(`Sketcher/App/Constraint.cpp`, types in `Constraint.h`). FerroCAD reads and writes
`.FCStd` without OCCT (`ferrocad_core/src/document/fcstd.rs`).

**Why:** no other web sketcher imports FreeCAD sketches *with* their constraints, and
Sketchor is one of few that can use them. No OCCT needed: sketch geometry is plain XML.

**Do:** `packages/core/src/fcstd/` reusing the hostile-archive-capped ZIP reader the 3MF
importer already has (`mesh/parse2.ts`): list sketches (a picker when there are several), map geometry (arc angles
through `AngleXU`; construction flag from the geometry's sketch extension), map
constraints (Coincident, Horizontal, Vertical, Parallel, Perpendicular, Tangent, Equal,
PointOnObject, Symmetric, Distance/DistanceX/DistanceY → driving dimensions with
`axis`, Radius/Diameter, Angle, Block → `fix`; GeoId −1/−2 = the axes; external
geometry −3… and InternalAlignment/SnellsLaw/Weight/Group/Text → skipped with a
warning). Never throw (empty, truncated, malformed zip and XML tests).

**Done when:** a sketch made in FreeCAD (fixture built inline, or exported once with the
FreeCAD MCP available on the dev machine) opens with the same DOF FreeCAD reports. Export
to `.FCStd` is a separate later item — it needs checking that FreeCAD recomputes a
sketch saved without its `Shape`.

### IO-02 · KiCad board outline import — **P3, M**

**From:** SolidCraft `docs/kicad-import.md` (`.kicad_pcb` s-expressions; `Edge.Cuts`
lines, rectangles, arcs, circles, polygons, Béziers; ends within 0.01 mm joined; closed
contours inside the outline are cutouts; drilled holes).

**Why:** enclosure panels and laser-cut PCB jigs start from the board outline.

**Do:** `packages/core/src/kicad/` s-expression reader (depth- and size-capped),
`Edge.Cuts` → exact lines/arcs/circles, drills → circles on a `DRILLS` layer, mounting
holes kept; registered in the format registry (F-09) for Open/drop/overlay.

---

## 7. Manufacturing (MF)

### MF-01 · Dogbone / T-bone corner relief — **P2, M**

**From:** FreeCAD CAM `Path/Dressup/DogboneII.py`: styles Dogbone, T-bone horizontal,
vertical, on long edge, on short edge; side left/right; incision fixed / adaptive /
custom.

**Why:** a router bit cannot cut a sharp inside corner; a mating part then does not fit.
`plugin-gcode` is laser-oriented (kerf, lead-ins, tabs) and has no corner relief
(checked: no `dogbone` in the repo).

**Do:** pure `cornerRelief(path, toolRadius, style, side)` in core on closed paths — only
concave corners (by the loop's orientation), relief arc of the tool radius, T-bone
direction by style — usable as a drawing edit (keeps the result exact for DXF) and as
a `ToolpathOptions` flag in `plugin-gcode`. Tests: a square slot gets four bones, a
convex corner none, an obtuse corner gets the adaptive incision.

---

## 8. Quality and platform (QA, UX)

### QA-01 · Crash recovery — **P1, M**

**From:** SolidCraft roadmap "Autosave and crash recovery"; `docs/problem-reports.md`
(a crashed session's design is kept from its last autosave).

**Why:** Sketchor only warns on unload (`App.tsx` `beforeunload`); a webview crash, a
killed process or a power cut loses every unsaved tab. (The existing "autosave" is for
printed sheets only.)

**Do:** every N seconds while a tab is dirty, write `toJSON()` (format v3) + tab name +
source path to IndexedDB, keyed per session; cleared on save/close. On launch, offer
the recovered tabs (opened as unsaved copies, never over the original file). Block-edit
sessions save their parent. Respect a size cap; must not run on the main thread for
huge drawings (structured-clone to a worker).

### QA-02 · Reference corpus with analytic expected values — **P2, S** (needs AG-01)

**From:** SolidCraft `docs/oracle.md` (each case a recipe + `expected.json`; values from
closed-form geometry or an independent kernel, "no expected value comes from a
commercial CAD product").

**Do:** `fixtures/reference/<case>/{recipe.sk, expected.json}`: areas, perimeters,
bounding boxes, entity counts and DOF worked out by hand (slot area, offset of a
rounded rectangle, fillet tangency points, hatch region area with islands); one vitest
replays them through the CLI path. Cheap, and it catches what golden strings cannot.

### QA-03 · Seeded fuzzing — **P2, M**

**From:** SolidCraft `docs/robustness.md` (seeded random but realistic designs, checks
after every step, `fuzz-one <seed> --minimise`) and `docs/mutation-testing.md`.

**Do:** `fast-check` (MIT, dev dependency) properties: random command sequences →
execute/undo/redo returns the identical document (extends the `CASES` round trip);
random closed outlines → offset/trim/fillet never throw and keep closed loops closed;
random hostile bytes → every importer returns a result (CLAUDE.md's parser rule,
automated). Run a small seed count in CI, a big one locally.

### QA-04 · Opt-in profiler — **P3, S**

**From:** SolidCraft `docs/perf.md` (nested spans, off = one atomic load, Chrome
trace-event export).

**Do:** `span(name, fn)` in core, a no-op unless enabled (`window.sketchor.profile(true)`,
CLI `--profile`); spans around solve, hatch fill, boundary detection, DXF parse/write,
render frame; export as Chrome trace JSON. Never sent anywhere (metrics stay separate).

### UX-01 · Localisation — **P2, L**

**From:** SolidCraft `docs/localization.md` (embedded catalogues, stable message ids with
English fallback, whole sentences translated so arguments can reorder, `system` =
match the OS / `navigator.languages`, then base language, then English); FreeCAD ships
dozens of translations.

**Why:** Sketchor has no i18n at all (checked: no `i18n`/`locale` code).

**Do:** `t(id, args)` with JSON catalogues per locale, `en.json` the source of truth; a
test that fails on an id used in code but missing from `en.json`; extract strings
panel by panel (status-bar prompts and tool prompts first — they are what users read
most). `data-testid`s and metrics action ids stay English and unchanged.

---

## 9. Build order

```
Now (P1)    AG-03 → AG-01 → AG-02      SK-01 · SK-03 · SK-02 · SK-04      QA-01      (DR-01 done)
Next (P2)   AG-04 · SK-05 · SK-06 · SK-07 · SK-08 · SK-12 · DR-02 · DR-03 · MF-01 · IO-01 · QA-02 · QA-03
            SK-09 (after SK-04: copies must keep refs) · SK-10 → SK-11 (solver track, one person)
            DR-04 · UX-01
Later (P3)  SK-13 (only if the benchmark says so) · SK-14 · SK-15 · SK-16 · IO-02 · QA-04
```

Independent tracks: **agents** (AG-xx, mostly `packages/cli`), **sketcher UX** (SK-01..07,
`apps/web/src/tools` + `dimensions/`), **solver internals** (SK-10/11/13, `solver/`),
**annotation** (DR-01..03), **formats** (IO-xx), **platform** (QA-xx, UX-01).

---

## 10. Considered and left out

| Idea | Source | Why not |
|---|---|---|
| Bind PlanGCS | FreeCAD | Both Rust projects rejected it for the reasons Sketchor did (C++/Eigen closure, LGPL wasm, untestable in node vitest). |
| Topological naming / lineage layer | FerroCAD `ferrocad_lineage`, SolidCraft | Was set aside as a 3D problem; 3D modelling needs it, see `docs/modelling-plan.md`, section 1. |
| Positional constraint indices → stable ids | FerroCAD | Sketchor constraints already reference entity ids. |
| WebAssembly plugin runtime with fuel/memory limits and content-hash approval | SolidCraft `docs/plugins.md` | Sketchor plugins already run sandboxed (a Web Worker per plugin behind a whitelisted RPC, `apps/web/src/plugins/host/PluginHost.ts`; signing in `plugin/signing.ts`). Worth re-reading if native plugins ever arrive. |
| Ribbon, radial wheel, navigation cube | SolidCraft, FerroCAD | 3D-viewer or layout preferences, not gaps; the 2D viewport has the command line and palette. |
| In-app agent chat panel | SolidCraft `docs/agent-chat.md` | Do AG-02 first; a chat panel is a UI over it and a separate product decision (keys, providers). |
| Sheet metal, surfacing, assemblies, rendering, threads | SolidCraft, FreeCAD | Beyond the 3D modelling now planned (`docs/modelling-plan.md`, since 2027-01-01): extrude and other basic features first. |
| Snell's law, B-spline internal alignment, hyperbola/parabola geometry | FreeCAD Sketcher | Rare in 2D drafting; revisit only on request. |
| Broken views, projection groups, section views | FreeCAD TechDraw, SolidCraft `drawing-breaks.md` | Need DR-04 first; plan them then. |
| Surface-finish symbols | — | Not verified in the sources read for this plan; if wanted, add as a DR item after DR-03 (same shape). |
