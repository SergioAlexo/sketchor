//! Thumbnails for Inventor (`.ipt`/`.iam`/`.idw`) and SolidWorks
//! (`.sldprt`/`.sldasm`/`.slddrw`) files: the preview picture the CAD program
//! saved inside the file. No geometry is read. Mirrors
//! `packages/core/src/mcad/preview.ts`, which the app uses for the same files.
//!
//! Two envelopes: an OLE2 compound file (Inventor, SolidWorks before 2015) and
//! SolidWorks 2015+'s own ZIP-like blocks with nibble-swapped entry names.

use std::io::Read;

use crate::eps::Preview;

const EXTENSIONS: [&str; 6] = [".ipt", ".iam", ".idw", ".sldprt", ".sldasm", ".slddrw"];
/// Largest SolidWorks block file read whole, and largest single stream.
const MAX_FILE: u64 = 256 * 1024 * 1024;
const MAX_STREAM: u64 = 32 * 1024 * 1024;
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 40_000_000;
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

pub fn is_mcad(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    EXTENSIONS.iter().any(|e| lower.ends_with(e))
}

/// The saved preview of the file at `path`, if it has a readable one.
pub fn preview(path: &str) -> Option<Preview> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic).ok()?;
    let streams = if magic == CFB_MAGIC {
        cfb_streams(path)?
    } else {
        if file.metadata().ok()?.len() > MAX_FILE {
            return None;
        }
        let mut bytes = magic.to_vec();
        file.read_to_end(&mut bytes).ok()?;
        block_streams(&bytes)
    };
    best_picture(&streams)
}

/// Where a preview can be: `PreviewPNG`/`Preview`, or an OLE property set.
fn is_candidate(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "preview" || n == "previewpng" || n.starts_with('\u{5}') || n.starts_with("summaryinformation")
}

fn cfb_streams(path: &str) -> Option<Vec<Vec<u8>>> {
    let mut comp = cfb::open(path).ok()?;
    let paths: Vec<std::path::PathBuf> = comp
        .walk()
        .filter(|e| e.is_stream() && e.len() <= MAX_STREAM && is_candidate(e.name()))
        .map(|e| e.path().to_path_buf())
        .take(64)
        .collect();
    let mut out = Vec::new();
    for p in paths {
        let mut buf = Vec::new();
        if let Ok(s) = comp.open_stream(&p) {
            if s.take(MAX_STREAM).read_to_end(&mut buf).is_ok() {
                out.push(buf);
            }
        }
    }
    Some(out)
}

/// SolidWorks 2015+ blocks: a ZIP local header with a substituted signature.
fn block_streams(b: &[u8]) -> Vec<Vec<u8>> {
    // version-needed 20, flags 6, method 8 - sits 4 bytes after the signature.
    const MARKER: [u8; 6] = [0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
    let le16 = |o: usize| u16::from_le_bytes([b[o], b[o + 1]]) as usize;
    let le32 = |o: usize| u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]) as usize;
    let mut out = Vec::new();
    let mut at = 4;
    while at + MARKER.len() <= b.len() && out.len() < 64 {
        if b[at..at + 6] != MARKER || at - 4 + 30 > b.len() {
            at += 1;
            continue;
        }
        let head = at - 4;
        let (packed, size, name_len) = (le32(head + 18), le32(head + 22), le16(head + 26));
        let data = head + 30 + name_len + le16(head + 28);
        if name_len == 0 || name_len > 512 || size as u64 > MAX_STREAM || data.saturating_add(packed) > b.len() {
            at += 1;
            continue;
        }
        let path: String = b[head + 30..head + 30 + name_len].iter().map(|c| c.rotate_left(4) as char).collect();
        if is_candidate(path.rsplit('/').next().unwrap_or("")) {
            if let Ok(d) = miniz_oxide::inflate::decompress_to_vec_with_limit(&b[data..data + packed], size) {
                out.push(d);
            }
        }
        at = (data + packed).max(at + 1);
    }
    out
}

/// The largest PNG among the streams, else the first bitmap.
fn best_picture(streams: &[Vec<u8>]) -> Option<Preview> {
    let mut png: Option<(u32, u32, Vec<u8>)> = None;
    let mut dib: Option<(u32, u32, Vec<u8>)> = None;
    for s in streams {
        match find_png(s) {
            Some(p) => {
                if png.as_ref().map_or(true, |b| p.0 as u64 * p.1 as u64 > b.0 as u64 * b.1 as u64) {
                    png = Some(p);
                }
            }
            None if dib.is_none() => dib = find_dib(s),
            None => {}
        }
    }
    png.or(dib).map(square)
}

fn square((w, h, rgba): (u32, u32, Vec<u8>)) -> Preview {
    let size = w.max(h);
    let mut out = vec![255u8; size as usize * size as usize * 4];
    let (ox, oy) = (((size - w) / 2) as usize, ((size - h) / 2) as usize);
    let row = w as usize * 4;
    for y in 0..h as usize {
        let dst = ((y + oy) * size as usize + ox) * 4;
        out[dst..dst + row].copy_from_slice(&rgba[y * row..(y + 1) * row]);
    }
    Preview { rgba: out, size }
}

fn fits(w: u32, h: u32) -> bool {
    w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE && w as u64 * h as u64 <= MAX_PIXELS
}

