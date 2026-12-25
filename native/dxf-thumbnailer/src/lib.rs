//! Windows Explorer thumbnail provider for `.dxf` drawings, `.svg` (resvg —
//! see native/svg-raster), `.eps`/`.ai` (the embedded TIFF preview),
//! `.step`/`.iges` 3D models, Inventor/SolidWorks files (their saved preview)
//! and `.stl`/`.3mf`/`.3dm` (saved preview or a software render) — the pictures
//! that need no Windows API live in native/file-preview.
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

pub mod model;
pub mod render;

use file_preview::{Format, Preview};
use std::ffi::c_void;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicI32, Ordering};

use windows::core::{implement, IUnknown, Interface, GUID, HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    BOOL, CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, ERROR_ALREADY_INITIALIZED, E_FAIL,
    E_INVALIDARG, E_NOINTERFACE, E_UNEXPECTED, HMODULE, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Gdi::HBITMAP;
use windows::Win32::System::Com::{
    CoTaskMemFree, IClassFactory, IClassFactory_Impl, IStream, STATFLAG_DEFAULT, STATSTG,
    STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET,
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

/// What `Initialize` captured. A stream is read inside
/// `IInitializeWithStream::Initialize` and dropped there, so no `IStream`
/// outlives that call.
enum Source {
    /// `IInitializeWithFile`: read lazily from disk in `GetThumbnail`.
    Path(String),
    /// `IInitializeWithStream`.
    Read(Content),
}

/// What a thumbnail is drawn from.
enum Content {
    /// The picture the file carries.
    Picture(Preview),
    /// The file's bytes.
    Bytes(Kind, Vec<u8>),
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
    /// Read by native/file-preview.
    Preview(Format),
}

fn kind_from_name(name: &str) -> Option<Kind> {
    if let Some(format) = Format::of(name) {
        Some(Kind::Preview(format))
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

/// Content sniffing for a stream with no usable name. A binary STL has no
/// mark of its own and ends up as a DXF with nothing in it, i.e. the icon.
fn kind_from_head(head: &[u8]) -> Kind {
    if head.starts_with(&[0xC5, 0xD0, 0xD3, 0xC6]) {
        return Kind::Preview(Format::Eps);
    }
    // An OLE2 file (Inventor, older SolidWorks) or a SolidWorks 2015+ block.
    if head.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) || head.get(4..10) == Some(&[0x14, 0, 6, 0, 8, 0]) && !head.starts_with(b"PK") {
        return Kind::Preview(Format::Mcad);
    }
    if head.starts_with(b"PK\x03\x04") {
        return Kind::Preview(Format::ThreeMf);
    }
    if head.starts_with(b"3D Geometry File Format") {
        return Kind::Preview(Format::Rhino);
    }
    if dxf_parse::binary::is_binary_dxf(head) {
        return Kind::Dxf;
    }
    let text = String::from_utf8_lossy(head);
    let t = text.trim_start_matches('\u{feff}').trim_start();
    if t.starts_with("ISO-10303-21") {
        Kind::Step
    } else if t.starts_with("solid") {
        Kind::Preview(Format::Stl)
    } else if t.starts_with('<') || head.starts_with(&[0x1f, 0x8b]) {
        // Markup (the head may end before `<svg`; a DXF never starts
        // with `<`) or gzip, i.e. SVGZ.
        Kind::Svg
    } else {
        Kind::Dxf
    }
}

/// Largest drawing read into memory (meshes: `file_preview::MAX_MESH_FILE`).
/// Far above any real one. A picture saved inside a file is not limited by
/// it: only the parts leading to that picture are read.
const MAX_READ_BYTES: u64 = 512 * 1024 * 1024;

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
        let content = guarded("initialize", || {
            let name = stream_name(stream);
            trace(&format!("initialize stream {name:?}"));
            read_content(name.as_deref().and_then(kind_from_name), BufReader::new(ComStream(stream)))
                .ok_or_else(|| windows::core::Error::from(E_FAIL))
        })?;
        *self.source.borrow_mut() = Some(Source::Read(content));
        Ok(())
    }
}

/// The name from `IStream::Stat` (the file name for the streams the shell
/// creates). The buffer is CoTaskMem-allocated and freed here.
fn stream_name(stream: &IStream) -> Option<String> {
    let mut st = STATSTG::default();
    unsafe { stream.Stat(&mut st, STATFLAG_DEFAULT) }.ok()?;
    if st.pwcsName.is_null() {
        return None;
    }
    let name = unsafe { st.pwcsName.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(st.pwcsName.0 as *const c_void)) };
    name
}

