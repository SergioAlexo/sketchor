//! Windows Explorer thumbnail provider for `.dxf` drawings, `.svg` (resvg —
//! see native/svg-raster), `.eps`/`.ai` (the embedded TIFF preview — see
//! eps.rs) and `.step`/`.iges` 3D models.
//!
//! Implements an in-process COM server exposing `IThumbnailProvider`,
//! initialised via `IInitializeWithStream` (the main path) or
//! `IInitializeWithFile`. The shell runs it isolated in a surrogate
//! (dllhost) and hands it a stream; inside cloud sync roots (OneDrive,
//! Dropbox, …) a stream is the *only* thing it will hand a thumbnailer, so a
//! file-only handler is skipped there (WTS_E_EXTRACTIONPENDING) and the cloud
//! provider's icon wins. Explorer calls `GetThumbnail`;
//! for a DXF we parse it and rasterise it to an HBITMAP with GDI, for a
//! model we serve the preview Sketchor rendered (or a text-level wireframe
//! when there is none yet — see model.rs). Shares the rendering intent (dark
//! background, light strokes, fit-to-box) with the Sketchor web thumbnails.
//!
//! Build:   cargo build --release
//! Register (admin): regsvr32 dxf_thumbnailer.dll
//! Unregister:       regsvr32 /u dxf_thumbnailer.dll

pub mod eps;
pub mod model;
pub mod render;

use std::ffi::c_void;
use std::sync::atomic::{AtomicI32, Ordering};

use windows::core::{implement, IUnknown, Interface, GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    BOOL, CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, ERROR_ALREADY_INITIALIZED, E_FAIL,
    E_INVALIDARG, E_NOINTERFACE, E_UNEXPECTED, HMODULE, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Gdi::HBITMAP;
use windows::Win32::System::Com::{
    CoTaskMemFree, IClassFactory, IClassFactory_Impl, IStream, STATFLAG_DEFAULT, STATSTG,
    STREAM_SEEK_SET,
};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::UI::Shell::PropertiesSystem::{
    IInitializeWithFile, IInitializeWithFile_Impl, IInitializeWithStream,
    IInitializeWithStream_Impl,
};
use windows::Win32::UI::Shell::{
    IThumbnailProvider, IThumbnailProvider_Impl, SHChangeNotify, SHCNE_ASSOCCHANGED,
    SHCNF_IDLIST, WTSAT_RGB, WTS_ALPHATYPE,
};

use std::cell::RefCell;

// CLSID for this provider: {6F9E2A31-7C4B-4D8E-9A1F-2B3C4D5E6F70}
const CLSID_DXF_THUMB: GUID = GUID::from_u128(0x6f9e2a31_7c4b_4d8e_9a1f_2b3c4d5e6f70);
// Shell's IThumbnailProvider category GUID under .ext\ShellEx.
const SHELLEX_THUMB: &str = "{E357FCCD-A995-4576-B01F-234630154E96}";

/// LockServer count plus live provider instances: `DllCanUnloadNow` must say
/// no while any object exists, or Explorer's periodic CoFreeUnusedLibraries
/// would unmap the code under a thumbnail that is still being drawn. Getting
/// this right is also what lets an updated DLL take effect without a
/// sign-out — Explorer drops the idle old module and loads the new file.
static LOCKS: AtomicI32 = AtomicI32::new(0);
static mut MODULE: HMODULE = HMODULE(std::ptr::null_mut());

/* ----------------------------- provider ----------------------------- */

/// What `Initialize` captured. The stream is read completely inside
/// `IInitializeWithStream::Initialize` and dropped there, so no `IStream`
/// outlives that call.
enum Source {
    /// `IInitializeWithFile`: read lazily from disk in `GetThumbnail`.
    Path(String),
    /// `IInitializeWithStream`: the file's bytes (for EPS, only its TIFF preview).
    Bytes { kind: Kind, bytes: Vec<u8> },
}

/// The file kinds this provider draws. One CLSID serves every extension, so
/// a stream-initialised instance learns its kind from the stream's name
/// (`IStream::Stat`) or, failing that, from the content.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Kind {
    Dxf,
    Svg,
    Step,
    Iges,
    /// Holds just the TIFF preview cut out of a DOS EPS (see eps.rs).
    EpsTiff,
}