/// Composites one pixel on white, so a transparent background doesn't go black.
fn on_white(r: u8, g: u8, b: u8, a: u8) -> [u8; 4] {
    let mix = |c: u8| ((c as u32 * a as u32 + 255 * (255 - a as u32)) / 255) as u8;
    [mix(r), mix(g), mix(b), 255]
}

fn find_png(d: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let at = d.windows(8).position(|w| w == PNG_MAGIC)?;
    let mut decoder = png::Decoder::new(&d[at..]);
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let (w, h) = (reader.info().width, reader.info().height);
    if !fits(w, h) {
        return None;
    }
    let mut buf = vec![0u8; reader.output_buffer_size()];
    let info = reader.next_frame(&mut buf).ok()?;
    let channels = info.color_type.samples();
    let n = w as usize * h as usize;
    let rgba = buf
        .get(..n * channels)?
        .chunks_exact(channels)
        .flat_map(|p| match channels {
            1 => on_white(p[0], p[0], p[0], 255),
            2 => on_white(p[0], p[0], p[0], p[1]),
            3 => on_white(p[0], p[1], p[2], 255),
            _ => on_white(p[0], p[1], p[2], p[3]),
        })
        .collect();
    Some((w, h, rgba))
}

/// An uncompressed BITMAPINFOHEADER near the start of a stream.
fn find_dib(d: &[u8]) -> Option<(u32, u32, Vec<u8>)> {
    let le16 = |o: usize| u16::from_le_bytes([d[o], d[o + 1]]);
    let le32 = |o: usize| u32::from_le_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]);
    for at in 0..=d.len().checked_sub(40)?.min(512) {
        if le32(at) != 40 || le16(at + 12) != 1 || le32(at + 16) != 0 {
            continue;
        }
        let (w, signed_h) = (le32(at + 4) as i32, le32(at + 8) as i32);
        let (h, bits) = (signed_h.unsigned_abs(), le16(at + 14) as usize);
        if w <= 0 || !fits(w as u32, h) || ![1, 4, 8, 24, 32].contains(&bits) {
            continue;
        }
        let colours = if bits <= 8 {
            match le32(at + 32) as usize {
                0 => 1 << bits,
                n => n.min(256),
            }
        } else {
            0
        };
        let stride = (w as usize * bits + 31) / 32 * 4;
        let start = at + 40 + colours * 4;
        if start + stride * h as usize > d.len() {
            continue;
        }
        let palette = &d[at + 40..start];
        let mut rgba = Vec::with_capacity(w as usize * h as usize * 4);
        for y in 0..h as usize {
            // Positive height means bottom-up rows.
            let row_index = if signed_h > 0 { h as usize - 1 - y } else { y };
            let row = &d[start + row_index * stride..start + (row_index + 1) * stride];
            for x in 0..w as usize {
                let bgr = if bits >= 24 {
                    &row[x * bits / 8..x * bits / 8 + 3]
                } else {
                    let bit = x * bits;
                    let index = (row[bit / 8] as usize >> (8 - bits - bit % 8)) & ((1 << bits) - 1);
                    palette.get(index * 4..index * 4 + 3)?
                };
                rgba.extend_from_slice(&[bgr[2], bgr[1], bgr[0], 255]);
            }
        }
        return Some((w as u32, h, rgba));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2x1 24-bit bottom-up DIB: red, blue.
    fn dib() -> Vec<u8> {
        let mut d = vec![0u8; 40];
        d[0] = 40;
        d[4] = 2;
        d[8] = 1;
        d[12] = 1;
        d[14] = 24;
        d.extend_from_slice(&[0, 0, 255, 255, 0, 0, 0, 0]);
        d
    }

    #[test]
    fn reads_a_bitmap_after_a_property_header() {
        let mut s = vec![7u8; 52];
        s.extend(dib());
        let (w, h, rgba) = find_dib(&s).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(rgba, [255, 0, 0, 255, 0, 0, 255, 255]);
    }

    #[test]
    fn reads_a_png_from_a_solidworks_block() {
        let mut png_bytes = Vec::new();
        {
            let mut e = png::Encoder::new(&mut png_bytes, 1, 1);
            e.set_color(png::ColorType::Rgba);
            e.set_depth(png::BitDepth::Eight);
            e.write_header().unwrap().write_image_data(&[0, 0, 0, 0]).unwrap();
        }
        let packed = miniz_oxide::deflate::compress_to_vec(&png_bytes, 6);
        let name: Vec<u8> = b"PreviewPNG".iter().map(|c| c.rotate_left(4)).collect();
        let mut block = vec![1, 2, 3, 4, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00];
        block.extend_from_slice(&[0; 8]);
        block.extend_from_slice(&(packed.len() as u32).to_le_bytes());
        block.extend_from_slice(&(png_bytes.len() as u32).to_le_bytes());
        block.extend_from_slice(&(name.len() as u16).to_le_bytes());
        block.extend_from_slice(&[0, 0]);
        block.extend(name);
        block.extend(packed);
        let p = best_picture(&block_streams(&block)).unwrap();
        // Fully transparent comes out white.
        assert_eq!((p.size, p.rgba), (1, vec![255; 4]));
    }

    #[test]
    fn garbage_and_truncation_never_panic() {
        assert!(best_picture(&block_streams(b"junk")).is_none());
        assert!(find_dib(&[]).is_none() && find_png(&PNG_MAGIC).is_none());
        let d = dib();
        for cut in 0..d.len() {
            let _ = find_dib(&d[..cut]);
        }
    }
}
