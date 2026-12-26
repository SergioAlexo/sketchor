# Third-party notices

## DWG import — GPL-3.0

Sketchor imports `.dwg` files using [`@mlightcad/libredwg-web`](https://github.com/mlightcad/libredwg-web),
a WebAssembly build of [GNU LibreDWG](https://www.gnu.org/software/libredwg/),
compiled with DWG *writing* disabled (Sketchor never produces `.dwg` files —
only DXF and SVG). The wasm binary is vendored at `apps/web/public/wasm/`
and loaded at runtime by `apps/web/src/browser/dwgImport.ts`.

**This dependency is licensed GPL-3.0.** LibreDWG itself is GPL-3.0 (or
later); `@mlightcad/libredwg-web` inherits that license. This is a real
project-level licensing decision, not a formality:

- Distributing Sketchor's compiled application together with this wasm
  binary is very likely to place the *combined work* under GPL-3.0 terms —
  including the obligation to make corresponding source available to
  recipients. Whether that reaches Sketchor's own source specifically
  depends on how "combined work" is interpreted for a bundled wasm module,
  which is a real legal question, not something this note can settle.
- If Sketchor is meant to carry a different license (MIT, proprietary,
  etc.), that needs to be reconciled with this dependency before shipping
  a build that includes it — e.g. by making DWG import an optional,
  separately-distributed plugin, or by sourcing a non-GPL DWG reader
  instead.

This tradeoff was made deliberately (DWG has no open specification, and
the realistic alternatives are this GPL library or a paid commercial SDK)
but it should be revisited with actual legal input before a wide release,
not treated as settled by this note.

## Rhino 3dm import - MIT

Sketchor reads `.3dm` files with [`rhino3dm`](https://github.com/mcneel/rhino3dm)
(Robert McNeel & Associates, **MIT**; a WebAssembly build of openNURBS). It is
a regular npm dependency of `apps/web`, loaded only inside the model worker
when a `.3dm` is opened (`apps/web/src/model3d/rhino3dm.ts`), and the 2.5 MB
wasm is a separate lazily fetched asset. OpenCascade's native `.brep` format
is read by the vendored occt-import-js described below.

## SolidWorks and Inventor readers - format notes from cadmpeg (CC BY 4.0)

`packages/core/src/mcad/` is Sketchor's own TypeScript. The byte layouts it
follows (the SolidWorks block container, the compound-file wrappers and the
DisplayLists face tables) are described in the format specifications of
[cadmpeg](https://github.com/cadmpeg/cadmpeg) (`docs/formats/`, **CC BY 4.0**).
That folder includes no cadmpeg code; the Inventor part reader below does.
SolidWorks and Inventor are trademarks of their owners; Sketchor is not
affiliated with them.

## Inventor part reader - cadmpeg (Apache-2.0)

`.ipt` files are read by [cadmpeg](https://github.com/cadmpeg/cadmpeg) 0.7.17
(commit `1fed3346eac4a45d8a6cb8d328f78701f07c82ae`, **Apache-2.0**), compiled
to WebAssembly and vendored at `apps/web/vendor/ipt-reader/` with its licence
text. It is fetched only when an `.ipt` is opened.

**The build is modified.** `native/ipt-reader/wasm-no-threads.patch` keeps
cadmpeg's stream hashing on the calling thread. `native/ipt-reader/` holds
that patch, Sketchor's wrapper and the build script. The Rust crates linked
into the module, with their licences, are listed in
`apps/web/vendor/ipt-reader/THIRD-PARTY.md`.

## STEP / IGES import — LGPL-2.1

Sketchor reads `.step`/`.stp` and `.iges`/`.igs` 3D models with
[`occt-import-js`](https://github.com/kovacsv/occt-import-js), a WebAssembly
build of [Open CASCADE Technology](https://dev.opencascade.org/) that
tessellates B-rep geometry into triangle meshes. Both are **LGPL-2.1**
(OCCT with its usual linking exception). The wasm binary is Sketchor's own
build of occt-import-js 0.0.23 (upstream commit as of December 2024, OCCT
7.6.1), vendored at `apps/web/vendor/occt-import-js/` and loaded in a Web
Worker (`apps/web/src/model3d/occt.worker.ts`).

**The build is modified.** `native/occt-import-js-build/patch_importer.py`
is the complete change (a one-time shape→label index in
`importer-xcaf.cpp` replacing per-face linear searches, plus `-O2` instead
of `-Oz`), and the README next to it documents how to reproduce the binary
from upstream sources. Publishing the modification in source form alongside
the binary is what LGPL-2.1 §2/§3 ask of a modified library.

LGPL is materially different from the GPL note above: it permits use in a
differently-licensed application as long as the library itself stays
replaceable and its source (and license) is made available. Sketchor loads
it dynamically as a separate `.wasm` file, ships this notice and the
modification's source — which is the usual way to satisfy those terms.
Nothing here changes Sketchor's own AGPL-3.0 license.

three.js (MIT) renders the result.

## SVG thumbnails in Windows Explorer — Apache-2.0 OR MIT

The Explorer thumbnail DLL (`native/dxf-thumbnailer`) rasterises `.svg` files
with [resvg](https://github.com/linebender/resvg) and its `usvg` / `tiny-skia`
stack (the linebender project; **Apache-2.0 OR MIT**), through
`native/svg-raster`. These are regular Cargo dependencies, statically linked
into the DLL. Both licences are compatible with the GPL/AGPL. Sketchor uses
them under MIT.

## Built-in theme palettes

The Nord, Solarized (Dark/Light) and Monokai themes in
`packages/core/src/builtinThemes.ts` use those palettes' published colour
values: Nord © Arctic Ice Studio / Sven Greb (MIT), Solarized © Ethan
Schoonover (MIT), Monokai © Wimer Hazenberg. Only colour values are used — no
code or theme files from those projects. The other built-in themes are
Sketchor's own.
