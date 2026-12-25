//! Saved pictures: PNG and Windows bitmaps, padded to a square.

/// RGBA8, square (`size` x `size`), opaque, rows top to bottom.
#[derive(Debug)]
pub struct Preview {
    pub rgba: Vec<u8>,
    pub size: u32,
}

/// Width, height, RGBA.
pub type Picture = (u32, u32, Vec<u8>);

pub const WHITE: [u8; 3] = [255; 3];
/// The 3D stage (`DEFAULT_DARK.model3d.bg` in packages/core/src/theme.ts).
pub const STAGE: [u8; 3] = [0x17, 0x18, 0x1c];
pub const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const MAX_SIDE: u32 = 8192;
const MAX_PIXELS: u64 = 40_000_000;

/// Centres a picture on a square sheet of colour `bg`.
pub fn square((w, h, rgba): Picture, bg: [u8; 3]) -> Preview {
    let size = w.max(h);
    let mut out = [bg[0], bg[1], bg[2], 255].repeat(size as usize * size as usize);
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

/// Composites one pixel on `bg`, so a transparent background doesn't go black.
fn over(p: [u8; 4], bg: [u8; 3]) -> [u8; 4] {
    let a = p[3] as u32;
    let mix = |c: u8, b: u8| ((c as u32 * a + b as u32 * (255 - a)) / 255) as u8;
    [mix(p[0], bg[0]), mix(p[1], bg[1]), mix(p[2], bg[2]), 255]
}

/// The first PNG in `d`, composited on `bg`.
pub fn find_png(d: &[u8], bg: [u8; 3]) -> Option<Picture> {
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
            1 => over([p[0], p[0], p[0], 255], bg),
            2 => over([p[0], p[0], p[0], p[1]], bg),
            3 => over([p[0], p[1], p[2], 255], bg),
            _ => over([p[0], p[1], p[2], p[3]], bg),
        })
        .collect();
    Some((w, h, rgba))
}

/// An uncompressed BITMAPINFOHEADER near the start of a stream.
pub fn find_dib(d: &[u8]) -> Option<Picture> {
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
