//! File previews that need no geometry kernel and no OS API, so they are
//! tested on any platform and shared by the Windows Explorer thumbnailer
//! (`native/dxf-thumbnailer`) and the macOS Quick Look FFI
//! (`native/dxf-quicklook/ffi`).
//!
//! Every function takes a file nobody vetted, inside a process that belongs to
//! the desktop shell: sizes, counts and drawing work are bounded, and a file
//! that can't be read is `None` (the icon shows), never a panic.

pub mod eps;
pub mod image;
pub mod mcad;
pub mod raster;
pub mod rhino;
pub mod stl;
pub mod threemf;
mod zip;

pub use image::Preview;

/// Largest mesh file read whole, for drawing or for hashing.
pub const MAX_MESH_FILE: u64 = 256 * 1024 * 1024;

fn has_ext(path: &str, ext: &str) -> bool {
    path.to_ascii_lowercase().ends_with(ext)
}

pub fn is_stl(path: &str) -> bool {
    has_ext(path, ".stl")
}
pub fn is_3mf(path: &str) -> bool {
    has_ext(path, ".3mf")
}
pub fn is_3dm(path: &str) -> bool {
    has_ext(path, ".3dm")
}

/// The picture saved inside the file by the program that wrote it.
pub fn embedded(path: &str) -> Option<Preview> {
    if eps::is_eps(path) {
        eps::preview(path)
    } else if mcad::is_mcad(path) {
        mcad::preview(path)
    } else if is_3mf(path) {
        threemf::embedded(std::fs::File::open(path).ok()?)
    } else if is_3dm(path) {
        rhino::embedded(std::fs::File::open(path).ok()?)
    } else {
        None
    }
}

/// The mesh of an STL or 3MF, drawn like the app's own thumbnail.
pub fn rendered(path: &str, size: u32) -> Option<Preview> {
    if is_stl(path) {
        stl::Stl::parse(&read_bounded(path, MAX_MESH_FILE)?).and_then(|m| raster::render(&m, size))
    } else if is_3mf(path) {
        raster::render(&threemf::mesh(std::fs::File::open(path).ok()?)?, size)
    } else {
        None
    }
}

/// The whole file, or None when it is missing or larger than `max`.
pub fn read_bounded(path: &str, max: u64) -> Option<Vec<u8>> {
    use std::io::Read;
    let f = std::fs::File::open(path).ok()?;
    if f.metadata().ok()?.len() > max {
        return None;
    }
    let mut out = Vec::new();
    f.take(max).read_to_end(&mut out).ok()?;
    Some(out)
}
