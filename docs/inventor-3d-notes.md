# Inventor 3D: where the investigation stands (2026-12-26)

`.ipt` opens as 3D (`apps/web/src/model3d/iptReader.ts`, module built by `native/ipt-reader`). `.iam/.idw` show only the
saved preview picture, as do all thumbnails (app, and Windows Explorer via
`native/file-preview/src/mcad.rs`). Not yet tried in Explorer itself.

## Found

- Five public sample parts all contain Autodesk ASM solid data (`ASM BinaryFile...`) in `RSeStorage/B*`
  streams of the OLE2 container. Byte 17 of the stream is the compression (1 = zlib, 2 = Zstandard),
  the compressed body starts at byte 18.
- [cadmpeg](https://github.com/cadmpeg/cadmpeg) (Rust, Apache-2.0; checked at `40b87e0`) documents and
  says it decodes this to connected B-rep (`docs/formats/inventor.md`, `docs/format-support.md`). Its CI
  runs a `wasm32-unknown-unknown` check of the library crates.

## Trial (2026-12-26): it works on every sample part

cadmpeg 0.7.17 (`1fed334`) converted all seven sample `.ipt` files to STEP, each in 5 s or less with an unoptimised
build. Every result is one valid, closed solid. Six have Inventor 2019's own STEP export to compare with (FreeCAD 1.1,
OpenCascade 7.8.1, exact B-rep; distances sampled at about 150 points per part):

| Part | Faces (both) | Relative volume difference | Largest sampled distance |
|---|---|---|---|
| Cavity Lattice | 581 | 5e-15 | 1e-13 mm |
| Half Off-Axis Donut | 3 | 3e-16 | 5e-7 mm |
| arc_test | 10 | 2e-16 | 1e-14 mm |
| 3DMM | 376 | 1.6e-8 | 1.8e-4 mm |
| Cylindrical Flute | 278 | 1.6e-5 | 3e-8 mm |
| Coax | 8 | 3.7e-3 (see below) | 2.7 mm (see below) |

- The Flute difference is spread over many faces; the worst has 0.03 % more area on the same cylinder. Cause not found.
- Coax: one rounding is a torus whose tube is thicker than its ring (1.2573 / 1.5875 mm), written as
  `DEGENERATE_TOROIDAL_SURFACE`. FreeCAD takes the wrong part of it. cadmpeg re-reading its own STEP gets the volume it
  gets for Inventor's STEP (17055.758 mm3), and Sketchor's OpenCascade wasm meshes it correctly too.
- Sketchor's vendored wasm reads all seven converted files, with the right face counts. For the six pairs the mesh
  volume is within 0.02 % of the mesh of Inventor's STEP, at the same tessellation settings.