fn kind_from_name(name: &str) -> Option<Kind> {
    if eps::is_eps(name) {
        Some(Kind::EpsTiff)
    } else if svg_raster::is_svg(name) {
        Some(Kind::Svg)
    } else if model::is_model(name) {
        Some(if model::is_step(name) { Kind::Step } else { Kind::Iges })
    } else if name.to_ascii_lowercase().ends_with(".dxf") {
        Some(Kind::Dxf)
    } else {
        None
    }
}

/// Content sniffing for a stream with no usable name.
fn kind_from_head(head: &[u8]) -> Kind {
    if head.starts_with(&[0xC5, 0xD0, 0xD3, 0xC6]) {
        return Kind::EpsTiff;
    }
    if dxf_parse::binary::is_binary_dxf(head) {
        return Kind::Dxf;
    }
    let text = String::from_utf8_lossy(head);
    let t = text.trim_start_matches('\u{feff}').trim_start();
    if t.starts_with("ISO-10303-21") {
        Kind::Step
    } else if t.starts_with('<') || head.starts_with(&[0x1f, 0x8b]) {
        // Markup (the 30-byte head may end before `<svg`; a DXF never starts
        // with `<`) or gzip, i.e. SVGZ.
        Kind::Svg
    } else {
        Kind::Dxf
    }
}

/// Largest stream read into memory. Far above any real drawing; a model
/// that size has no sidecar-sized hope of a quick thumbnail anyway.
const MAX_STREAM_BYTES: u64 = 512 * 1024 * 1024;

#[implement(IThumbnailProvider, IInitializeWithStream, IInitializeWithFile)]
struct DxfThumb {
    source: RefCell<Option<Source>>,
}

impl DxfThumb {
    fn new() -> Self {
        LOCKS.fetch_add(1, Ordering::SeqCst);
        DxfThumb { source: RefCell::new(None) }
    }
}

impl Drop for DxfThumb {
    fn drop(&mut self) {
        LOCKS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// A fresh provider, for tests and examples that drive the COM interfaces
/// in-process without going through registration.
#[doc(hidden)]
pub fn create_provider() -> IThumbnailProvider {
    DxfThumb::new().into()
}

fn already_initialized() -> windows::core::Error {
    HRESULT::from_win32(ERROR_ALREADY_INITIALIZED.0).into()
}

/// Runs `f`, turning a panic into E_FAIL: unwinding out of a COM method
/// would abort the surrogate (or Explorer) process.
fn guarded<T>(what: &str, f: impl FnOnce() -> windows::core::Result<T>) -> windows::core::Result<T> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(r) => r,
        Err(_) => {
            trace(&format!("  panic in {what}"));
            Err(E_FAIL.into())
        }
    }
}

impl IInitializeWithFile_Impl for DxfThumb_Impl {
    fn Initialize(&self, pszfilepath: &PCWSTR, _grfmode: u32) -> windows::core::Result<()> {
        if self.source.borrow().is_some() {
            return Err(already_initialized());
        }
        if pszfilepath.is_null() {
            return Err(E_INVALIDARG.into());
        }
        let path = unsafe { pszfilepath.to_string() }.map_err(|_| E_INVALIDARG)?;
        trace(&format!("initialize file {path}"));
        *self.source.borrow_mut() = Some(Source::Path(path));
        Ok(())
    }
}

impl IInitializeWithStream_Impl for DxfThumb_Impl {
    fn Initialize(&self, pstream: Option<&IStream>, _grfmode: u32) -> windows::core::Result<()> {
        if self.source.borrow().is_some() {
            return Err(already_initialized());
        }
        let stream = pstream.ok_or_else(|| windows::core::Error::from(E_INVALIDARG))?;
        let src = guarded("initialize", || read_source(stream))?;
        *self.source.borrow_mut() = Some(src);
        Ok(())
    }
}

