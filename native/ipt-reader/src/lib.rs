//! Autodesk Inventor part (`.ipt`) bytes in, STEP text out, as a plain WebAssembly module. An assembly (`.iam`) holds
//! no geometry: it comes out as the list of its components, where each one is and which file it is.
//!
//! The reading and the writing are cadmpeg's (Apache-2.0); this file is only the doorway the
//! model worker calls through (`apps/web/src/model3d/iptReader.ts`). See README.md.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::io::Cursor;
use std::sync::Mutex;

use cadmpeg_codec_inventor::InventorCodec;
use cadmpeg_codec_step::StepCodec;
use cadmpeg_core::decode::{DecodeDemand, DecodeDepth};
use cadmpeg_ir::codec::write::{target::TargetRequest, EncodeInput, Encoder};
use cadmpeg_ir::ids::{BodyId, RegionId, ShellId};
use cadmpeg_ir::products::Storage;
use cadmpeg_ir::topology::BodyKind;
use cadmpeg_ir::{CadIr, Codec, DecodeOptions};

/// The last conversion: STEP text or an error message, and how many helper surfaces were left out.
static OUT: Mutex<(Vec<u8>, u32)> = Mutex::new((Vec::new(), 0));

/// Drops the surface bodies of a part that also has solids: Inventor keeps construction surfaces
/// in the same store as the solids and does not show them. A part made of surfaces only keeps them.
fn drop_helper_surfaces(ir: &mut CadIr) -> u32 {
    if !ir.geometry.bodies.iter().any(|b| b.kind == BodyKind::Solid) {
        return 0;
    }
    let gone: BTreeSet<BodyId> =
        ir.geometry.bodies.iter().filter(|b| b.kind == BodyKind::Sheet).map(|b| b.id.clone()).collect();
    if gone.is_empty() {
        return 0;
    }
    let regions = || ir.geometry.regions.iter().filter(|r| gone.contains(&r.body));
    let region_ids: BTreeSet<RegionId> = regions().map(|r| r.id.clone()).collect();
    let shells: BTreeSet<ShellId> = regions().flat_map(|r| r.stated_shells().cloned()).collect();
    ir.geometry.bodies.retain(|b| !gone.contains(&b.id));
    ir.geometry.regions.retain(|r| !region_ids.contains(&r.id));
    ir.geometry.shells.retain(|s| !shells.contains(&s.id));
    for definition in &mut ir.model.product_definitions {
        definition.bodies.retain(|b| !gone.contains(b));
        for instance in &mut definition.instance_bodies {
            instance.bodies.retain(|b| !gone.contains(b));
        }
    }
    gone.len() as u32
}

fn run(input: &[u8]) -> Result<(Vec<u8>, u32), String> {
    let options = DecodeOptions { demand: DecodeDemand::at(DecodeDepth::Geometry), ..DecodeOptions::default() };
    let decoded = InventorCodec.decode(&mut Cursor::new(input), &options).map_err(|e| e.to_string())?;
    let (mut ir, _, _) = decoded.into_parts();
    if ir.geometry.faces.is_empty() {
        return Err("no geometry".into());
    }
    let hidden = drop_helper_surfaces(&mut ir);
    let mut out = Vec::new();
    StepCodec::default()
        .plan(EncodeInput::new(&ir, None).with_target(TargetRequest::Explicit("step:ap214")))
        .map_err(|e| e.to_string())?
        .write_to(&mut out)
        .map_err(|e| e.to_string())?;
    Ok((out, hidden))
}

fn json_string(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

/// The components of an assembly as JSON: `[{"path", "name", "matrix", "hidden"}]`. `path` is the one Inventor saved,
/// on the computer that saved it; `matrix` is three rows of four, in millimetres, or null when it is not known.
/// Suppressed components are left out: Inventor does not load them.
fn placements(input: &[u8]) -> Result<Vec<u8>, String> {
    let options = DecodeOptions { demand: DecodeDemand::at(DecodeDepth::Geometry), ..DecodeOptions::default() };
    let decoded = InventorCodec.decode(&mut Cursor::new(input), &options).map_err(|e| e.to_string())?;
    let (ir, _, _) = decoded.into_parts();
    let paths: BTreeMap<_, _> = ir
        .model
        .product_definitions
        .iter()
        .filter_map(|d| match &d.storage {
            Storage::External(doc) => Some((&d.id, doc.path.as_ref().map(ToString::to_string).unwrap_or_default())),
            _ => None,
        })
        .collect();
    let mut out = String::from("[");
    for o in ir.model.occurrences.iter().filter(|o| o.suppressed != Some(true)) {
        let Some(path) = paths.get(&o.prototype) else { continue };
        if out.len() > 1 {
            out.push(',');
        }
        out.push_str("{\"path\":");
        json_string(&mut out, path);
        out.push_str(",\"name\":");
        json_string(&mut out, o.name.as_deref().unwrap_or(""));
        let _ = write!(out, ",\"hidden\":{},\"matrix\":", o.visible == Some(false));
        match o.transform {
            Some(t) => {
                let rows = t.rows();
                let numbers: Vec<String> = rows[..3].iter().flatten().map(|v| format!("{v:?}")).collect();
                let _ = write!(out, "[{}]", numbers.join(","));
            }
            None => out.push_str("null"),
        }
        out.push('}');
    }
    out.push(']');
    Ok(out.into_bytes())
}

/// A buffer for the input file; `convert` or `assembly` takes it back.
#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// Converts the file in the buffer. 0: the output is STEP text; 1: it is an error message.
///
/// # Safety
/// `ptr` and `len` must come from one `alloc(len)` call that `convert` has not taken yet.
#[no_mangle]
pub unsafe extern "C" fn convert(ptr: *mut u8, len: usize) -> i32 {
    let input = Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len));
    finish(run(&input))
}

/// Lists the components of the assembly in the buffer. 0: the output is JSON; 1: it is an error message.
///
/// # Safety
/// As for `convert`.
#[no_mangle]
pub unsafe extern "C" fn assembly(ptr: *mut u8, len: usize) -> i32 {
    let input = Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len));
    finish(placements(&input).map(|list| (list, 0)))
}

fn finish(result: Result<(Vec<u8>, u32), String>) -> i32 {
    let (code, out) = match result {
        Ok(done) => (0, done),
        Err(message) => (1, (message.into_bytes(), 0)),
    };
    *OUT.lock().unwrap() = out;
    code
}

#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    OUT.lock().unwrap().0.as_ptr()
}

#[no_mangle]
pub extern "C" fn out_len() -> usize {
    OUT.lock().unwrap().0.len()
}

/// How many helper surfaces the last conversion left out.
#[no_mangle]
pub extern "C" fn hidden_surfaces() -> u32 {
    OUT.lock().unwrap().1
}
