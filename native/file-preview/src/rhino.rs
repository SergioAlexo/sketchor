//! Rhino `.3dm`: the preview picture Rhino saves in the properties table at the
//! head of the file. The geometry is not read (render meshes sit in compressed
//! openNURBS objects); without a picture the app's own preview is used.
//!
//! A 3dm is `3D Geometry File Format ` + an 8-character version, then chunks:
//! a 4-byte type, a length (4 bytes, 8 from archive version 50 on), the body.
//! Only chunk headers are read on the way to the picture.

use std::io::{Read, Seek, SeekFrom};

use crate::image::{find_dib, square, Preview, WHITE};

const MAGIC: &[u8] = b"3D Geometry File Format ";
/// Type bit: the "length" is a value and there is no body.
const SHORT: u32 = 0x8000_0000;
const PROPERTIES: u32 = 0x1000_0014;
const PREVIEW: u32 = 0x2000_8023;
const COMPRESSED_PREVIEW: u32 = 0x2000_8025;
const MAX_PICTURE: u64 = 64 * 1024 * 1024;
const MAX_SIDE: u32 = 4096;
const MAX_CHUNKS: usize = 256;

pub fn embedded<R: Read + Seek>(mut f: R) -> Option<Preview> {
    let mut head = [0u8; 32];
    f.read_exact(&mut head).ok()?;
    if !head.starts_with(MAGIC) {
        return None;
    }
    let version: u32 = std::str::from_utf8(&head[24..]).ok()?.trim().parse().ok()?;
    let wide = version >= 50;
    let end = f.seek(SeekFrom::End(0)).ok()?;
    let (at, len) = find(&mut f, wide, 32, end, &[PROPERTIES])?.1;
    let (kind, (at, len)) = find(&mut f, wide, at, at + len, &[PREVIEW, COMPRESSED_PREVIEW])?;
    if len > MAX_PICTURE {
        return None;
    }
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut body = Vec::new();
    f.take(len).read_to_end(&mut body).ok()?;
    let picture = find_dib(&if kind == PREVIEW { body } else { unpack(&body)? })?;
    (picture.0.max(picture.1) <= MAX_SIDE).then(|| square(picture, WHITE))
}

/// Body offset and length of the first chunk of one of the `wanted` types in `at..end`.
fn find<R: Read + Seek>(f: &mut R, wide: bool, mut at: u64, end: u64, wanted: &[u32]) -> Option<(u32, (u64, u64))> {
    for _ in 0..MAX_CHUNKS {
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut head = [0u8; 12];
        let size = if wide { 12 } else { 8 };
        f.read_exact(&mut head[..size]).ok()?;
        let kind = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
        let body = at + size as u64;
        let len = if kind & SHORT != 0 { 0 } else { u64::from_le_bytes(head[4..12].try_into().ok()?) };
        let next = body.checked_add(len).filter(|n| *n <= end)?;
        if wanted.contains(&kind) {
            return Some((kind, (body, len)));
        }
        at = next;
    }
    None
}

/// openNURBS writes the 40-byte bitmap header plain, then a small preamble
/// (size, checksum, method, chunk header) and the palette + pixels as one zlib
/// stream. The stream is found by trying each zlib header in the preamble.
fn unpack(b: &[u8]) -> Option<Vec<u8>> {
    let header = b.get(..40)?;
    let int = |o: usize| i32::from_le_bytes([header[o], header[o + 1], header[o + 2], header[o + 3]]).unsigned_abs() as u64;
    let bits = u16::from_le_bytes([header[14], header[15]]) as u64;
    let (w, h) = (int(4), int(8));
    if w == 0 || h == 0 || w > MAX_SIDE as u64 || h > MAX_SIDE as u64 || bits > 32 {
        return None;
    }
    let least = ((w * bits + 31) / 32 * 4 * h) as usize;
    (40..b.len().min(40 + 64)).find_map(|at| {
        let s = &b[at..];
        if s.len() < 2 || s[0] != 0x78 || u16::from_be_bytes([s[0], s[1]]) % 31 != 0 {
            return None;
        }
        let data = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(s, least + 4096).ok()?;
        (data.len() >= least).then(|| [header, &data].concat())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn chunk(kind: u32, body: &[u8], wide: bool) -> Vec<u8> {
        let mut b = kind.to_le_bytes().to_vec();
        let len = (body.len() as u64).to_le_bytes();
        b.extend(&len[..if wide { 8 } else { 4 }]);
        b.extend(body);
        b
    }

    /// 40x20, blue above red (bitmaps run bottom-up).
    fn bitmap() -> (Vec<u8>, Vec<u8>) {
        let mut h = vec![0u8; 40];
        (h[0], h[4], h[8], h[12], h[14]) = (40, 40, 20, 1, 24);
        let px = [[0, 0, 255].repeat(40 * 10), [255, 0, 0].repeat(40 * 10)].concat();
        (h, px)
    }

    fn file(version: u32, picture: Vec<u8>, kind: u32) -> Vec<u8> {
        let wide = version >= 50;
        let mut f = MAGIC.to_vec();
        f.extend(format!("{version:>8}").bytes());
        f.extend(chunk(1, b"comment\x1a", wide));
        let mut short = (SHORT | 0x2000_0026).to_le_bytes().to_vec();
        short.extend(&2_348_834_612u64.to_le_bytes()[..if wide { 8 } else { 4 }]);
        let table = [short, chunk(0x2000_8021, &[9; 30], wide), chunk(kind, &picture, wide)].concat();
        f.extend(chunk(PROPERTIES, &table, wide));
        f
    }

    fn compressed(wide: bool) -> Vec<u8> {
        let (h, px) = bitmap();
        let stream = chunk(0x4000_8000, &miniz_oxide::deflate::compress_to_vec_zlib(&px, 6), wide);
        [h, (px.len() as u32).to_le_bytes().to_vec(), vec![1, 2, 3, 4, 1], stream, vec![0; 4]].concat()
    }

    fn check(f: Vec<u8>) {
        let p = embedded(Cursor::new(f)).unwrap();
        assert_eq!(p.size, 40);
        let row = |y: usize| &p.rgba[y * 160..y * 160 + 3];
        assert_eq!((row(0), row(12), row(27), row(39)), (&[255u8; 3][..], &[0u8, 0, 255][..], &[255u8, 0, 0][..], &[255u8; 3][..]));
    }

    #[test]
    fn reads_the_saved_picture_in_old_and_new_archives() {
        for version in [4, 50, 80] {
            check(file(version, compressed(version >= 50), COMPRESSED_PREVIEW));
            let (h, px) = bitmap();
            check(file(version, [h, px].concat(), PREVIEW));
        }
    }

    #[test]
    fn damage_never_panics() {
        for version in [4, 70] {
            let whole = file(version, compressed(version >= 50), COMPRESSED_PREVIEW);
            for i in 0..whole.len() {
                let _ = embedded(Cursor::new(&whole[..i]));
                for v in [0, 0x7f, 0xff] {
                    let mut f = whole.clone();
                    f[i] = v;
                    let _ = embedded(Cursor::new(f));
                }
            }
        }
        assert!(embedded(Cursor::new(b"not a rhino file, but long enough to hold a header")).is_none());
    }
}