/// Stream name and size from `IStream::Stat` (the name is the file name for
/// the streams the shell creates). The name buffer is CoTaskMem-allocated
/// and freed here.
fn stream_stat(stream: &IStream) -> (Option<String>, Option<u64>) {
    let mut st = STATSTG::default();
    if unsafe { stream.Stat(&mut st, STATFLAG_DEFAULT) }.is_err() {
        return (None, None);
    }
    let name = if st.pwcsName.is_null() {
        None
    } else {
        let n = unsafe { st.pwcsName.to_string() }.ok();
        unsafe { CoTaskMemFree(Some(st.pwcsName.0 as *const c_void)) };
        n
    };
    (name, Some(st.cbSize))
}

/// Reads up to `max` bytes from the stream's current position.
fn read_up_to(stream: &IStream, max: u64) -> windows::core::Result<Vec<u8>> {
    const CHUNK: usize = 1 << 20;
    let mut out = Vec::new();
    let mut buf = vec![0u8; CHUNK];
    while (out.len() as u64) < max {
        let want = (max - out.len() as u64).min(CHUNK as u64) as u32;
        let mut got = 0u32;
        let hr = unsafe { stream.Read(buf.as_mut_ptr() as *mut c_void, want, Some(&mut got)) };
        hr.ok()?; // S_FALSE (short read at EOF) is a success code
        if got == 0 {
            break;
        }
        out.extend_from_slice(&buf[..got as usize]);
    }
    Ok(out)
}

fn read_source(stream: &IStream) -> windows::core::Result<Source> {
    let (name, size) = stream_stat(stream);
    trace(&format!("initialize stream {:?} {:?} bytes", name, size));
    if size.is_some_and(|s| s > MAX_STREAM_BYTES) {
        return Err(E_FAIL.into());
    }
    let named = name.as_deref().and_then(kind_from_name);
    // The first 30 bytes are enough to sniff, and are the DOS EPS header.
    let head = read_up_to(stream, 30)?;
    let kind = named.unwrap_or_else(|| kind_from_head(&head));
    if kind == Kind::EpsTiff {
        // Only the TIFF preview: a Photoshop EPS can be hundreds of MB.
        let (off, len) = eps::tiff_range(&head).ok_or_else(|| windows::core::Error::from(E_FAIL))?;
        if len == 0 || len > eps::MAX_TIFF_BYTES {
            return Err(E_FAIL.into());
        }
        unsafe { stream.Seek(off as i64, STREAM_SEEK_SET, None)? };
        let tiff = read_up_to(stream, len)?;
        return Ok(Source::Bytes { kind, bytes: tiff });
    }
    let mut bytes = head;
    let rest = read_up_to(stream, MAX_STREAM_BYTES - bytes.len() as u64)?;
    bytes.extend_from_slice(&rest);
    trace(&format!("  read {} bytes as {:?}", bytes.len(), kind));
    Ok(Source::Bytes { kind, bytes })
}

/// Largest edge drawn. Explorer asks for at most 2560 today.
const MAX_THUMB_PX: u32 = 4096;

impl IThumbnailProvider_Impl for DxfThumb_Impl {
    fn GetThumbnail(
        &self,
        cx: u32,
        phbmp: *mut HBITMAP,
        pdwalpha: *mut WTS_ALPHATYPE,
    ) -> windows::core::Result<()> {
        if phbmp.is_null() || cx == 0 {
            return Err(E_INVALIDARG.into());
        }
        unsafe { *phbmp = HBITMAP::default() };
        let size = cx.min(MAX_THUMB_PX);
        let source = self.source.borrow();
        let source = source.as_ref().ok_or_else(|| windows::core::Error::from(E_UNEXPECTED))?;
        let hbmp = guarded("get-thumbnail", || {
            let r = match source {
                Source::Path(path) => thumbnail_for(path, size),
                Source::Bytes { kind, bytes } => thumbnail_from_bytes(*kind, bytes, size),
            };
            r.ok_or_else(|| windows::core::Error::from(E_FAIL))
        })?;
        unsafe {
            *phbmp = hbmp;
            if !pdwalpha.is_null() {
                *pdwalpha = WTSAT_RGB;
            }
        }
        Ok(())
    }
}

