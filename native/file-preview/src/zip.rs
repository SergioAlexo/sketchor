//! Just enough ZIP for a 3MF, read by seeking: listing a 300 MB package and
//! taking its thumbnail costs a few kilobytes of reading.

use std::io::{Read, Seek, SeekFrom};

const MAX_ENTRIES: u64 = 10_000;
const MAX_DIRECTORY: u64 = 8 * 1024 * 1024;

struct Entry {
    /// Lowercase, no leading slash.
    name: String,
    method: u16,
    packed: u64,
    header: u64,
}

pub struct Zip<R> {
    file: R,
    entries: Vec<Entry>,
}

fn le(b: &[u8], at: usize, n: usize) -> Option<u64> {
    Some(b.get(at..at.checked_add(n)?)?.iter().rev().fold(0, |v, c| v << 8 | *c as u64))
}

fn read_at<R: Read + Seek>(f: &mut R, at: u64, len: u64) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut out = Vec::new();
    f.take(len).read_to_end(&mut out).ok()?;
    (out.len() as u64 == len).then_some(out)
}

pub fn normal(name: &str) -> String {
    name.trim_start_matches('/').replace('\\', "/").to_ascii_lowercase()
}

impl<R: Read + Seek> Zip<R> {
    pub fn open(mut file: R) -> Option<Zip<R>> {
        let size = file.seek(SeekFrom::End(0)).ok()?;
        let tail_len = size.min(22 + 65_535 + 20);
        let tail = read_at(&mut file, size - tail_len, tail_len)?;
        let end = (0..tail.len().checked_sub(21)?).rev().find(|i| tail[*i..].starts_with(b"PK\x05\x06"))?;
        let mut count = le(&tail, end + 10, 2)?;
        let mut dir_size = le(&tail, end + 12, 4)?;
        let mut dir_at = le(&tail, end + 16, 4)?;
        // ZIP64: lib3mf and others write it for small packages too.
        if let Some(loc) = end.checked_sub(20).filter(|i| tail[*i..].starts_with(b"PK\x06\x07")) {
            let rec = read_at(&mut file, le(&tail, loc + 8, 8)?, 56)?;
            if rec.starts_with(b"PK\x06\x06") {
                count = le(&rec, 32, 8)?;
                dir_size = le(&rec, 40, 8)?;
                dir_at = le(&rec, 48, 8)?;
            }
        }
        if count > MAX_ENTRIES || dir_size > MAX_DIRECTORY {
            return None;
        }
        let dir = read_at(&mut file, dir_at, dir_size)?;
        let (mut entries, mut at) = (Vec::new(), 0usize);
        for _ in 0..count {
            if !dir.get(at..)?.starts_with(b"PK\x01\x02") {
                break;
            }
            let (name_len, extra_len, note_len) = (le(&dir, at + 28, 2)? as usize, le(&dir, at + 30, 2)? as usize, le(&dir, at + 32, 2)? as usize);
            let name = String::from_utf8_lossy(dir.get(at + 46..at + 46 + name_len)?).into_owned();
            let extra = dir.get(at + 46 + name_len..at + 46 + name_len + extra_len)?;
            let (unpacked, mut packed, mut header) = (le(&dir, at + 24, 4)?, le(&dir, at + 20, 4)?, le(&dir, at + 42, 4)?);
            let mut x = 0;
            while let (Some(id), Some(len)) = (le(extra, x, 2), le(extra, x + 2, 2)) {
                if id == 1 {
                    // Holds only the fields that overflowed, in this order.
                    let mut o = x + 4 + if unpacked == u32::MAX as u64 { 8 } else { 0 };
                    for v in [&mut packed, &mut header] {
                        if *v == u32::MAX as u64 {
                            *v = le(extra, o, 8)?;
                            o += 8;
                        }
                    }
                }
                x += 4 + len as usize;
            }
            entries.push(Entry { name: normal(&name), method: le(&dir, at + 10, 2)? as u16, packed, header });
            at += 46 + name_len + extra_len + note_len;
        }
        Some(Zip { file, entries })
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().map(|e| e.name.as_str())
    }