/// The shell's stream as an ordinary Rust reader, so a file and a stream go
/// through the same code.
struct ComStream<'a>(&'a IStream);

impl Read for ComStream<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let want = buf.len().min(1 << 30) as u32;
        let mut got = 0u32;
        // S_FALSE (a short read at the end) is a success code.
        unsafe { self.0.Read(buf.as_mut_ptr() as *mut c_void, want, Some(&mut got)) }
            .ok()
            .map_err(std::io::Error::other)?;
        Ok(got.min(want) as usize)
    }
}

impl Seek for ComStream<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let (origin, by) = match to {
            SeekFrom::Start(n) => (STREAM_SEEK_SET, i64::try_from(n).map_err(std::io::Error::other)?),
            SeekFrom::Current(n) => (STREAM_SEEK_CUR, n),
            SeekFrom::End(n) => (STREAM_SEEK_END, n),
        };
        let mut at = 0u64;
        unsafe { self.0.Seek(by, origin, Some(&mut at)) }.map_err(std::io::Error::other)?;
        Ok(at)
    }
}

/// Reads what the thumbnail needs: the picture saved in the file when there
/// is one, else the whole file. `kind` is what the name says, if anything.
fn read_content<R: Read + Seek>(kind: Option<Kind>, mut file: R) -> Option<Content> {
    let len = file.seek(SeekFrom::End(0)).ok()?;
    file.rewind().ok()?;
    let kind = match kind {
        Some(k) => k,
        None => {
            let mut head = Vec::new();
            file.by_ref().take(64).read_to_end(&mut head).ok()?;
            kind_from_head(&head)
        }
    };
    trace(&format!("  {kind:?}, {len} bytes"));
    let mut max = MAX_READ_BYTES;
    if let Kind::Preview(format) = kind {
        if let Some(p) = file_preview::embedded_in(format, &mut file) {
            trace(&format!("  saved preview {}px", p.size));
            return Some(Content::Picture(p));
        }
        if matches!(format, Format::Eps | Format::Mcad) {
            trace("  no saved preview");
            return None;
        }
        max = file_preview::MAX_MESH_FILE;
    }
    if len == 0 || len > max {
        trace("  empty or too big");
        return None;
    }
    file.rewind().ok()?;
    let mut bytes = Vec::new();
    file.take(max).read_to_end(&mut bytes).ok()?;
    Some(Content::Bytes(kind, bytes))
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
                Source::Read(content) => draw(content, size),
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
    let file = std::fs::File::open(path).ok()?;
    draw(&read_content(kind_from_name(path), BufReader::new(file))?, size)
}