/// Opt-in trace for diagnosing "no preview in Explorer": create an empty
/// `%LOCALAPPDATA%\Sketchor\thumb-debug.log` and every request the shell
/// makes gets appended to it (path, size, which tier answered). Explorer
/// gives no other signal about what a thumbnail handler did.
fn trace(msg: &str) {
    let Some(dir) = model::cache_dir().and_then(|d| d.parent().map(|p| p.to_path_buf())) else { return };
    let log = dir.join("thumb-debug.log");
    if !log.exists() {
        return;
    }
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().append(true).open(log) {
        let _ = writeln!(f, "[pid {}] {msg}", std::process::id());
    }
}

/// Renders the thumbnail for a file on disk (`IInitializeWithFile`), or None
/// when there is nothing to show (Explorer then falls back to the icon).
fn thumbnail_for(path: &str, size: u32) -> Option<HBITMAP> {
    trace(&format!("request {size}px {path}"));
    let kind = kind_from_name(path).unwrap_or(Kind::Dxf);
    if kind == Kind::EpsTiff {
        // Range reads: only the header and the preview, never the body.
        let p = eps::preview(path);
        trace(&format!("  eps preview {}", if p.is_some() { "found" } else { "none" }));
        let p = p?;
        return render::bitmap_from_rgba(&p.rgba, p.size, size).ok();
    }
    let len = std::fs::metadata(path).ok()?.len();
    if len > MAX_STREAM_BYTES {
        return None;
    }
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) => {
            trace(&format!("  read failed: {e}"));
            return None;
        }
    };
    thumbnail_from_bytes(kind, &bytes, size)
}

/// Renders the thumbnail for a file's bytes. The single drawing path behind
/// both initialisers.
fn thumbnail_from_bytes(kind: Kind, bytes: &[u8], size: u32) -> Option<HBITMAP> {
    let deadline = std::time::Instant::now() + render::BUDGET;
    trace(&format!("render {size}px {:?} {} bytes", kind, bytes.len()));
    if bytes.is_empty() {
        return None;
    }
    match kind {
        Kind::EpsTiff => {
            let p = eps::preview_from_tiff(bytes);
            trace(&format!("  eps preview {}", if p.is_some() { "decoded" } else { "unreadable" }));
            let p = p?;
            render::bitmap_from_rgba(&p.rgba, p.size, size).ok()
        }
        Kind::Svg => {
            // SV-07: the preview Sketchor rendered for this exact file when there is one (tier 1), else resvg (tier 2).
            if bytes.len() > svg_raster::MAX_SVG_BYTES {
                trace("  svg too big");
                return None;
            }
            if let Some(p) = model::sidecar(bytes) {
                trace(&format!("  svg sidecar {}px", p.size));
                return render::bitmap_from_rgba(&p.rgba, p.size, size).ok();
            }
            let r = svg_raster::render_svg(bytes, size.clamp(16, 1024));
            trace(&format!("  svg resvg {}", if r.is_some() { "ok" } else { "nothing drawn" }));
            let r = r?;
            render::bitmap_from_rgba(&r.rgba, r.size, size).ok()
        }
        Kind::Step | Kind::Iges => {
            if let Some(p) = model::sidecar(bytes) {
                let r = render::bitmap_from_rgba(&p.rgba, p.size, size);
                trace(&format!("  sidecar {}px -> {}", p.size, if r.is_ok() { "ok" } else { "bitmap failed" }));
                return r.ok();
            }
            if kind == Kind::Iges {
                trace("  iges: no sidecar");
                return None;
            }
            let text = String::from_utf8_lossy(bytes);
            let shapes = model::wireframe_step(&text);
            trace(&format!("  no sidecar; wireframe {} segments", shapes.len()));
            if shapes.is_empty() {
                return None;
            }
            let r = render::render_thumbnail_until(&shapes, size, deadline);
            trace(&format!("  render -> {}", if r.is_ok() { "ok" } else { "failed" }));
            r.ok()
        }
        Kind::Dxf => {
            let shapes = dxf_parse::parse_bytes(bytes);
            if shapes.is_empty() {
                // Nothing drawable (or not a DXF at all): let Explorer show the icon.
                trace("  dxf: no shapes");
                return None;
            }
            let r = render::render_thumbnail_until(&shapes, size, deadline);
            trace(&format!("  dxf {} shapes -> {}", shapes.len(), if r.is_ok() { "ok" } else { "failed" }));
            r.ok()
        }
    }
}

