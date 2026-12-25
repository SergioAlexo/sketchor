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

use std::io::{Cursor, Read, Seek};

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

/// The kinds of file read here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Eps,
    /// Inventor and SolidWorks.
    Mcad,
    Stl,
    ThreeMf,
    Rhino,
}

impl Format {
    pub fn of(path: &str) -> Option<Format> {
        if eps::is_eps(path) {
            Some(Format::Eps)
        } else if mcad::is_mcad(path) {
            Some(Format::Mcad)
        } else if is_stl(path) {
            Some(Format::Stl)
        } else if is_3mf(path) {
            Some(Format::ThreeMf)
        } else if is_3dm(path) {
            Some(Format::Rhino)
        } else {
            None
        }
    }
}

/// The picture saved inside the file by the program that wrote it.
pub fn embedded(path: &str) -> Option<Preview> {
    embedded_in(Format::of(path)?, std::fs::File::open(path).ok()?)
}

/// `embedded` for a file that has no path, such as the stream Windows hands
/// a thumbnailer. Only the parts that lead to the picture are read.
pub fn embedded_in<R: Read + Seek>(format: Format, mut file: R) -> Option<Preview> {
    file.rewind().ok()?;
    match format {
        Format::Eps => eps::preview_in(file),
        Format::Mcad => mcad::preview_in(file),
        Format::ThreeMf => threemf::embedded(file),
        Format::Rhino => rhino::embedded(file),
        Format::Stl => None,
    }
}

/// The mesh of an STL or 3MF, drawn like the app's own thumbnail.
pub fn rendered(path: &str, size: u32) -> Option<Preview> {
    match Format::of(path)? {
        Format::Stl => rendered_from(Format::Stl, &read_bounded(path, MAX_MESH_FILE)?, size),
        Format::ThreeMf => raster::render(&threemf::mesh(std::fs::File::open(path).ok()?)?, size),
        _ => None,
    }
}

/// `rendered` for a file already in memory.
pub fn rendered_from(format: Format, bytes: &[u8], size: u32) -> Option<Preview> {
    match format {
        Format::Stl => stl::Stl::parse(bytes).and_then(|m| raster::render(&m, size)),
        Format::ThreeMf => raster::render(&threemf::mesh(Cursor::new(bytes))?, size),
        _ => None,
    }
}

/// The whole file, or None when it is missing or larger than `max`.
pub fn read_bounded(path: &str, max: u64) -> Option<Vec<u8>> {
    let f = std::fs::File::open(path).ok()?;
    if f.metadata().ok()?.len() > max {
        return None;
    }
    let mut out = Vec::new();
    f.take(max).read_to_end(&mut out).ok()?;
    Some(out)
}
