//! GDI rasteriser: fits the DXF shapes into a `size`x`size` 32-bpp bitmap
//! with a dark background and light strokes, returning an HBITMAP that
//! Explorer takes ownership of. Also turns an already-rendered RGBA image
//! (a sidecar model preview, see model.rs) into an HBITMAP at the requested
//! size.

use dxf_parse::{bounds, Shape};
use windows::Win32::Foundation::{COLORREF, HANDLE, HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::*;

/// How long one thumbnail may take end to end (parse + draw). Past it the
/// drawing is cut short rather than make Explorer wait: at thumbnail size a
/// drawing with millions of segments is saturated long before the last one.
pub const BUDGET: std::time::Duration = std::time::Duration::from_millis(1500);

fn rgb(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

/// Paints background + shapes onto a device context, fitting to `size`.
unsafe fn paint(dc: HDC, shapes: &[Shape], size: i32, deadline: Option<std::time::Instant>) {
    let bg = CreateSolidBrush(COLORREF(rgb(30, 31, 34)));
    let rect = RECT {
        left: 0,
        top: 0,
        right: size,
        bottom: size,
    };
    FillRect(dc, &rect, bg);
    let _ = DeleteObject(bg);

    let Some(b) = bounds(shapes) else { return };
    let pad = (size as f64 * 0.1).round();
    let w = (b.max_x - b.min_x).max(1e-6);
    let h = (b.max_y - b.min_y).max(1e-6);
    let scale = ((size as f64 - pad * 2.0) / w).min((size as f64 - pad * 2.0) / h);
    let off_x = (size as f64 - w * scale) / 2.0;
    let off_y = (size as f64 - h * scale) / 2.0;
    let sx = |x: f64| (off_x + (x - b.min_x) * scale).round() as i32;
    let sy = |y: f64| (off_y + (b.max_y - y) * scale).round() as i32; // Y down

    let pen = CreatePen(PS_SOLID, 1, COLORREF(rgb(199, 208, 220)));
    let old_pen = SelectObject(dc, pen);
    let old_brush = SelectObject(dc, GetStockObject(HOLLOW_BRUSH));

    // F-04: hatch regions first (so outlines draw over them): an even-odd tint, ~28% of the stroke colour over the background.
    let tint = CreateSolidBrush(COLORREF(rgb(77, 80, 87)));
    let null_pen = GetStockObject(NULL_PEN);
    SelectObject(dc, null_pen);
    SelectObject(dc, tint);
    SetPolyFillMode(dc, ALTERNATE);
    for s in shapes {
        if let Shape::Fill(rings) = s {
            let mut pts: Vec<POINT> = Vec::new();
            let mut counts: Vec<i32> = Vec::new();
            for r in rings {
                counts.push(r.len() as i32);
                pts.extend(r.iter().map(|p| POINT { x: sx(p.x), y: sy(p.y) }));
            }
            if !counts.is_empty() {
                let _ = PolyPolygon(dc, pts.as_ptr(), &counts);
            }
        }
    }
    SelectObject(dc, GetStockObject(HOLLOW_BRUSH));
    SelectObject(dc, pen);
    let _ = DeleteObject(tint);

    // `pen_at`: where GDI's current position is, so a chain of segments
    // (flattened arcs and polylines) costs one LineTo each, not two calls.
    let mut pen_at: Option<(i32, i32)> = None;
    for (i, s) in shapes.iter().enumerate() {
        if i % 8192 == 8191 && deadline.is_some_and(|d| std::time::Instant::now() >= d) {
            break;
        }
        match s {
            Shape::Fill(_) => {}
            Shape::Line(a, c) => {
                let (x0, y0, x1, y1) = (sx(a.x), sy(a.y), sx(c.x), sy(c.y));
                if (x0, y0) == (x1, y1) {
                    continue; // sub-pixel: LineTo would draw nothing
                }
                if pen_at != Some((x0, y0)) {
                    let _ = MoveToEx(dc, x0, y0, None);
                }
                let _ = LineTo(dc, x1, y1);
                pen_at = Some((x1, y1));
            }
            Shape::Circle(c, r) => {
                let rr = (r * scale).round() as i32;
                let (cx, cy) = (sx(c.x), sy(c.y));
                let _ = Ellipse(dc, cx - rr, cy - rr, cx + rr, cy + rr);
            }
        }
    }

    SelectObject(dc, old_pen);
    SelectObject(dc, old_brush);
    let _ = DeleteObject(pen);
}

fn dib_header(size: i32) -> BITMAPINFO {
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = size;
    bmi.bmiHeader.biHeight = -size; // negative => top-down
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB.0;
    bmi
}

/// GDI leaves the fourth byte of every pixel it draws at 0. The shell reads it
/// as alpha when the handler runs in its surrogate, `WTSAT_RGB` or not, and
/// the thumbnail comes out black.
unsafe fn make_opaque(bits: *mut core::ffi::c_void, size: i32) {
    let _ = GdiFlush();
    let pixels = std::slice::from_raw_parts_mut(bits as *mut u8, size as usize * size as usize * 4);
    pixels.chunks_exact_mut(4).for_each(|p| p[3] = 255);
}

pub fn render_thumbnail(shapes: &[Shape], size: u32) -> Result<HBITMAP, ()> {
    render_thumbnail_until(shapes, size, std::time::Instant::now() + BUDGET)
}

/// A `size`x`size` 32-bpp top-down DIB section, drawing stopped at `deadline`.
pub fn render_thumbnail_until(shapes: &[Shape], size: u32, deadline: std::time::Instant) -> Result<HBITMAP, ()> {
    let size = size as i32;
    let bmi = dib_header(size);
    unsafe {
        let screen_dc = GetDC(HWND::default());
        let dc = CreateCompatibleDC(screen_dc);
        ReleaseDC(HWND::default(), screen_dc);
        if dc.is_invalid() {
            return Err(());
        }
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let hbmp = match CreateDIBSection(dc, &bmi, DIB_RGB_COLORS, &mut bits, HANDLE::default(), 0) {
            Ok(b) => b,
            Err(_) => {
                let _ = DeleteDC(dc);
                return Err(());
            }
        };
        let old = SelectObject(dc, hbmp);
        paint(dc, shapes, size, Some(deadline));
        make_opaque(bits, size);
        SelectObject(dc, old);
        let _ = DeleteDC(dc);
        Ok(hbmp)
    }
}

/// Wraps an RGBA image (square, `src_size` px) in an HBITMAP of `size` px,
/// resampling with GDI's HALFTONE filter when the sizes differ — Explorer
/// asks for whatever its view needs (96, 256, …) and a nearest-neighbour
/// shrink of a wireframe looks broken.
pub fn bitmap_from_rgba(rgba: &[u8], src_size: u32, size: u32) -> Result<HBITMAP, ()> {
    let src = src_size as i32;
    let dst = size.max(1) as i32;
    if rgba.len() < (src_size * src_size * 4) as usize || src <= 0 {
        return Err(());
    }
    unsafe {
        let screen_dc = GetDC(HWND::default());
        let src_dc = CreateCompatibleDC(screen_dc);
        let dst_dc = CreateCompatibleDC(screen_dc);
        ReleaseDC(HWND::default(), screen_dc);
        if src_dc.is_invalid() || dst_dc.is_invalid() {
            return Err(());
        }
        let mut src_bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let src_bmi = dib_header(src);
        let src_bmp = CreateDIBSection(src_dc, &src_bmi, DIB_RGB_COLORS, &mut src_bits, HANDLE::default(), 0)
            .map_err(|_| ())?;
        {
            // RGBA -> BGRA, top-down (the header's negative height).
            let n = (src_size * src_size) as usize;
            let out = std::slice::from_raw_parts_mut(src_bits as *mut u8, n * 4);
            for i in 0..n {
                out[i * 4] = rgba[i * 4 + 2];
                out[i * 4 + 1] = rgba[i * 4 + 1];
                out[i * 4 + 2] = rgba[i * 4];
                out[i * 4 + 3] = 255;
            }
        }
        if src == dst {
            let _ = DeleteDC(src_dc);
            let _ = DeleteDC(dst_dc);
            return Ok(src_bmp);
        }
        let mut dst_bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dst_bmi = dib_header(dst);
        let dst_bmp = match CreateDIBSection(dst_dc, &dst_bmi, DIB_RGB_COLORS, &mut dst_bits, HANDLE::default(), 0) {
            Ok(b) => b,
            Err(_) => {
                let _ = DeleteObject(src_bmp);
                let _ = DeleteDC(src_dc);
                let _ = DeleteDC(dst_dc);
                return Err(());
            }
        };
        let old_src = SelectObject(src_dc, src_bmp);
        let old_dst = SelectObject(dst_dc, dst_bmp);
        SetStretchBltMode(dst_dc, HALFTONE);
        let _ = SetBrushOrgEx(dst_dc, 0, 0, None);
        let _ = StretchBlt(dst_dc, 0, 0, dst, dst, src_dc, 0, 0, src, src, SRCCOPY);
        make_opaque(dst_bits, dst);
        SelectObject(src_dc, old_src);
        SelectObject(dst_dc, old_dst);
        let _ = DeleteObject(src_bmp);
        let _ = DeleteDC(src_dc);
        let _ = DeleteDC(dst_dc);
        Ok(dst_bmp)
    }
}

/// Renders to an RGBA pixel buffer (row-major, top-down). Used by the
/// `render_sample` example to verify the rasteriser produces a correct
/// image without going through Explorer.
pub fn render_rgba(shapes: &[Shape], size: u32) -> Result<Vec<u8>, ()> {
    let s = size as i32;
    let bmi = dib_header(s);
    unsafe {
        let screen_dc = GetDC(HWND::default());
        let dc = CreateCompatibleDC(screen_dc);
        ReleaseDC(HWND::default(), screen_dc);
        if dc.is_invalid() {
            return Err(());
        }
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let hbmp = CreateDIBSection(dc, &bmi, DIB_RGB_COLORS, &mut bits, HANDLE::default(), 0)
            .map_err(|_| ())?;
        let old = SelectObject(dc, hbmp);
        paint(dc, shapes, s, None);
        let _ = GdiFlush();

        let count = (size * size) as usize;
        let src = std::slice::from_raw_parts(bits as *const u8, count * 4);
        let mut out = vec![0u8; count * 4];
        for i in 0..count {
            // DIB is BGRA (A unused) -> RGBA opaque.
            out[i * 4] = src[i * 4 + 2];
            out[i * 4 + 1] = src[i * 4 + 1];
            out[i * 4 + 2] = src[i * 4];
            out[i * 4 + 3] = 255;
        }

        SelectObject(dc, old);
        let _ = DeleteObject(hbmp);
        let _ = DeleteDC(dc);
        Ok(out)
    }
}