    /// An entry's bytes; None past `limit` (a zip bomb costs its first `limit` bytes).
    pub fn read(&mut self, name: &str, limit: usize) -> Option<Vec<u8>> {
        let name = normal(name);
        let e = self.entries.iter().find(|e| e.name == name)?;
        if e.packed > limit as u64 {
            return None;
        }
        let local = read_at(&mut self.file, e.header, 30)?;
        if !local.starts_with(b"PK\x03\x04") {
            return None;
        }
        let data = e.header.checked_add(30 + le(&local, 26, 2)? + le(&local, 28, 2)?)?;
        let packed = read_at(&mut self.file, data, e.packed)?;
        match e.method {
            0 => Some(packed),
            8 => miniz_oxide::inflate::decompress_to_vec_with_limit(&packed, limit).ok(),
            _ => None,
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Cursor;

    pub fn pack(files: &[(&str, &[u8])], zip64: bool) -> Vec<u8> {
        let (mut out, mut dir) = (Vec::new(), Vec::new());
        for (i, (name, data)) in files.iter().enumerate() {
            let deflate = i % 2 == 0;
            let body = if deflate { miniz_oxide::deflate::compress_to_vec(data, 6) } else { data.to_vec() };
            let at = out.len() as u32;
            let common = |v: &mut Vec<u8>, extra: usize| {
                v.extend([20, 0, 0, 0, if deflate { 8 } else { 0 }, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
                v.extend(if zip64 { u32::MAX } else { body.len() as u32 }.to_le_bytes());
                v.extend(if zip64 { u32::MAX } else { data.len() as u32 }.to_le_bytes());
                v.extend((name.len() as u16).to_le_bytes());
                v.extend((extra as u16).to_le_bytes());
            };
            out.extend(b"PK\x03\x04");
            common(&mut out, 0);
            out.extend(name.as_bytes());
            out.extend(&body);
            dir.extend(b"PK\x01\x02\x14\x00");
            common(&mut dir, if zip64 { 28 } else { 0 });
            dir.extend([0; 10]);
            dir.extend(if zip64 { u32::MAX } else { at }.to_le_bytes());
            dir.extend(name.as_bytes());
            if zip64 {
                dir.extend([1, 0, 24, 0]);
                [data.len() as u64, body.len() as u64, at as u64].iter().for_each(|v| dir.extend(v.to_le_bytes()));
            }
        }
        let (at, count) = (out.len() as u64, files.len() as u64);
        out.extend(&dir);
        if zip64 {
            let rec = out.len() as u64;
            out.extend(b"PK\x06\x06");
            out.extend([0; 28]);
            [count, dir.len() as u64, at].iter().for_each(|v| out.extend(v.to_le_bytes()));
            out.extend(b"PK\x06\x07\x00\x00\x00\x00");
            out.extend(rec.to_le_bytes());
            out.extend([1, 0, 0, 0]);
        }
        out.extend(b"PK\x05\x06\x00\x00\x00\x00");
        out.extend(if zip64 { u16::MAX } else { count as u16 }.to_le_bytes().repeat(2));
        out.extend(if zip64 { u32::MAX } else { dir.len() as u32 }.to_le_bytes());
        out.extend(if zip64 { u32::MAX } else { at as u32 }.to_le_bytes());
        out.extend([0, 0]);
        out
    }

    #[test]
    fn reads_stored_deflated_and_zip64_entries_within_the_limit() {
        for zip64 in [false, true] {
            let z = pack(&[("A/One.txt", b"first"), ("two", &[7; 5000])], zip64);
            let mut z = Zip::open(Cursor::new(z)).unwrap();
            assert_eq!(z.names().collect::<Vec<_>>(), ["a/one.txt", "two"]);
            assert_eq!(z.read("/a/one.TXT", 100).unwrap(), b"first");
            assert_eq!(z.read("two", 5000).unwrap().len(), 5000);
            assert!(z.read("two", 4999).is_none() && z.read("a/one.txt", 4).is_none() && z.read("three", 9).is_none());
        }
    }

    #[test]
    fn damage_anywhere_never_panics() {
        for zip64 in [false, true] {
            let whole = pack(&[("a", b"first"), ("b", b"second")], zip64);
            for i in 0..whole.len() {
                for v in [0, 0xff] {
                    let mut z = whole.clone();
                    z[i] = v;
                    if let Some(mut z) = Zip::open(Cursor::new(z)) {
                        let _ = (z.read("a", 100), z.read("b", 100));
                    }
                }
                let _ = Zip::open(Cursor::new(&whole[..i]));
            }
        }
    }
}