- The seventh part (Autodesk's sample, 11 flat faces) has no reference: only its validity was checked.

Not covered: drawings (`.idw`) and colours. The six pairs come from one author; see the wider test below.

Up axis: Inventor's STEP names `Autodesk Inventor 2019` as originating system, and its coordinates equal those in the
`.ipt`. That does not show which axis the designer meant as up, so U-07 stays open.

## Build

`cadmpeg-ir` (about 400,000 lines) had not finished after 18 minutes at `opt-level=3`. The dev profile took 6 min 20 s:
`CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build --locked -p cadmpeg --no-default-features --features inventor,step`
(Rust 1.97.0 worked; the repo pins 1.97.1.)

## WebAssembly build (2026-12-26): works, but large

A small `cdylib` wrapper (`.ipt` bytes in, STEP text out; nothing from it is in this repo) built for
`wasm32-unknown-unknown`, run in Node 22. All seven samples give STEP **byte-identical** to the native build's.

| | Raw | gzip -9 | Brotli 11 |
|---|---|---|---|
| Inventor reader + STEP writer, `opt-level="s"` | 36.8 MB | 7.0 MB | 4.4 MB |
| `occt-import-js.wasm`, already shipped | 12.0 MB | 3.9 MB | 2.7 MB |

- Speed (`.ipt` to STEP only; the existing STEP import comes on top): 20-50 ms for the four small parts, about 0.45 s for
  Cavity Lattice and Cylindrical Flute, 0.8-1.3 s for 3DMM (376 faces). Memory 10-68 MB.
- Empty, garbage, truncated and corrupted files return an error. With `panic = "abort"` any panic is a trap, so use a
  fresh instance after one.
- **One patch is needed**: `cadmpeg-core/src/digest_stream.rs` starts a thread once it has hashed 8 MB, which traps in
  wasm (the three larger parts did). `INLINE_BYTES = usize::MAX` for `target_arch = "wasm32"` fixes it. Not reported
  upstream.
- `getrandom` (through `zip`) leaves four `__wbindgen_*` imports; throwing stubs are enough, they are never called.
- Where the 33 MB of code is: `cadmpeg_ir` 21 MB (its `design` module, i.e. feature history, 7.5 MB), `cadmpeg_core`
  5.9 MB (serialization glue 4.1 MB), the Inventor codec 3.0 MB, `cadmpeg_asm` 1.1 MB, the STEP writer 0.9 MB. About
  14 MB is serialization code. Untried: LTO, `opt-level="z"`, `wasm-opt`, cutting the design/serialization parts.
- Decode with `DecodeDemand::at(DecodeDepth::Geometry)`, then `StepCodec::default().plan(EncodeInput::new(ir, None)
  .with_target(TargetRequest::Explicit("step:ap214")))` and `write_to`. Building takes about 10 minutes.

## Wider test (2026-12-26): 253 public parts, 16 assemblies

All files were run through the wasm module (`opt-level="s"`, 5 at a time in Node); nothing crashed. Files last saved by
Inventor 2015 to 2027; the sources are listed below.

- **251 of 253 parts gave geometry.** The other two: one holds only sketches, one is an iLogic test file with no preview.
  Median 0.15 s, 20 parts over 1 s, slowest 3.8 s (a 4 MB file); memory up to 130 MB.
- **109 confirmed by volume** within 0.1 % (FreeCAD), against a STEP file of the same name or the volume Inventor
  stores in the file (design tracking properties 58/59/60 = mass, area, volume in cm; often absent, can be stale). Five more
  after a closer look: FreeCAD misread one side (Sketchor's OpenCascade agreed), or surfaces had been counted.
- **44 compared by eye** with the saved preview, all alike: all 29 parts from Inventor 2024-2027 and 15 sheet metal and
  plate parts (folded shape, no flat pattern). The remaining ~95 were only checked for validity.
- Multi-body: 39 parts with 2 to 42 solids; 27 agree with their STEP file.
- Other volume differences: parts edited after import (cut to length, a body deleted), stale stored volumes, and two not
  settled (`Head of robot arrm`, `Shaft1` of Robot-Arm-6: they look like their previews).

Problems found:

1. **Construction surfaces come out as visible bodies** (8 parts, e.g. `Srf1` beside the solid). Inventor normally hides
   them. The viewer should drop sheet bodies when a part has solids, and keep them when it has nothing else.
2. **NIST FTC-10 comes out with an open body** (0 solids): some faces do not join. It still displays. NIST's own STEP files
   are no reference for these parts: cadmpeg's corpus notes say the native models differ from them.
3. **Assemblies give nothing alone** (all 16): an `.iam` only refers to part files. cadmpeg reads the placements, but
   the app would have to find and open the parts itself. Not tried.
4. The up axis differs from file to file: some previews stand on Y, others do not. No fixed rule for U-07.

Another reader to look at: `patrickiel/solidcraft-autodesk-import` (Apache-2.0) reports results on about 17,700 parts and
8,300 assemblies (71 % placed exactly).

Sources: `FIRST1939/2024CAD`, `TWiesendanger/ExtrabbitCode.Inventor.MetaReader`, `MartinSP01/Robot-Arm-6---axis`,
`andyeske/How-to-CAD-Inventor`, `Monica-Sudhakar/3d-print-designs`, `ADN-DevTech/iLogicFormExtractor` (MIT);
`losonczylab/Hardware`, `Roman-Port/tegu-enclosure` (GPL-3.0); `jmplonka/InventorLoader` (GPL-2.0);
`LetsBuildRockets/AN-MS-Fittings` (CC BY 4.0); `EricMarkPaul/ModelStatesAddAndActivate` (CC0);
`patrickiel/solidcraft-autodesk-import` (Apache-2.0, includes the NIST parts). None are committed.

## In the app (2026-12-26)

- Shipped module 36.8 MB, 7.0 MB gzipped. Same output as the tested build on all 253 parts; construction surfaces are now
  left out in 9 of them (080, 083, 116, 117, 128, 129, 174, 260, 264 of the test set), whose solids keep their volume.
- Opened in the dev build: parts with 1 to 42 solids, sheet metal and a surfaces-only part. First part 2.4 s including loading the
  module locally; others 0.3 to 1.5 s, the surfaces-only one with 149 bodies 6 s. Volumes in the readout come from the mesh, so they are a few tenths
  of a percent low, as for STEP.
- No geometry (sketches only): error card with the saved picture, or without it when the file has none.
- Production build: other 3D files work without the module; a failed download shows a message and the picture, and opening
  the file again retries.
- Not checked: the desktop and Android apps, and a slow connection.

## Next

1. Assemblies: resolve the part files next to the `.iam`.
2. The desktop app could link the crates natively instead of shipping the wasm.

## Samples (MIT, not committed)

- `openUC2/PyInventor`, folder `_Tutorial_Notebooks`: `Coax Demo`, `Cavity Lattice Demo`, `arc_test`,
  `Half Off-Axis Donut Revolve Demo`, `3DMM Demo`, `Cylindrical Flute Demo`, each as `.ipt` + `.stp`.
- `Autodesk-Forge/design.automation-python-tutorial`: `sample files/inventor sample file.ipt`.
