# Inventor 3D: where the investigation stands (2026-12-23)

Today `.ipt/.iam/.idw` show only the saved preview picture (app, and Windows Explorer via
`native/dxf-thumbnailer/src/mcad.rs`). Not yet tried in Explorer itself.

## Found

- Five public sample parts all contain Autodesk ASM solid data (`ASM BinaryFile...`) in `RSeStorage/B*`
  streams of the OLE2 container. Byte 17 of the stream is the compression (1 = zlib, 2 = Zstandard),
  the compressed body starts at byte 18.
- [cadmpeg](https://github.com/cadmpeg/cadmpeg) (Rust, Apache-2.0; checked at `40b87e0`) documents and
  says it decodes this to connected B-rep (`docs/formats/inventor.md`, `docs/format-support.md`). Its CI
  runs a `wasm32-unknown-unknown` check of the library crates. **Not run here**, so its quality on real
  parts is unknown.

## Next

1. Build only what is needed (the full default build spends a very long time on the Fusion 360 codec):
   `CARGO_PROFILE_RELEASE_LTO=false cargo build --release -p cadmpeg --no-default-features --features inventor,step`
   (this command was started but not finished). The repo pins Rust 1.97.0.
2. Convert the samples to STEP and compare with Inventor's own STEP exports.
3. If good, try a wasm build of the Inventor codec for the model worker.

## Samples (MIT, not committed)

- `openUC2/PyInventor`, folder `_Tutorial_Notebooks`: `Coax Demo`, `Cavity Lattice Demo`, `arc_test`,
  `Half Off-Axis Donut Revolve Demo`, each as `.ipt` + `.stp`.
- `Autodesk-Forge/design.automation-python-tutorial`: `sample files/inventor sample file.ipt`.
