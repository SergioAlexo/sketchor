//! Binary DXF -> ASCII DXF text, so `parse` (which is record-based) reads
//! both forms. Mirrors `packages/core/src/dxfBinary.ts`, plus the 2-byte
//! group codes that AutoCAD writes from R13 on.
//!
//! Layout: the 22-byte sentinel `AutoCAD Binary DXF\r\n\x1a\0`, then groups
//! of `code` + typed value. R12 and earlier write the code as 1 byte (255 =
//! a 2-byte little-endian code follows); R13+ always write 2 bytes. The first
//! group is always `0 SECTION`, which tells the two apart. The value's type
//! comes from the code: null-terminated string, int16, int32, int64, double,
//! 1-byte boolean, or a 1-byte-length-prefixed binary chunk (310-319, 1004).
//!
//! Truncated or garbled input stops the scan and returns what was read; the
//! cursor always advances, so it terminates on any input.

pub const SENTINEL: &[u8] = b"AutoCAD Binary DXF";
const HEADER_LEN: usize = 22;

pub fn is_binary_dxf(bytes: &[u8]) -> bool {
    bytes.len() >= HEADER_LEN && bytes.starts_with(SENTINEL)
}

#[derive(Clone, Copy)]
enum Kind {
    Str,
    I16,
    I32,
    I64,
    F64,
    Bool,
    Bin,
}

fn kind_of(code: i32) -> Kind {
    match code {
        10..=59 | 110..=149 | 210..=239 | 460..=469 | 1010..=1059 => Kind::F64,
        60..=79 | 170..=179 | 270..=289 | 370..=389 | 400..=409 | 1060..=1070 => Kind::I16,
        90..=99 | 420..=429 | 440..=459 | 1071 => Kind::I32,
        160..=169 => Kind::I64,
        290..=299 => Kind::Bool,
        310..=319 | 1004 => Kind::Bin,
        _ => Kind::Str,
    }
}

fn decode_string(b: &[u8]) -> String {
    match std::str::from_utf8(b) {
        Ok(s) => s.to_string(),
        // Pre-2007 files are in the drawing's code page; Latin-1 keeps every
        // byte as one char, which is all the geometry parser needs.
        Err(_) => b.iter().map(|&c| c as char).collect(),
    }
}

/// Binary DXF bytes -> ASCII DXF text (`code` and `value` on alternate lines).
pub fn to_text(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    if !is_binary_dxf(bytes) {
        return out;
    }
    // R13+: `00 00 'S'`; R12: `00 'S'`.
    let two_byte_codes = bytes.len() > HEADER_LEN + 2 && bytes[HEADER_LEN] == 0 && bytes[HEADER_LEN + 1] == 0;
    let n = bytes.len();
    let mut i = HEADER_LEN;
    let le16 = |i: usize| i16::from_le_bytes([bytes[i], bytes[i + 1]]);
    while i < n {
        let code: i32 = if two_byte_codes {
            if i + 2 > n {
                break;
            }
            let c = le16(i) as i32;
            i += 2;
            c
        } else {
            let c = bytes[i];
            i += 1;
            if c == 255 {
                if i + 2 > n {
                    break;
                }
                let c = le16(i) as i32;
                i += 2;
                c
            } else {
                c as i32
            }
        };
        let value = match kind_of(code) {
            Kind::Str => {
                let end = bytes[i..].iter().position(|&b| b == 0).map(|p| i + p).unwrap_or(n);
                let s = decode_string(&bytes[i..end]);
                i = end + 1;
                s
            }
            Kind::I16 => {
                if i + 2 > n {
                    break;
                }
                let v = le16(i);
                i += 2;
                v.to_string()
            }
            Kind::I32 => {
                if i + 4 > n {
                    break;
                }
                let v = i32::from_le_bytes(bytes[i..i + 4].try_into().unwrap());
                i += 4;
                v.to_string()
            }
            Kind::I64 => {
                if i + 8 > n {
                    break;
                }
                let v = i64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
                i += 8;
                v.to_string()
            }
            Kind::F64 => {
                if i + 8 > n {
                    break;
                }
                let v = f64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
                i += 8;
                // Non-finite values would poison bounds; the parser treats an
                // unparsable number as missing.
                if v.is_finite() { v.to_string() } else { String::new() }
            }
            Kind::Bool => {
                if i + 1 > n {
                    break;
                }
                let v = bytes[i];
                i += 1;
                v.to_string()
            }
            Kind::Bin => {
                if i + 1 > n {
                    break;
                }
                let len = bytes[i] as usize;
                i += 1;
                let end = (i + len).min(n);
                let mut hex = String::with_capacity(len * 2);
                for b in &bytes[i..end] {
                    hex.push_str(&format!("{b:02X}"));
                }
                i += len;
                hex
            }
        };
        // A value can't contain a newline in ASCII DXF; one here would
        // desynchronise the code/value pairing.
        out.push_str(&code.to_string());
        out.push('\n');
        out.push_str(&value.replace(['\r', '\n'], " "));
        out.push('\n');
    }
    out
}