/// The single drawing path behind both initialisers.
fn draw(content: &Content, size: u32) -> Option<HBITMAP> {
    let deadline = std::time::Instant::now() + render::BUDGET;
    let (kind, bytes) = match content {
        Content::Picture(p) => return render::bitmap_from_rgba(&p.rgba, p.size, size).ok(),
        Content::Bytes(kind, bytes) => (*kind, bytes.as_slice()),
    };
    trace(&format!("render {size}px {kind:?}"));
    match kind {
        Kind::Preview(format) => {
            // The preview Sketchor rendered for these exact bytes, else the mesh drawn here.
            let (from, p) = match model::sidecar(bytes) {
                Some(p) => ("sidecar", p),
                None => ("rendered mesh", file_preview::rendered_from(format, bytes, size.max(16))?),
            };
            trace(&format!("  {from} {}px", p.size));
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
/// sidecar cache or the wireframe fallback — see model.rs; the rest from
/// native/file-preview or native/svg-raster.
const EXTENSIONS: [&str; 17] = [
    ".dxf", ".step", ".stp", ".iges", ".igs", ".eps", ".ai", ".svg", ".ipt", ".iam", ".idw", ".sldprt", ".sldasm", ".slddrw",
    ".stl", ".3mf", ".3dm",
];
/// SV-07: extensions other programs commonly preview (PowerToys, Inkscape for
/// SVG). These are registered only under `SystemFileAssociations`, which the
/// shell consults after `<ext>\ShellEx` — so an installed SVG handler keeps
/// winning and uninstalling Sketchor never deletes its keys.
/// Inventor, SolidWorks and Rhino files and printing meshes (Windows itself,
/// F3D and slicers preview those) the same: their own handlers keep winning.
const SYSASSOC_ONLY: [&str; 10] = [".svg", ".ipt", ".iam", ".idw", ".sldprt", ".sldasm", ".slddrw", ".stl", ".3mf", ".3dm"];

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

#[cfg(test)]
mod tests {
    //! What Explorer does with this DLL, in this process: class factory, file
    //! path or stream, bitmap. A mesh that breaks here shows as a bare icon, and a panic
    //! would take Explorer's process with it.
    use super::*;
    use windows::core::HSTRING;
    use windows::Win32::Graphics::Gdi::{DeleteObject, GetObjectW, BITMAP, HBITMAP};
    use windows::Win32::System::Com::STGM_READ;
    use windows::Win32::UI::Shell::{SHCreateMemStream, SHCreateStreamOnFileEx};

    type Seen = (i32, Vec<[u8; 3]>);

    unsafe fn provider() -> IThumbnailProvider {
        let mut raw = std::ptr::null_mut();
        assert_eq!(DllGetClassObject(&CLSID_DXF_THUMB, &IClassFactory::IID, &mut raw), S_OK);
        IClassFactory::from_raw(raw).CreateInstance(None).unwrap()
    }

    unsafe fn picture(provider: &IThumbnailProvider, size: u32) -> Option<Seen> {
        let (mut bitmap, mut alpha) = (HBITMAP::default(), WTS_ALPHATYPE::default());
        provider.GetThumbnail(size, &mut bitmap, &mut alpha).ok()?;
        let mut info = BITMAP::default();
        GetObjectW(bitmap, std::mem::size_of::<BITMAP>() as i32, Some(&mut info as *mut _ as *mut c_void));
        let bgra = std::slice::from_raw_parts(info.bmBits as *const u8, (info.bmWidth * info.bmHeight * 4) as usize);
        assert!(bgra.chunks_exact(4).all(|p| p[3] == 255), "Explorer would show this black");
        let pixels = bgra.chunks_exact(4).map(|p| [p[2], p[1], p[0]]).collect();
        let _ = DeleteObject(bitmap);
        Some((info.bmWidth, pixels))
    }

    fn ask_stream(stream: &IStream, size: u32) -> Option<Seen> {
        unsafe {
            let provider = provider();
            let init: IInitializeWithStream = provider.cast().unwrap();
            init.Initialize(stream, STGM_READ.0).ok()?;
            assert_eq!(init.Initialize(stream, STGM_READ.0).unwrap_err().code(), already_initialized().code());
            picture(&provider, size)
        }
    }

    /// Side and pixels' RGB of what Explorer would show for `path`: the same
    /// from the path and from the stream it hands over in OneDrive.
    fn ask(path: &std::path::Path, size: u32) -> Option<Seen> {
        let by_path = unsafe {
            let provider = provider();
            let init: IInitializeWithFile = provider.cast().unwrap();
            init.Initialize(&HSTRING::from(path), 0).unwrap();
            picture(&provider, size)
        };
        let stream = unsafe { SHCreateStreamOnFileEx(&HSTRING::from(path), STGM_READ.0, 0, false, None) };
        let by_stream = stream.ok().and_then(|s| ask_stream(&s, size));
        assert!(by_path == by_stream, "path and stream differ for {}", path.display());
        by_path
    }

    #[test]
    fn a_nameless_stream_is_recognised_by_its_content() {
        let heads: [(&[u8], Kind); 10] = [
            (&[0xC5, 0xD0, 0xD3, 0xC6, 30, 0], Kind::Preview(Format::Eps)),
            (&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1], Kind::Preview(Format::Mcad)),
            (&[1, 2, 3, 4, 0x14, 0, 6, 0, 8, 0, 9], Kind::Preview(Format::Mcad)),
            (b"PK\x03\x04\x14\0\x06\0\x08\0", Kind::Preview(Format::ThreeMf)),
            (b"3D Geometry File Format       70", Kind::Preview(Format::Rhino)),
            (b"solid part\nfacet", Kind::Preview(Format::Stl)),
            (b"ISO-10303-21;", Kind::Step),
            (b"<?xml version=\"1.0\"?>", Kind::Svg),
            (b"AutoCAD Binary DXF\r\n\x1a\0", Kind::Dxf),
            (b"  0\nSECTION\n", Kind::Dxf),
        ];
        for (head, kind) in heads {
            assert_eq!(kind_from_head(head), kind);
        }
        let dxf = b"0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n9\n21\n9\n0\nENDSEC\n0\nEOF\n";
        let (side, px) = ask_stream(&unsafe { SHCreateMemStream(Some(dxf)) }.unwrap(), 48).unwrap();
        assert!(side == 48 && px.iter().any(|p| *p != px[0]));
        assert!(ask_stream(&unsafe { SHCreateMemStream(Some(b"\0\x01 nothing")) }.unwrap(), 48).is_none());
    }

    #[test]
    fn meshes_go_from_file_to_bitmap_and_the_app_preview_wins() {
        let dir = std::env::temp_dir().join(format!("sketchor-dll-test-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("Sketchor/thumbs")).unwrap();
        // Never this PC's real preview cache or trace log.
        std::env::set_var("LOCALAPPDATA", &dir);
        let put = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            std::fs::write(&p, bytes).unwrap();
            p
        };
        // A horizontal plate: one face, seen from above.
        let stl = "solid p\nfacet\nouter loop\nvertex 0 0 0\nvertex 9 0 0\nvertex 9 9 0\nvertex 0 9 0\nendloop\nendfacet\nendsolid p\n";
        let path = put("Plate.STL", stl.as_bytes());
        let (side, px) = ask(&path, 96).unwrap();
        let stage = file_preview::image::STAGE;
        assert_eq!((side, px[0]), (96, stage));
        let lit = px[48 * 96 + 48];
        assert!(lit[0] > 150 && lit[2] >= lit[0], "{lit:?}");

        // Bytes no reader understands: Explorer keeps the icon.
        for name in ["a.stl", "a.3mf", "a.3dm", "a.step", "a.ipt", "a.eps", "a.svg"] {
            assert!(ask(&put(name, &[0x80; 700]), 64).is_none(), "{name}");
            assert!(ask(&put(name, b""), 64).is_none(), "{name}");
        }
        assert!(ask(&dir.join("missing.stl"), 64).is_none());

        // A 3dm without a saved picture shows what the app rendered for the same bytes; so does an STL.
        let rhino = put("part.3dm", b"3D Geometry File Format       70");
        assert!(ask(&rhino, 32).is_none());
        for p in [&rhino, &path] {
            let key = model::sha256_hex(&std::fs::read(p).unwrap());
            let out = std::fs::File::create(dir.join(format!("Sketchor/thumbs/{key}.png"))).unwrap();
            let mut e = png::Encoder::new(out, 32, 32);
            e.set_color(png::ColorType::Rgb);
            e.write_header().unwrap().write_image_data(&[10, 200, 30].repeat(32 * 32)).unwrap();
            assert_eq!(ask(p, 32).unwrap().1[500], [10, 200, 30]);
        }
        assert_eq!(DllCanUnloadNow(), S_OK);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
