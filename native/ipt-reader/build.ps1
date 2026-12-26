# Rebuilds apps/web/vendor/ipt-reader/ipt-reader.wasm.gz.bin. See README.md. About 10 minutes the first time.
$ErrorActionPreference = "Stop"
$commit = "1fed3346eac4a45d8a6cb8d328f78701f07c82ae"
$toolchain = "1.97.0"
$out = Join-Path $PSScriptRoot "..\..\apps\web\vendor\ipt-reader"

function Assert-Ok($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed ($LASTEXITCODE)" } }

Push-Location $PSScriptRoot
try {
    if (-not (Test-Path cadmpeg)) {
        git init -q cadmpeg; Assert-Ok "git init"
        git -C cadmpeg config core.autocrlf false
        git -C cadmpeg fetch -q --depth 1 https://github.com/cadmpeg/cadmpeg $commit; Assert-Ok "git fetch"
    }
    git -C cadmpeg checkout -q --force $commit; Assert-Ok "git checkout"
    git -C cadmpeg apply --ignore-whitespace ../wasm-no-threads.patch; Assert-Ok "git apply"

    # Panic messages carry source paths; keep this machine's folders out of a file that ships.
    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE ".cargo" }
    $env:CARGO_ENCODED_RUSTFLAGS = @("--remap-path-prefix=$cargoHome=cargo", "--remap-path-prefix=$PSScriptRoot=ipt-reader") -join [char]0x1f
    $env:CARGO_INCREMENTAL = "0"
    cargo "+$toolchain" build --release --locked --target wasm32-unknown-unknown; Assert-Ok "cargo build"

    New-Item -ItemType Directory -Force $out | Out-Null
    $wasm = "target/wasm32-unknown-unknown/release/ipt_reader.wasm"
    node -e "const fs=require('fs'),z=require('zlib');const b=fs.readFileSync(process.argv[1]);if(b.includes(process.argv[3]))throw new Error('the module contains a local path');fs.writeFileSync(process.argv[2],z.gzipSync(b,{level:9}))" $wasm (Join-Path $out "ipt-reader.wasm.gz.bin") $env:USERPROFILE; Assert-Ok "compress"
    Copy-Item cadmpeg/LICENSE (Join-Path $out "LICENSE")
    Get-Item (Join-Path $out "ipt-reader.wasm.gz.bin")
} finally {
    Remove-Item Env:CARGO_ENCODED_RUSTFLAGS -ErrorAction SilentlyContinue
    Pop-Location
}
