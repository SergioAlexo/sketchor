//! SV-07: the formats beyond DXF, for Quick Look. Everything that decides what
//! a preview looks like is the shared Rust the Windows thumbnailer uses, so a
//! Swift provider only has to put pixels (or lines) on its context. **Not called
//! from Swift yet**: see the README's "More formats".

use std::ffi::{c_char, CStr};
use std::panic::catch_unwind;
use std::ptr::null_mut;

use dxf_parse::{Pt, Shape};

use crate::{projection, DxfProjection};

/// A square opaque picture: `size * size * 4` bytes of RGBA, top row first.
#[repr(C)]
pub struct SketchorPicture {
    pub rgba: *mut u8,
    pub size: u32,
}

/// Wireframe lines at most, as in the Windows thumbnailer.
const MAX_LINES: usize = 300_000;

/// The preview of the EPS, AI, STL, 3MF, 3DM, Inventor or SolidWorks file at
/// `path`: the picture saved in it, else its mesh drawn at `size` pixels. Null
/// when there is none; free with `sketchor_picture_free`.
///
/// # Safety
/// `path` must be null or a NUL-terminated string.
#[no_mangle]
pub unsafe extern "C" fn sketchor_picture(path: *const c_char, size: u32) -> *mut SketchorPicture {
    if path.is_null() {
        return null_mut();
    }
    let Ok(path) = CStr::from_ptr(path).to_str() else { return null_mut() };
    let made = catch_unwind(|| file_preview::embedded(path).or_else(|| file_preview::rendered(path, size)));
    let Some(p) = made.ok().flatten() else { return null_mut() };
    let rgba = Box::into_raw(p.rgba.into_boxed_slice()) as *mut u8;
    Box::into_raw(Box::new(SketchorPicture { rgba, size: p.size }))
}

/// Frees a picture from `sketchor_picture`. Null is a no-op.
///
/// # Safety
/// `p` must be null or a pointer from `sketchor_picture` not freed before.
#[no_mangle]
pub unsafe extern "C" fn sketchor_picture_free(p: *mut SketchorPicture) {
    if p.is_null() {
        return;
    }
    let p = Box::from_raw(p);
    let len = p.size as usize * p.size as usize * 4;
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(p.rgba, len)));
}

/// `dxf_project` for a STEP file: its edges as an isometric wireframe. Null when
/// it has none. Part names may be Latin-1, so the text needn't be valid UTF-8.
///
/// # Safety
/// `text` must point to `len` readable bytes (or be null).
#[no_mangle]
pub unsafe extern "C" fn step_project(text: *const u8, len: usize, size: f64, pad: f64) -> *mut DxfProjection {
    if text.is_null() {
        return null_mut();
    }
    let bytes = std::slice::from_raw_parts(text, len);
    let lines = catch_unwind(|| step_wire::iso_wireframe(&String::from_utf8_lossy(bytes), MAX_LINES)).unwrap_or_default();
    if lines.is_empty() {
        return null_mut();
    }
    let shapes: Vec<Shape> = lines.iter().map(|l| Shape::Line(Pt { x: l.x1, y: l.y1 }, Pt { x: l.x2, y: l.y2 })).collect();
    projection(&shapes, size, pad)
}

#[cfg(test)]
mod tests {
    //! A wrong length or a double free here is a crash in Finder's preview
    //! process, and no Mac runs in this repo's tests: exercise the C ABI itself.
    use super::*;
    use crate::dxf_projection_free;
    use std::ffi::CString;

    unsafe fn picture(path: &std::path::Path) -> Option<(u32, Vec<u8>)> {
        let path = CString::new(path.to_str().unwrap()).unwrap();
        let p = sketchor_picture(path.as_ptr(), 64);
        let out = p.as_ref().map(|p| (p.size, std::slice::from_raw_parts(p.rgba, (p.size * p.size * 4) as usize).to_vec()));
        sketchor_picture_free(p);
        out
    }

    #[test]
    fn a_mesh_crosses_the_abi_and_garbage_is_null() {
        let dir = std::env::temp_dir().join(format!("sketchor-ql-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let stl = dir.join("a.stl");
        std::fs::write(&stl, "solid a facet outer loop vertex 0 0 0 vertex 9 0 0 vertex 9 9 0 endloop endfacet").unwrap();
        let bad = dir.join("b.3mf");
        std::fs::write(&bad, [7; 300]).unwrap();
        unsafe {
            let (size, rgba) = picture(&stl).unwrap();
            assert_eq!(size, 64);
            assert!(rgba.chunks(4).any(|p| p[0] > 150) && rgba.chunks(4).all(|p| p[3] == 255));
            assert!(picture(&bad).is_none() && picture(&dir.join("none.stl")).is_none() && picture(&dir.join("a.txt")).is_none());
            assert!(sketchor_picture(std::ptr::null(), 64).is_null());
            sketchor_picture_free(null_mut());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_step_edge_becomes_a_fitted_line() {
        let step = "ISO-10303-21;\nHEADER;\nFILE_NAME('\u{e9}','','','','','','');\nENDSEC;\nDATA;\n\
            #1=CARTESIAN_POINT('',(0.,0.,0.));\n#2=CARTESIAN_POINT('',(0.,0.,10.));\n#3=VERTEX_POINT('',#1);\n#4=VERTEX_POINT('',#2);\n\
            #5=DIRECTION('',(0.,0.,1.));\n#6=VECTOR('',#5,1.);\n#7=LINE('',#1,#6);\n#8=EDGE_CURVE('',#3,#4,#7,.T.);\n\
            #9=ORIENTED_EDGE('',*,*,#8,.T.);\n#10=EDGE_LOOP('',(#9));\n#11=FACE_BOUND('',#10,.T.);\n#12=ADVANCED_FACE('',(#11),$,.T.);\n\
            #13=CLOSED_SHELL('',(#12));\n#14=MANIFOLD_SOLID_BREP('',#13);\n#15=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#14),$);\nENDSEC;\nEND-ISO-10303-21;";
        unsafe {
            let p = step_project(step.as_ptr(), step.len(), 100.0, 10.0);
            let got = p.as_ref().expect("a wireframe");
            assert_eq!((got.n_lines, got.n_circles), (1, 0));
            let l = &*got.lines;
            assert!((l.x1 - l.x2).abs() < 1e-6 && ((l.y1 - l.y2).abs() - 80.0).abs() < 1e-6);
            dxf_projection_free(p);
            assert!(step_project(step.as_ptr(), 40, 100.0, 10.0).is_null());
        }
    }
}