/* --------------------------- class factory -------------------------- */

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(
        &self,
        punkouter: Option<&IUnknown>,
        riid: *const GUID,
        ppvobject: *mut *mut c_void,
    ) -> windows::core::Result<()> {
        unsafe {
            if !ppvobject.is_null() {
                *ppvobject = std::ptr::null_mut();
            }
        }
        if punkouter.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let provider: IUnknown = DxfThumb::new().into();
        let hr = unsafe { provider.query(riid, ppvobject) };
        trace(&format!("create-instance riid={:?} -> {:?}", unsafe { *riid }, hr));
        hr.ok()
    }

    fn LockServer(&self, flock: BOOL) -> windows::core::Result<()> {
        if flock.as_bool() {
            LOCKS.fetch_add(1, Ordering::SeqCst);
        } else {
            LOCKS.fetch_sub(1, Ordering::SeqCst);
        }
        Ok(())
    }
}

/* ------------------------------ exports ----------------------------- */

#[no_mangle]
extern "system" fn DllMain(hinst: HMODULE, reason: u32, _reserved: *mut c_void) -> BOOL {
    // DLL_PROCESS_ATTACH == 1
    if reason == 1 {
        unsafe { MODULE = hinst };
    }
    true.into()
}

#[no_mangle]
extern "system" fn DllGetClassObject(
    rclsid: *const GUID,
    riid: *const GUID,
    ppv: *mut *mut c_void,
) -> HRESULT {
    unsafe {
        if ppv.is_null() {
            return E_INVALIDARG;
        }
        *ppv = std::ptr::null_mut();
        trace(&format!("get-class-object clsid={:?} riid={:?}", *rclsid, *riid));
        if *rclsid != CLSID_DXF_THUMB {
            return CLASS_E_CLASSNOTAVAILABLE;
        }
        let factory: IClassFactory = Factory.into();
        match factory.query(riid, ppv) {
            S_OK => S_OK,
            _ => E_NOINTERFACE,
        }
    }
}

#[no_mangle]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    if LOCKS.load(Ordering::SeqCst) == 0 {
        S_OK
    } else {
        S_FALSE
    }
}

fn module_path() -> String {
    let mut buf = [0u16; 260];
    let len = unsafe { GetModuleFileNameW(MODULE, &mut buf) } as usize;
    String::from_utf16_lossy(&buf[..len])
}

#[no_mangle]
extern "system" fn DllRegisterServer() -> HRESULT {
    let clsid = format!("{{{:?}}}", CLSID_DXF_THUMB);
    let dll = module_path();
    if register(&clsid, &dll).is_err() {
        return E_UNEXPECTED;
    }
    // Tell the shell the associations changed, so it drops the handler it
    // cached for these extensions and its surrogate picks up the new one.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    S_OK
}

#[no_mangle]
extern "system" fn DllUnregisterServer() -> HRESULT {
    let clsid = format!("{{{:?}}}", CLSID_DXF_THUMB);
    let _ = unregister(&clsid);
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
    S_OK
}

/* --------------------------- registration --------------------------- */

use windows::core::PCWSTR as RegStr;
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegDeleteTreeW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ,
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Per-user class-registration root. We register under `HKCU\Software\Classes`
/// rather than `HKEY_CLASSES_ROOT`: `.dxf` and `CLSID` already exist in the
/// machine-wide HKLM hive, so a non-elevated `HKCR` write resolves toward HKLM
/// and fails with ACCESS_DENIED (regsvr32 exit 5) — silently dropping the
/// handler. HKCU always succeeds and Explorer merges it into HKCR at read time.
fn classes(path: &str) -> String {
    format!("Software\\Classes\\{path}")
}

fn create_key(path: &str) -> Result<HKEY, ()> {
    let mut hkey = HKEY::default();
    let p = wide(&classes(path));
    let rc = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            RegStr(p.as_ptr()),
            0,
            RegStr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            None,
            &mut hkey,
            None,
        )
    };
    if rc.is_ok() {
        Ok(hkey)
    } else {
        Err(())
    }
}

