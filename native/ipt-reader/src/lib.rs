//! Autodesk Inventor part (`.ipt`) bytes in, STEP text out, as a plain WebAssembly module.
//!
//! The reading and the writing are cadmpeg's (Apache-2.0); this file is only the doorway the
//! model worker calls through (`apps/web/src/model3d/iptReader.ts`). See README.md.

use std::collections::BTreeSet;
use std::io::Cursor;
use std::sync::Mutex;

use cadmpeg_codec_inventor::InventorCodec;
use cadmpeg_codec_step::StepCodec;
use cadmpeg_core::decode::{DecodeDemand, DecodeDepth};
use cadmpeg_ir::codec::write::{target::TargetRequest, EncodeInput, Encoder};
use cadmpeg_ir::ids::{BodyId, RegionId, ShellId};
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

/// A buffer for the input file; `convert` takes it back.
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
    let (code, out) = match run(&input) {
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
