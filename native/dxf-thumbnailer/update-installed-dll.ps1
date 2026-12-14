<#
.SYNOPSIS
  Replaces the registered thumbnail-handler DLL with a fresh build, the way
  the app's installer/updater does, without restarting Explorer.

.DESCRIPTION
  1. Builds the crate in release mode (unless -SkipBuild).
  2. Finds the DLL that is registered now (HKCU CLSID InprocServer32), e.g.
     the installed app's <install dir>\shell-ext\dxf_thumbnailer.dll, or the
     dev install in %LOCALAPPDATA%\Sketchor.
  3. Parks the old file as .old (a DLL loaded by Explorer or dllhost can be
     renamed but not overwritten; see apps/web/src-tauri/installer-hooks.nsh),
     copies the new one to the same path and runs the 64-bit regsvr32.
     DllRegisterServer removes DisableProcessIsolation and sends
     SHCNE_ASSOCCHANGED.
  4. Verifies the registration.

  It does not restart Explorer or clear the thumbnail cache; it prints the
  commands for that.

.PARAMETER SkipBuild
  Use the DLL already in target\release.

.PARAMETER Dll
  Install this DLL instead of target\release\dxf_thumbnailer.dll.
#>
param(
  [switch]$SkipBuild,
  [string]$Dll
)

$ErrorActionPreference = "Stop"
$crateDir = $PSScriptRoot
$clsid = "{6F9E2A31-7C4B-4D8E-9A1F-2B3C4D5E6F70}"
$clsidKey = "HKCU:\Software\Classes\CLSID\$clsid"

if (-not $Dll) {
  if (-not $SkipBuild) {
    Write-Host "Building dxf-thumbnailer (release)..."
    Push-Location $crateDir
    try {
      & cargo build --release
      if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }
    } finally {
      Pop-Location
    }
  }
  $Dll = Join-Path $crateDir "target\release\dxf_thumbnailer.dll"
}
if (-not (Test-Path $Dll)) { throw "DLL not found at $Dll" }

$target = $null
if (Test-Path "$clsidKey\InprocServer32") {
  $target = (Get-ItemProperty "$clsidKey\InprocServer32").'(default)'
}
if (-not $target) {
  $target = Join-Path $env:LOCALAPPDATA "Sketchor\dxf_thumbnailer.dll"
  Write-Host "No registered handler found; installing to $target"
} else {
  Write-Host "Registered handler: $target"
}
New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null

if (Test-Path $target) {
  $old = "$target.old"
  Remove-Item $old -Force -ErrorAction SilentlyContinue
  if (Test-Path $old) {
    # The previous .old is still loaded somewhere; park under a unique name.
    $old = "$target.$(Get-Date -Format yyyyMMddHHmmss).old"
  }
  Rename-Item -LiteralPath $target -NewName (Split-Path $old -Leaf)
  Write-Host "Parked old DLL as $old"
}
Copy-Item $Dll $target -Force
Write-Host "Copied new DLL to $target"

# 64-bit regsvr32 (a 32-bit host would register into Wow6432Node).
$regsvr = Join-Path $env:SystemRoot "System32\regsvr32.exe"
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
  $regsvr = Join-Path $env:SystemRoot "Sysnative\regsvr32.exe"
}
$reg = Start-Process $regsvr -ArgumentList "/s `"$target`"" -PassThru -Wait
if ($reg.ExitCode -ne 0) { throw "regsvr32 failed with exit code $($reg.ExitCode)" }

$props = Get-ItemProperty $clsidKey
$inproc = Get-ItemProperty "$clsidKey\InprocServer32"
$problems = @()
if ($inproc.'(default)' -ne $target) { $problems += "InprocServer32 is '$($inproc.'(default)')'" }
if ($inproc.ThreadingModel -ne "Apartment") { $problems += "ThreadingModel is '$($inproc.ThreadingModel)'" }
if ($null -ne $props.DisableProcessIsolation) { $problems += "DisableProcessIsolation is still set" }
if (-not (Test-Path "HKCU:\Software\Classes\SystemFileAssociations\.dxf\ShellEx\{e357fccd-a995-4576-b01f-234630154e96}")) {
  $problems += "SystemFileAssociations\.dxf thumbnail key missing"
}
if ($problems) { throw ("Registration check failed: " + ($problems -join "; ")) }
Write-Host "Registered: Apartment, process isolation on (no DisableProcessIsolation)." -ForegroundColor Green

# A thumbnail surrogate (dllhost) that is already running keeps the old DLL
# loaded until it exits (a few minutes idle), and so does Explorer, which
# loaded it in-process while DisableProcessIsolation was set.
Write-Host ""
Write-Host "Thumbnail surrogates still holding the old DLL (they exit when idle; stopping them is safe):"
Write-Host '  Get-CimInstance Win32_Process -Filter "Name=''dllhost.exe''" | Where-Object CommandLine -match "AB8902B4-09CA-4BB6-B78D-A8F59079A8D5" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }'
Write-Host "To see new thumbnails in Explorer, clear the thumbnail cache (restarts Explorer):"
Write-Host '  Stop-Process -Name explorer -Force'
Write-Host '  Remove-Item "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\thumbcache_*.db" -Force -ErrorAction SilentlyContinue'
Write-Host '  Start-Process explorer.exe'
