# dxf-thumbnailer

A Windows Explorer **thumbnail provider** for `.dxf`, `.svg` and `.eps`/`.ai` drawings and
`.step`/`.stp`/`.iges`/`.igs`/`.stl`/`.3mf`/`.3dm` 3D models — so they render as little previews
directly on their file icons in Explorer, the same way images do.

DXF is parsed and stroked here (`native/dxf-parse`). Models work in two
tiers (`src/model.rs`): the preview Sketchor itself rendered, mirrored to
`%LOCALAPPDATA%\Sketchor\thumbs\<sha256>.png` whenever the app renders one
(so Explorer shows the exact shaded isometric picture for any model you have
opened or browsed past), and otherwise — for STEP — a wireframe read straight
out of the file's B-rep edges by `native/step-wire`, assembly transforms
resolved, in milliseconds and without a geometry kernel. IGES has no text
fallback and gets the mirrored preview or the plain icon.

SVG (SV-07) is rasterised by [resvg](https://github.com/linebender/resvg)
through `native/svg-raster`: fitted to the drawn content, on a white sheet,
never fetching anything outside the file. A mirrored preview for the same file
(same `<sha256>.png` cache) wins if one exists. SVG text is left out by default.
Build with `--features svg-text` to draw it, which costs about 1.3 MB of DLL
and a system-font scan per thumbnail. `.svg` is registered only under
`SystemFileAssociations\.svg`, and its machine-wide marker is only created
when missing, so an SVG previewer you already have (PowerToys, Inkscape) keeps
handling SVG.

Everything else comes from `native/file-preview`, plain Rust with no Windows
API: `.eps`/`.ai` show the file's own TIFF preview, Inventor and SolidWorks
files their saved one. `.3mf` shows the thumbnail its slicer saved (PNG only),
else its mesh; `.stl` its mesh; `.3dm` the picture Rhino saved in it. For those
three the mirrored preview comes before drawing the mesh. The mesh renderer
copies the app's camera, lights and colours, and gives up (icon) past 256 MB,
5 million triangles or a fixed amount of drawing. `.stl`, `.3mf` and `.3dm` are
registered like `.svg`: another program's handler (Windows' own for 3MF, F3D,
PowerToys, a slicer) keeps winning. To see the picture for a file without
registering anything:

```powershell
cd ..\file-preview; cargo run --release --example preview -- part.stl out.png
```

It's a COM server (`IThumbnailProvider` + `IInitializeWithStream`, with
`IInitializeWithFile` kept as a fallback) written in Rust with `windows-rs`.
The shell runs it isolated in its thumbnail surrogate (`dllhost.exe`) and
hands it a stream, which is read once in `Initialize` and then released: only
the picture saved inside the file where there is one (EPS, Inventor,
SolidWorks, 3MF, 3DM), else the whole file. **Stream initialisation is what makes it work in OneDrive and other
cloud sync roots**: there the shell never gives a thumbnailer a file path, so
a file-only handler is skipped (`GetImage` fails with
`WTS_E_EXTRACTIONPENDING`, `0x8004B205`) and the cloud provider's icon is
shown instead. The kind of file is taken from the stream's name
(`IStream::Stat`), or sniffed from its first bytes. It parses the DXF (ASCII
or binary) and rasterises it with GDI, sharing the visual intent (dark background, light strokes, fit-to-box)
with Sketchor's in-app thumbnails. The DXF parser mirrors the TypeScript one
in `@sketchor/core` (`src/dxf.rs`).

## Install

Needs the Rust MSVC toolchain (`rustup`, `x86_64-pc-windows-msvc`).

```powershell
# from this folder
./install-thumbnailer.ps1
```

That builds the DLL, copies it to `%LOCALAPPDATA%\Sketchor\`, registers it
with `regsvr32`, and refreshes Explorer. Registration is per-user (writes
redirect to `HKCU\Software\Classes`), so no admin rights are needed. If
previews don't show up, re-run the script from an elevated PowerShell.

Then open a folder of `.dxf` files in Explorer and switch to **Large icons**.

### Uninstall

```powershell
./uninstall-thumbnailer.ps1
```

## How it registers

`DllRegisterServer` writes:

```
HKCU\Software\Classes\CLSID\{6F9E2A31-7C4B-4D8E-9A1F-2B3C4D5E6F70}\InprocServer32  -> DLL path (Apartment)
HKCU\Software\Classes\.dxf\ShellEx\{E357FCCD-A995-4576-B01F-234630154E96} -> the CLSID above
HKCU\Software\Classes\SystemFileAssociations\.dxf\ShellEx\{E357FCCD-...}  -> the CLSID above
```

and then sends `SHChangeNotify(SHCNE_ASSOCCHANGED)`. There is deliberately
**no `DisableProcessIsolation`**: earlier builds set it to get a file path
inside Explorer, which hid the handler in cloud sync roots. Registering a new
build deletes that value from an existing install.

The `{E357FCCD-…}` GUID is Windows' `IThumbnailProvider` category.

## Status / caveats

- The crate **compiles cleanly** and exports the four required COM entry
  points (`DllGetClassObject`, `DllRegisterServer`, `DllUnregisterServer`,
  `DllCanUnloadNow`), verified with `dumpbin /exports`.
- The **visual output in Explorer has not been machine-verified** here — that
  needs a real interactive desktop and an Explorer restart. Treat the first
  run as a smoke test; if a preview looks off, the rasteriser lives entirely
  in `src/render.rs` and is easy to tweak.
- Explorer aggressively caches thumbnails. After changing the DLL, re-run the
  installer (it clears `thumbcache_*.db`) or run `cleanmgr`.
- DXF is read as ASCII (any code page) or binary (R12 1-byte and R13+ 2-byte
  group codes; `dxf-parse/src/binary.rs`). DWG is out of scope.
- Empty or unreadable input makes `GetThumbnail` return a failure HRESULT
  (Explorer shows the icon); a panic is caught and returned as `E_FAIL`.
  Drawing stops after `render::BUDGET` (1.5 s) and sub-pixel segments are
  skipped, so a huge drawing gives a slightly incomplete thumbnail instead of
  a stalled Explorer.

## Testing

```powershell
# The provider's stream path in-process (no registration needed): a second
# Initialize is refused, the bitmap is cx x cx at 32 bpp, bad streams fail cleanly.
cargo run --release --example verify_stream -- drawing.dxf 256

# What Explorer gets from the registered handler (SIIGBF_THUMBNAILONLY):
./test-shell-thumbnail.ps1 C:\Temp\drawing.dxf, "$env:OneDrive\Drawings\drawing.dxf"

# Swap a fresh build into the installed app, like the installer does:
./update-installed-dll.ps1
```

