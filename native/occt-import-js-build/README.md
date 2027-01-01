# occt-import-js, Sketchor build

`apps/web/vendor/occt-import-js/` is Sketchor's own build of
[occt-import-js](https://github.com/kovacsv/occt-import-js) (OpenCascade
7.6.1 compiled to WebAssembly, LGPL-2.1 — see `NOTICE.md`). The npm package
is not used. This folder holds everything needed to reproduce it.

## Why a fork

Upstream resolves the name and colour of every mesh **and every face** with
`XCAFDoc_ShapeTool::Search`, which walks all top-level labels of the
document (and, for a face, registers a brand-new sub-shape label each
time). That's O(faces × parts) and dominates the import of any assembly.
`patch_importer.py` replaces it with one index built after transfer
(`LabelIndex` in `importer-xcaf.cpp`, exact shape match with a
location-agnostic TShape fallback). Release is also built `-O2` instead of
upstream's `-Oz` (about 25% faster on small files; wasm 7.6 → 12 MB).

Measured on real Onshape exports, same output (mesh count, names, colours,
triangles, hierarchy) from both builds:

| file                  | upstream 0.0.23 | this build |
|-----------------------|----------------:|-----------:|
| 0.7 MB, 127 parts     |          0.92 s |     0.66 s |
| 3.2 MB, 1,659 parts   |         29.0 s  |     3.0 s  |
| 6.0 MB, 3,012 parts   |         93.1 s  |     4.4 s  |

A second patch (`EnsureMeshed`) re-meshes any solid/shell that the compound-wide
`BRepMesh` pass left with untriangulated faces. Without it, a 74 MB SolidWorks
assembly came out with 1,375 of its 2,027 solids empty (one big sub-assembly
compound meshed to nothing, no error); with it all 2,027 have triangles.

## Modelling

`modeller/js-modeller.cpp` is Sketchor's own addition: extrude, join / cut / intersect, describe, triangles and STEP output
(`ModelExtrude`, `ModelCombine`, `ModelDescribe`, `ModelMesh`, `ModelStep`, `ModelRelease`, `ModelCount`). Solids stay in the module under a
number. Every face carries the names of what it was made from; `docs/modelling-plan.md` says why. The patch also lets
`ReadBrepFile` read OpenCascade's binary form (FreeCAD's `.bin`).

## Rebuilding (Windows)

One-time setup:

```powershell
scoop install cmake ninja            # or any cmake + ninja on PATH
cd native/occt-import-js-build
git clone --depth 1 https://github.com/kovacsv/occt-import-js src
# The OCCT submodule points at git.dev.opencascade.org, which no longer
# resolves; fetch the pinned commit from the GitHub mirror instead:
git -C src ls-tree HEAD occt        # -> the pinned commit
git clone --filter=blob:none --no-checkout https://github.com/Open-Cascade-SAS/OCCT.git src/occt
git -C src/occt checkout <pinned commit>
git clone --depth 1 https://github.com/emscripten-core/emsdk.git emsdk
emsdk\emsdk.bat install 3.1.69      # the version upstream pins
emsdk\emsdk.bat activate 3.1.69
```

Then:

```powershell
powershell -File build.ps1
```

`build.ps1` applies `patch_importer.py` (idempotent), puts all headers into one folder and sets up a precompiled header
(`flat_headers.py`, `modeller/common_pch.hxx`), because reading the same headers thousands of times was most of the build. It then
configures with Ninja and response files (the include list overflows the Windows command line otherwise) and builds with all
cores: about 4,800 files, some 50 min on 4 cores, and 4 min for the link alone after a small change. `install.py` copies the
result to `apps/web/vendor/occt-import-js/`: the `.wasm` without the names of your own folders, and the glue as an ES module
(`.mjs`, `export default occtimportjs`) so that Vite can import it from outside `node_modules`.

After a rebuild run `npx vitest run apps/web/src/modelling`: it asks the vendored module itself for solids, face names, STEP and
FreeCAD's binary shapes. A file that fails to compile only because of the precompiled header goes into `NO_PCH` in `flat_headers.py`.

`src/`, `emsdk/` and `build/` are git-ignored (several GB).

## Updating upstream

Re-clone `src`, re-run. If `patch_importer.py` reports a pattern it can't
find, upstream changed `importer-xcaf.cpp` — re-apply the idea by hand:
build `LabelIndex` once in `ImporterXcaf::LoadFile`, make `XcafFace` and
`XcafShapeMesh` look shapes up there instead of calling `Search`.
