# Builds the patched occt-import-js wasm (see README.md in this folder).
# Usage: powershell -File build.ps1   (needs cmake + ninja on PATH; emsdk in ./emsdk)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $here

if (-not (Test-Path "src\occt\src")) { throw "src/occt is empty - see README.md (clone the pinned OCCT commit first)" }
if (-not (Test-Path "emsdk\upstream\emscripten")) { throw "emsdk not installed - see README.md" }

# emsdk_env.ps1 puts emcc/emcmake on PATH for this process only - and only
# after `emsdk activate`, so be explicit for a fresh checkout too.
& "$here\emsdk\emsdk_env.ps1" | Out-Null
$env:EMSDK = "$here\emsdk"
$env:PATH = "$here\emsdk\upstream\emscripten;$here\emsdk;$env:PATH"

python "$here\patch_importer.py"
if ($LASTEXITCODE -ne 0) { throw "patch failed" }
python "$here\flat_headers.py"
if ($LASTEXITCODE -ne 0) { throw "collecting the headers failed" }

$build = "$here\build"
emcmake cmake -S "$here\src" -B $build -G Ninja -DCMAKE_NINJA_FORCE_RESPONSE_FILE=ON -DEMSCRIPTEN=1 -DCMAKE_BUILD_TYPE=Release
if ($LASTEXITCODE -ne 0) { throw "configure failed" }
cmake --build $build --parallel
if ($LASTEXITCODE -ne 0) { throw "build failed" }

python "$here\install.py"
if ($LASTEXITCODE -ne 0) { throw "install failed" }
Write-Host "Done."
