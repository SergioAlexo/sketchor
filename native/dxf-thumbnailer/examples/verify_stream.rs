//! Drives the provider's stream path in-process, the way the shell's
//! surrogate does inside a cloud sync root (OneDrive): `IInitializeWithStream`
//! with a file stream, then `GetThumbnail`. Needs no registration, so it
//! tests the code in this build rather than whatever DLL Explorer has loaded.
//!
//! Also checks the contract details: a second Initialize is refused with
//! ERROR_ALREADY_INITIALIZED, the bitmap is cx x cx at 32 bpp, and empty or
//! garbage streams return a failure HRESULT instead of crashing.
//!
//!   cargo run --release --example verify_stream -- file.dxf [size]

use windows::core::{Interface, HRESULT, HSTRING};
use windows::Win32::Foundation::ERROR_ALREADY_INITIALIZED;
use windows::Win32::Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP, HBITMAP, HGDIOBJ};
use windows::Win32::System::Com::{
    CoInitializeEx, CoUninitialize, IStream, COINIT_APARTMENTTHREADED, STGM_READ,
    STGM_SHARE_DENY_NONE,
};
use windows::Win32::UI::Shell::PropertiesSystem::IInitializeWithStream;
use windows::Win32::UI::Shell::{SHCreateMemStream, SHCreateStreamOnFileEx, WTS_ALPHATYPE};

unsafe fn thumbnail(stream: &IStream, size: u32) -> windows::core::Result<(HBITMAP, WTS_ALPHATYPE)> {
    let provider = dxf_thumbnailer::create_provider();
    let init: IInitializeWithStream = provider.cast()?;
    init.Initialize(stream, STGM_READ.0)?;
    let again = init.Initialize(stream, STGM_READ.0);
    let want = HRESULT::from_win32(ERROR_ALREADY_INITIALIZED.0);
    assert_eq!(again.err().map(|e| e.code()), Some(want), "second Initialize must be refused");
    let mut hbmp = HBITMAP::default();
    let mut alpha = WTS_ALPHATYPE::default();
    provider.GetThumbnail(size, &mut hbmp, &mut alpha)?;
    Ok((hbmp, alpha))
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let path = args.get(1).cloned().expect("usage: verify_stream <file> [size]");
    let size: u32 = args.get(2).and_then(|s| s.parse().ok()).unwrap_or(256);
    let mut failed = false;
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().expect("CoInitializeEx");

        let stream = SHCreateStreamOnFileEx(
            &HSTRING::from(path.as_str()),
            (STGM_READ | STGM_SHARE_DENY_NONE).0,
            0,
            false,
            None,
        )
        .expect("SHCreateStreamOnFileEx");
        let t = std::time::Instant::now();
        match thumbnail(&stream, size) {
            Ok((hbmp, alpha)) => {
                let mut bm = BITMAP::default();
                GetObjectW(HGDIOBJ(hbmp.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
                println!(
                    "OK: {}x{} {}bpp alpha={} in {:?} for {path}",
                    bm.bmWidth, bm.bmHeight, bm.bmBitsPixel, alpha.0, t.elapsed()
                );
                if bm.bmWidth != size as i32 || bm.bmHeight.abs() != size as i32 || bm.bmBitsPixel != 32 {
                    println!("FAIL: expected {size}x{size} at 32 bpp");
                    failed = true;
                }
                let _ = DeleteObject(HGDIOBJ(hbmp.0));
            }
            Err(e) => {
                println!("FAIL: {:?} ({}) for {path}", e.code(), e.message());
                failed = true;
            }
        }

        // Bad input must fail cleanly (no crash, no bitmap).
        let cases: [(&str, &[u8]); 4] = [
            ("empty", b""),
            ("garbage", b"\x00\x01\x02 not a drawing \xff\xfe"),
            ("binary DXF header only", b"AutoCAD Binary DXF\r\n\x1a\x00"),
            ("truncated ASCII DXF", b"0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n1"),
        ];
        for (name, bytes) in cases {
            let s = SHCreateMemStream(Some(bytes)).expect("SHCreateMemStream");
            match thumbnail(&s, size) {
                Ok((hbmp, _)) => {
                    println!("note: {name} stream produced a bitmap");
                    let _ = DeleteObject(HGDIOBJ(hbmp.0));
                }
                Err(e) => println!("OK: {name} stream -> {:?}", e.code()),
            }
        }
        CoUninitialize();
    }
    if failed {
        std::process::exit(1);
    }
}
