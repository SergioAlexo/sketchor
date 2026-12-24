//! STL, binary and ASCII. The rules (which kind a file is, wrong triangle
//! counts, facet colours) mirror `packages/core/src/mesh/parse.ts`.

use crate::raster::{Mesh, Rgb, Tri, MAX_TRIANGLES, PART, UNCOLOURED};

pub enum Stl<'a> {
    /// The 50-byte facets, and Materialise Magics' default colour if its header is there.
    Binary { facets: &'a [u8], magics: Option<Rgb>, coloured: bool },
    Ascii(Vec<Tri>),
}

fn u16_at(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn has_word(head: &[u8], word: &[u8]) -> bool {
    head.windows(word.len()).any(|w| w.eq_ignore_ascii_case(word))
}

/// By size, else by content: plenty of binary files start with "solid".
fn is_binary(b: &[u8]) -> bool {
    if b.len() < 84 {
        return false;
    }
    let n = u32::from_le_bytes([b[80], b[81], b[82], b[83]]) as u64;
    if 84 + n * 50 == b.len() as u64 {
        return true;
    }
    let head = &b[..b.len().min(4096)];
    let solid = head.trim_ascii_start().get(..5).is_some_and(|w| w.eq_ignore_ascii_case(b"solid"));
    head.contains(&0) || !(solid && has_word(head, b"facet") && has_word(head, b"vertex"))
}

impl<'a> Stl<'a> {
    pub fn parse(b: &'a [u8]) -> Option<Stl<'a>> {
        if !is_binary(b) {
            return Some(Stl::Ascii(ascii(b)?));
        }
        let body = &b[84..];
        let stated = u32::from_le_bytes([b[80], b[81], b[82], b[83]]) as usize;
        let room = body.len() / 50;
        // Whole facets to the end: then it's the header count that is wrong (0 is common).
        let n = if body.len() % 50 == 0 { room } else { stated.min(room) };
        if n == 0 || n > MAX_TRIANGLES {
            return None;
        }
        let facets = &body[..n * 50];
        let magics = b[..80].windows(6).position(|w| w == b"COLOR=").filter(|at| at + 10 <= 80).map(|at| [b[at + 6], b[at + 7], b[at + 8]]);
        let coloured = magics.is_some() || facets.chunks_exact(50).any(|f| u16_at(f, 48) & 0x8000 != 0);
        Some(Stl::Binary { facets, magics, coloured })
    }
}

/// Every facet's corners. Tolerant: whatever isn't `vertex x y z` is skipped.
fn ascii(b: &[u8]) -> Option<Vec<Tri>> {
    let mut words = b.split(|c| c.is_ascii_whitespace()).filter(|w| !w.is_empty());
    let mut out: Vec<Tri> = Vec::new();
    let mut corners: Vec<[f32; 3]> = Vec::new();
    while let Some(w) = words.next() {
        if w.eq_ignore_ascii_case(b"vertex") {
            let mut v = [f32::NAN; 3];
            for c in &mut v {
                *c = words.next().and_then(|w| std::str::from_utf8(w).ok()).and_then(|w| w.parse().ok()).unwrap_or(f32::NAN);
            }
            corners.push(v);
            if corners.len() == 3 {
                if out.len() >= MAX_TRIANGLES {
                    return None;
                }
                out.push([corners[0], corners[1], corners[2]]);
                // A fourth corner fans from the first.
                corners.remove(1);
            }
        } else if w.eq_ignore_ascii_case(b"facet") || w.eq_ignore_ascii_case(b"endloop") {
            corners.clear();
        }
    }
    (!out.is_empty()).then_some(out)
}

/// Five bits to eight.
fn c5(v: u16) -> u8 {
    (((v & 31) as u32 * 255 + 15) / 31) as u8
}

impl Mesh for Stl<'_> {
    fn each(&self, f: &mut dyn FnMut(Tri, Rgb)) {
        match self {
            Stl::Ascii(t) => t.iter().for_each(|t| f(*t, PART)),
            Stl::Binary { facets, magics, coloured } => {
                for facet in facets.chunks_exact(50) {
                    let num = |k: usize| f32::from_le_bytes([facet[k], facet[k + 1], facet[k + 2], facet[k + 3]]);
                    let v = |o: usize| [num(o), num(o + 4), num(o + 8)];
                    let a = u16_at(facet, 48);
                    let own = a & 0x8000 != 0;
                    let colour = match magics {
                        // Magics: bit 15 set means "the header's colour", red in the low bits.
                        Some(d) if own => *d,
                        Some(_) => [c5(a), c5(a >> 5), c5(a >> 10)],
                        // VisCAM / SolidView: bit 15 set means "my colour", blue in the low bits.
                        None if own => [c5(a >> 10), c5(a >> 5), c5(a)],
                        None if *coloured => UNCOLOURED,
                        None => PART,
                    };
                    f([v(12), v(24), v(36)], colour);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::raster::{render, tests::cube};

    fn binary(header: &[u8], count: u32, attr: u16) -> Vec<u8> {
        let mut b = header.to_vec();
        b.resize(80, 0);
        b.extend(count.to_le_bytes());
        for t in cube(10.0, 10.0, 10.0) {
            b.extend([0u8; 12]);
            t.iter().flatten().for_each(|v| b.extend(v.to_le_bytes()));
            b.extend(attr.to_le_bytes());
        }
        b
    }

    fn text() -> String {
        let mut s = String::from("solid cube\n");
        for t in cube(10.0, 10.0, 10.0) {
            s += " facet normal 0 0 0\n  outer loop\n";
            for v in t {
                s += &format!("   vertex {} {:e} {}\n", v[0], v[1], v[2]);
            }
            s += "  endloop\n endfacet\n";
        }
        s + "endsolid cube\n"
    }

    fn colours(b: &[u8]) -> Vec<Rgb> {
        let mut out = Vec::new();
        Stl::parse(b).unwrap().each(&mut |_, c| out.push(c));
        out
    }

    #[test]
    fn ascii_and_binary_draw_the_same_picture() {
        let a = render(&Stl::parse(text().as_bytes()).unwrap(), 96).unwrap();
        // "solid" in a binary header, and a zero count, are both common.
        for (header, count) in [(&b"binary"[..], 12), (&b"solid part"[..], 12), (&b"solid part"[..], 0)] {
            let bytes = binary(header, count, 0);
            assert_eq!(render(&Stl::parse(&bytes).unwrap(), 96).unwrap().rgba, a.rgba);
        }
    }

    #[test]
    fn facet_colours_follow_both_conventions() {
        assert_eq!(colours(&binary(b"", 12, 0))[0], PART);
        assert_eq!(colours(&binary(b"", 12, 0x8000 | 31 << 10))[0], [255, 0, 0]);
        assert_eq!(colours(&binary(b"COLOR=\x01\x02\x03\xff", 12, 31))[0], [255, 0, 0]);
        assert_eq!(colours(&binary(b"COLOR=\x01\x02\x03\xff", 12, 0x8000))[0], [1, 2, 3]);
    }

    #[test]
    fn truncated_and_malformed_files_never_panic() {
        let (b, t) = (binary(b"x", 12, 0), text());
        for cut in 0..b.len() {
            if let Some(m) = Stl::parse(&b[..cut]) {
                m.each(&mut |_, _| {});
            }
        }
        for cut in (0..t.len()).step_by(3) {
            if let Some(m) = Stl::parse(&t.as_bytes()[..cut]) {
                let _ = render(&m, 16);
            }
        }
        assert!(Stl::parse(b"").is_none() && Stl::parse(b"solid nothing endsolid").is_none());
        // A count far past the file reads what is there.
        assert_eq!(colours(&binary(b"x", u32::MAX, 0)).len(), 12);
        let _ = Stl::parse(&[0xff; 500]).map(|m| render(&m, 32));
    }
}