fn set_string(path: &str, name: Option<&str>, value: &str) -> Result<(), ()> {
    let hkey = create_key(path)?;
    let val = wide(value);
    let bytes = unsafe {
        std::slice::from_raw_parts(val.as_ptr() as *const u8, val.len() * 2)
    };
    let name_w = name.map(wide);
    let name_ptr = name_w
        .as_ref()
        .map(|n| RegStr(n.as_ptr()))
        .unwrap_or(RegStr::null());
    let rc = unsafe { RegSetValueExW(hkey, name_ptr, 0, REG_SZ, Some(bytes)) };
    unsafe { let _ = RegCloseKey(hkey); };
    if rc.is_ok() {
        Ok(())
    } else {
        Err(())
    }
}

/// Removes a value if it is there; a missing value is not an error.
fn delete_value(path: &str, name: &str) {
    let key = wide(&classes(path));
    let name_w = wide(name);
    unsafe {
        let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, RegStr(key.as_ptr()), RegStr(name_w.as_ptr()));
    }
}

/// Extensions this provider handles. STEP/IGES previews come from the
/// sidecar cache or the wireframe fallback — see model.rs; EPS/AI from the
/// file's own TIFF preview — see eps.rs.
const EXTENSIONS: [&str; 8] = [".dxf", ".step", ".stp", ".iges", ".igs", ".eps", ".ai", ".svg"];
/// SV-07: extensions other programs commonly preview (PowerToys, Inkscape for
/// SVG). These are registered only under `SystemFileAssociations`, which the
/// shell consults after `<ext>\ShellEx` — so an installed SVG handler keeps
/// winning and uninstalling Sketchor never deletes its keys.
const SYSASSOC_ONLY: [&str; 1] = [".svg"];

fn register(clsid: &str, dll: &str) -> Result<(), ()> {
    let base = format!("CLSID\\{clsid}");
    set_string(&base, None, "Sketchor Thumbnail Provider")?;
    let inproc = format!("{base}\\InprocServer32");
    set_string(&inproc, None, dll)?;
    set_string(&inproc, Some("ThreadingModel"), "Apartment")?;
    // Run isolated in the shell's surrogate (dllhost), stream-initialised,
    // as Windows recommends. Older builds set DisableProcessIsolation=1 to
    // get a file path inside Explorer; that made the handler invisible in
    // cloud sync roots (OneDrive), so remove it from an existing install.
    delete_value(&base, "DisableProcessIsolation");
    // Associate each extension with this thumbnail provider. Register at the
    // extension level and under SystemFileAssociations (the shell consults
    // both, and the latter survives even if another app owns the ProgID).
    for ext in EXTENSIONS {
        if !SYSASSOC_ONLY.contains(&ext) {
            set_string(&format!("{ext}\\ShellEx\\{SHELLEX_THUMB}"), None, clsid)?;
        }
        set_string(
            &format!("SystemFileAssociations\\{ext}\\ShellEx\\{SHELLEX_THUMB}"),
            None,
            clsid,
        )?;
    }
    Ok(())
}

fn unregister(clsid: &str) -> Result<(), ()> {
    let base = wide(&classes(&format!("CLSID\\{clsid}")));
    unsafe {
        let _ = RegDeleteTreeW(HKEY_CURRENT_USER, RegStr(base.as_ptr()));
    }
    for ext in EXTENSIONS {
        let assoc = wide(&classes(&format!("{ext}\\ShellEx\\{SHELLEX_THUMB}")));
        let sysassoc = wide(&classes(&format!(
            "SystemFileAssociations\\{ext}\\ShellEx\\{SHELLEX_THUMB}"
        )));
        unsafe {
            if !SYSASSOC_ONLY.contains(&ext) {
                let _ = RegDeleteTreeW(HKEY_CURRENT_USER, RegStr(assoc.as_ptr()));
            }
            let _ = RegDeleteTreeW(HKEY_CURRENT_USER, RegStr(sysassoc.as_ptr()));
        }
    }
    Ok(())
}
