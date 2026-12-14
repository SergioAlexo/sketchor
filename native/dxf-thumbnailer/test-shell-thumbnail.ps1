<#
.SYNOPSIS
  Asks the shell for a thumbnail the way Explorer does and reports the HRESULT.

.DESCRIPTION
  For each path: SHCreateItemFromParsingName -> IShellItemImageFactory::GetImage
  with SIIGBF_THUMBNAILONLY, so the shell must use a thumbnail handler and
  fails instead of falling back to the file's icon. S_OK means the registered
  handler (our DLL, isolated in dllhost) produced a bitmap.

  Run it on a DXF in a normal folder and on one inside a OneDrive (or other
  cloud) sync root. 0x8004B205 (WTS_E_EXTRACTIONPENDING) inside the sync root
  is the symptom of a handler without IInitializeWithStream.

  The shell caches thumbnails by path and modified time. If a file was looked
  at before the handler changed, copy it to a fresh name (or clear
  thumbcache_*.db) to be sure the result comes from the handler you have now.

.PARAMETER Path
  One or more files to test.

.PARAMETER Size
  Requested edge in pixels (default 256).

.PARAMETER SaveDir
  If given, each thumbnail is saved there as <name>.thumb.png.

.EXAMPLE
  ./test-shell-thumbnail.ps1 C:\Temp\part.dxf, "$env:OneDrive\Drawings\part.dxf"
#>
param(
  [Parameter(Mandatory = $true, Position = 0)][string[]]$Path,
  [int]$Size = 256,
  [string]$SaveDir
)

$ErrorActionPreference = "Stop"

if (-not ("SketchorThumbTest.Probe" -as [type])) {
  Add-Type -Language CSharp -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

namespace SketchorThumbTest {
  [StructLayout(LayoutKind.Sequential)]
  public struct SIZE { public int cx; public int cy; }

  [StructLayout(LayoutKind.Sequential)]
  public struct BITMAP {
    public int bmType; public int bmWidth; public int bmHeight; public int bmWidthBytes;
    public ushort bmPlanes; public ushort bmBitsPixel; public IntPtr bmBits;
  }

  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IShellItemImageFactory {
    [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm);
  }

  public class Result {
    public int HResult; public int Width; public int Height; public int Bpp; public double Ms; public IntPtr Bitmap;
  }

  public static class Probe {
    const int SIIGBF_THUMBNAILONLY = 0x08;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid,
      [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

    [DllImport("gdi32.dll")]
    static extern int GetObject(IntPtr h, int c, out BITMAP bm);

    [DllImport("gdi32.dll")]
    public static extern bool DeleteObject(IntPtr h);

    // Shell items want an STA; PowerShell 7 runs scripts in an MTA.
    public static Result Run(string path, int size) {
      Result r = null;
      Exception err = null;
      var t = new Thread(() => {
        try { r = RunSta(path, size); } catch (Exception e) { err = e; }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.Start();
      t.Join();
      if (err != null) throw err;
      return r;
    }

    static Result RunSta(string path, int size) {
      var r = new Result();
      Guid iid = typeof(IShellItemImageFactory).GUID;
      IShellItemImageFactory f;
      int hr = SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out f);
      if (hr != 0) { r.HResult = hr; return r; }
      var sw = System.Diagnostics.Stopwatch.StartNew();
      IntPtr hbmp;
      r.HResult = f.GetImage(new SIZE { cx = size, cy = size }, SIIGBF_THUMBNAILONLY, out hbmp);
      r.Ms = sw.Elapsed.TotalMilliseconds;
      Marshal.ReleaseComObject(f);
      if (r.HResult == 0 && hbmp != IntPtr.Zero) {
        BITMAP bm;
        GetObject(hbmp, Marshal.SizeOf(typeof(BITMAP)), out bm);
        r.Width = bm.bmWidth; r.Height = Math.Abs(bm.bmHeight); r.Bpp = bm.bmBitsPixel;
        r.Bitmap = hbmp;
      }
      return r;
    }
  }
}
"@
}

$failed = 0
foreach ($p in $Path) {
  $full = (Resolve-Path -LiteralPath $p).ProviderPath
  $attrs = (Get-Item -LiteralPath $full -Force).Attributes
  $r = [SketchorThumbTest.Probe]::Run($full, $Size)
  $hex = "0x{0:X8}" -f $r.HResult
  if ($r.HResult -eq 0) {
    Write-Host ("PASS  S_OK  {0}x{1} {2}bpp  {3:N0} ms  [{4}]  {5}" -f $r.Width, $r.Height, $r.Bpp, $r.Ms, $attrs, $full) -ForegroundColor Green
    if ($SaveDir) {
      New-Item -ItemType Directory -Force -Path $SaveDir | Out-Null
      Add-Type -AssemblyName System.Drawing
      $img = [System.Drawing.Image]::FromHbitmap($r.Bitmap)
      $out = Join-Path $SaveDir ([IO.Path]::GetFileName($full) + ".thumb.png")
      $img.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
      $img.Dispose()
      Write-Host "      saved $out"
    }
    [void][SketchorThumbTest.Probe]::DeleteObject($r.Bitmap)
  } else {
    $why = switch ($r.HResult) {
      -2147175931 { "WTS_E_EXTRACTIONPENDING: no usable handler here (stream init missing?)" }
      -2147175936 { "WTS_E_FAILEDEXTRACTION: the handler ran and returned a failure" }
      -2147175935 { "WTS_E_EXTRACTIONTIMEDOUT: the handler took too long" }
      -2147175934 { "WTS_E_SURROGATEUNAVAILABLE: the isolation surrogate (dllhost) could not start" }
      -2147221164 { "REGDB_E_CLASSNOTREG: handler not registered" }
      default { "" }
    }
    Write-Host ("FAIL  {0}  {1}  [{2}]  {3}" -f $hex, $why, $attrs, $full) -ForegroundColor Red
    $failed++
  }
}
if ($failed) { exit 1 }
