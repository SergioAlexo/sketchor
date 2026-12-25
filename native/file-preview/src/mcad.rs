//! Thumbnails for Inventor (`.ipt`/`.iam`/`.idw`) and SolidWorks
//! (`.sldprt`/`.sldasm`/`.slddrw`) files: the preview picture the CAD program
//! saved inside the file. No geometry is read. Mirrors
//! `packages/core/src/mcad/preview.ts`, which the app uses for the same files.
//!
//! Two envelopes: an OLE2 compound file (Inventor, SolidWorks before 2015) and
//! SolidWorks 2015+'s own ZIP-like blocks with nibble-swapped entry names.

use std::io::{Read, Seek, SeekFrom};

use crate::image::{find_dib, find_png, square, Preview, WHITE};

const EXTENSIONS: [&str; 6] = [".ipt", ".iam", ".idw", ".sldprt", ".sldasm", ".slddrw"];
/// Largest SolidWorks block file read whole, and largest single stream.
const MAX_FILE: u64 = 256 * 1024 * 1024;
const MAX_STREAM: u64 = 32 * 1024 * 1024;
const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

pub fn is_mcad(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    EXTENSIONS.iter().any(|e| lower.ends_with(e))
}

/// The saved preview of a file, read from its start, if it has a readable one.
pub fn preview_in<R: Read + Seek>(mut file: R) -> Option<Preview> {
    let mut magic = [0u8; 8];
    file.read_exact(&mut magic).ok()?;
    let streams = if magic == CFB_MAGIC {
        file.rewind().ok()?;
        cfb_streams(file)?
    } else {
        if file.seek(SeekFrom::End(0)).ok()? > MAX_FILE {
            return None;
        }
        file.rewind().ok()?;
        let mut bytes = Vec::new();
        file.take(MAX_FILE).read_to_end(&mut bytes).ok()?;
        block_streams(&bytes)
    };
    best_picture(&streams)
}

/// Where a preview can be: `PreviewPNG`/`Preview`, or an OLE property set.
fn is_candidate(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n == "preview" || n == "previewpng" || n.starts_with('\u{5}') || n.starts_with("summaryinformation")
}

fn cfb_streams<R: Read + Seek>(file: R) -> Option<Vec<Vec<u8>>> {
    let mut comp = cfb::CompoundFile::open(file).ok()?;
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
        match find_png(s, WHITE) {
            Some(p) => {
                if png.as_ref().map_or(true, |b| p.0 as u64 * p.1 as u64 > b.0 as u64 * b.1 as u64) {
                    png = Some(p);
                }
            }
            None if dib.is_none() => dib = find_dib(s),
            None => {}
        }
    }
    png.or(dib).map(|p| square(p, WHITE))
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
        assert!(find_dib(&[]).is_none() && find_png(&crate::image::PNG_MAGIC, WHITE).is_none());
        let d = dib();
        for cut in 0..d.len() {
            let _ = find_dib(&d[..cut]);
        }
    }
}
