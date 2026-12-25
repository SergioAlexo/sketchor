//! Minimal ASCII DXF parsing + shape model, mirroring the TypeScript
//! parser in `@sketchor/core`. Arcs and polylines are approximated with
//! line segments. Kept dependency-free so it is easy to audit.
//!
//! Shared by the Windows Explorer thumbnailer (`dxf-thumbnailer`, which
//! rasterises the shapes with GDI) and the macOS Quick Look extension
//! (`dxf-quicklook`, which draws them with Core Graphics). Both consume the
//! same `parse` + `project` here so previews agree across platforms.
//!
//! F-04: static blocks are evaluated (INSERT: translate/rotate/scale, arrays,
//! nesting), a DIMENSION is drawn from its anonymous `*D` block, and a HATCH
//! becomes a faint even-odd tint plus its outline. The TypeScript side
//! (`dxfToSvg`) does the same; `tests/parity.dxf` pins both to one set of
//! bounds.

use std::collections::HashMap;

pub mod binary;

#[derive(Clone, Copy)]
pub struct Pt {
    pub x: f64,
    pub y: f64,
}

pub enum Shape {
    Line(Pt, Pt),
    Circle(Pt, f64),
    /// A hatch region: rings filled even-odd with a faint tint. The outline is
    /// also emitted as `Line`s, so a consumer that ignores `Fill` (the macOS
    /// Quick Look FFI) still shows the boundary.
    Fill(Vec<Vec<Pt>>),
}

struct Raw {
    kind: String,
    pairs: Vec<(i32, String)>,
}

/// A BLOCK definition: its base point and the records between BLOCK and ENDBLK.
struct Block {
    base: Pt,
    raws: Vec<Raw>,
}

const MAX_DEPTH: usize = 8;
/// Stops a hostile INSERT array / nesting from exhausting memory.
const MAX_SHAPES: usize = 2_000_000;

fn tokenize(text: &str) -> Vec<(i32, String)> {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 1 < lines.len() {
        if let Ok(code) = lines[i].trim().parse::<i32>() {
            out.push((code, lines[i + 1].to_string()));
        }
        i += 2;
    }
    out
}

/// Splits the file into ENTITIES records and the BLOCKS section's definitions.
fn collect(pairs: &[(i32, String)]) -> (Vec<Raw>, HashMap<String, Block>) {
    let mut entities = Vec::new();
    let mut block_raws = Vec::new();
    let mut section = "";
    let mut current: Option<Raw> = None;

    fn flush(current: &mut Option<Raw>, section: &str, e: &mut Vec<Raw>, b: &mut Vec<Raw>) {
        if let Some(c) = current.take() {
            match section {
                "ENTITIES" => e.push(c),
                "BLOCKS" => b.push(c),
                _ => {}
            }
        }
    }

    let mut i = 0;
    while i < pairs.len() {
        let (code, value) = &pairs[i];
        let v = value.trim();
        if *code == 0 && v == "SECTION" {
            flush(&mut current, section, &mut entities, &mut block_raws);
            let name = pairs.get(i + 1).map(|p| p.1.trim()).unwrap_or("");
            section = match name {
                "ENTITIES" => "ENTITIES",
                "BLOCKS" => "BLOCKS",
                _ => "",
            };
            i += 2; // the section's own name pair
            continue;
        } else if *code == 0 && v == "ENDSEC" {
            flush(&mut current, section, &mut entities, &mut block_raws);
            section = "";
        } else if section == "ENTITIES" || section == "BLOCKS" {
            if *code == 0 {
                flush(&mut current, section, &mut entities, &mut block_raws);
                current = Some(Raw {
                    kind: v.to_uppercase(),
                    pairs: Vec::new(),
                });
            } else if let Some(c) = current.as_mut() {
                c.pairs.push((*code, value.clone()));
            }
        }
        i += 1;
    }
    flush(&mut current, section, &mut entities, &mut block_raws);

    let mut blocks: HashMap<String, Block> = HashMap::new();
    let mut open: Option<(String, Block)> = None;
    for r in block_raws {
        match r.kind.as_str() {
            "BLOCK" => {
                let name = r
                    .pairs
                    .iter()
                    .find(|(c, _)| *c == 2)
                    .map(|(_, v)| v.trim().to_uppercase())
                    .unwrap_or_default();
                let base = Pt {
                    x: num(&r, 10, 0.0),
                    y: num(&r, 20, 0.0),
                };
                open = Some((name, Block { base, raws: Vec::new() }));
            }
            "ENDBLK" => {
                if let Some((n, b)) = open.take() {
                    blocks.entry(n).or_insert(b);
                }
            }
            _ => {
                if let Some((_, b)) = open.as_mut() {
                    b.raws.push(r);
                }
            }
        }
    }
    (entities, blocks)
}

fn num(raw: &Raw, code: i32, fallback: f64) -> f64 {
    raw.pairs
        .iter()
        .find(|(c, _)| *c == code)
        .and_then(|(_, v)| v.trim().parse::<f64>().ok())
        .unwrap_or(fallback)
}

fn nums(raw: &Raw, code: i32) -> Vec<f64> {
    raw.pairs
        .iter()
        .filter(|(c, _)| *c == code)
        .filter_map(|(_, v)| v.trim().parse::<f64>().ok())
        .collect()
}

fn arc_to_lines(cx: f64, cy: f64, r: f64, a0deg: f64, a1deg: f64, out: &mut Vec<Shape>) {
    let a0 = a0deg.to_radians();
    let mut sweep = (a1deg - a0deg).rem_euclid(360.0);
    if sweep == 0.0 {
        sweep = 360.0;
    }
    let steps = ((sweep / 6.0).ceil() as i32).clamp(2, 64);
    let mut prev = Pt {
        x: cx + r * a0.cos(),
        y: cy + r * a0.sin(),
    };
    for i in 1..=steps {
        let a = a0 + sweep.to_radians() * (i as f64 / steps as f64);
        let p = Pt {
            x: cx + r * a.cos(),
            y: cy + r * a.sin(),
        };
        out.push(Shape::Line(prev, p));
        prev = p;
    }
}

/// Rotate, scale (about the block base) and translate a block's shapes to an insertion point.
fn place(shapes: &[Shape], base: Pt, at: Pt, sx: f64, sy: f64, rot: f64, out: &mut Vec<Shape>) {
    let (c, s) = (rot.cos(), rot.sin());
    let m = |p: &Pt| {
        let (x, y) = ((p.x - base.x) * sx, (p.y - base.y) * sy);
        Pt {
            x: at.x + x * c - y * s,
            y: at.y + x * s + y * c,
        }
    };
    for sh in shapes {
        out.push(match sh {
            Shape::Line(a, b) => Shape::Line(m(a), m(b)),
            // Under non-uniform scale a circle is an ellipse; the geometric-mean radius is close enough for a thumbnail.
            Shape::Circle(ctr, r) => Shape::Circle(m(ctr), r * (sx * sy).abs().sqrt()),
            Shape::Fill(rings) => Shape::Fill(rings.iter().map(|r| r.iter().map(m).collect()).collect()),
        });
    }
}

/// Samples a (rational) B-spline with de Boor's algorithm. Empty when the data is inconsistent.
fn bspline_points(degree: usize, knots: &[f64], ctrl: &[Pt], weights: &[f64]) -> Vec<Pt> {
    let n = ctrl.len();
    if degree < 1 || n < degree + 1 || knots.len() != n + degree + 1 {
        return Vec::new();
    }
    let (t0, t1) = (knots[degree], knots[n]);
    if !(t1 > t0) {
        return Vec::new();
    }
    let w = |i: usize| weights.get(i).copied().filter(|v| *v != 0.0).unwrap_or(1.0);
    let samples = (n * 8).clamp(32, 800);
    let mut out = Vec::with_capacity(samples + 1);
    for s in 0..=samples {
        let t = if s == samples { t1 } else { t0 + (t1 - t0) * (s as f64 / samples as f64) };
        // Span k with knots[k] <= t < knots[k+1], within [degree, n-1].
        let mut k = degree;
        while k + 1 < n && t >= knots[k + 1] {
            k += 1;
        }
        let mut d: Vec<(f64, f64, f64)> = (0..=degree)
            .map(|j| {
                let i = k - degree + j;
                (ctrl[i].x * w(i), ctrl[i].y * w(i), w(i))
            })
            .collect();
        for r in 1..=degree {
            for j in (r..=degree).rev() {
                let i = k - degree + j;
                let den = knots[i + degree - r + 1] - knots[i];
                let a = if den.abs() < 1e-12 { 0.0 } else { (t - knots[i]) / den };
                d[j] = (
                    (1.0 - a) * d[j - 1].0 + a * d[j].0,
                    (1.0 - a) * d[j - 1].1 + a * d[j].1,
                    (1.0 - a) * d[j - 1].2 + a * d[j].2,
                );
            }
        }
        let h = d[degree];
        if h.2.abs() > 1e-12 && h.0.is_finite() && h.1.is_finite() {
            out.push(Pt { x: h.0 / h.2, y: h.1 / h.2 });
        }
    }
    out
}

/// A B-spline from a group-pair slice: knots are every `knot_code`, control points the 10/20 pairs, weights `weight_code`.
fn spline_from_pairs(seg: &[(i32, String)], degree: usize, knot_code: i32, weight_code: i32) -> Vec<Pt> {
    let val = |c: i32| -> Vec<f64> { seg.iter().filter(|(k, _)| *k == c).filter_map(|(_, v)| v.trim().parse().ok()).collect() };
    let knots = val(knot_code);
    let (xs, ys) = (val(10), val(20));
    let ctrl: Vec<Pt> = (0..xs.len().min(ys.len())).map(|i| Pt { x: xs[i], y: ys[i] }).collect();
    bspline_points(degree, &knots, &ctrl, &val(weight_code))
}

/// A polyline as connected `Line`s.
fn polyline_lines(pts: &[Pt], closed: bool, out: &mut Vec<Shape>) {
    for i in 0..pts.len().saturating_sub(1) {
        out.push(Shape::Line(pts[i], pts[i + 1]));
    }
    if closed && pts.len() > 2 {
        out.push(Shape::Line(pts[pts.len() - 1], pts[0]));
    }
}

/// Elliptical arc points (angles in radians, as the DXF parameter; ccw sweep from `a0` to `a1`).
fn ellipse_points(c: Pt, major: Pt, ratio: f64, a0: f64, a1: f64) -> Vec<Pt> {
    let mut sweep = (a1 - a0).rem_euclid(std::f64::consts::TAU);
    if sweep < 1e-9 {
        sweep = std::f64::consts::TAU;
    }
    let steps = ((sweep / 0.1).ceil() as usize).clamp(8, 128);
    let minor = Pt { x: -major.y * ratio, y: major.x * ratio };
    (0..=steps)
        .map(|k| {
            let t = a0 + sweep * (k as f64 / steps as f64);
            Pt { x: c.x + major.x * t.cos() + minor.x * t.sin(), y: c.y + major.y * t.cos() + minor.y * t.sin() }
        })
        .collect()
}

/// HATCH boundary loops (polyline paths and line/arc edge paths) as rings.
/// A loop with an unreadable edge is dropped.
fn hatch_rings(raw: &Raw) -> Vec<Vec<Pt>> {
    let p = &raw.pairs;
    let n = |i: usize| p[i].1.trim().parse::<f64>().unwrap_or(0.0);
    let end = p.iter().position(|(c, _)| *c == 75 || *c == 98).unwrap_or(p.len());
    let mut i = p.iter().position(|(c, _)| *c == 91).map(|k| k + 1).unwrap_or(end);
    let mut rings = Vec::new();
    while i < end {
        if p[i].0 != 92 {
            i += 1;
            continue;
        }
        let flags = n(i) as i64;
        i += 1;
        let mut ring: Vec<Pt> = Vec::new();
        while i < end && p[i].0 != 93 {
            i += 1;
        }
        let count = if i < end { n(i).max(0.0) as usize } else { 0 };
        i += 1;
        if flags & 2 != 0 {
            // Polyline path: 10/20 (+42 bulge) per vertex; bulges are drawn straight.
            let (mut x, mut have_x) = (0.0, false);
            let mut taken = 0;
            while i < end && taken < count.min(1_000_000) {
                match p[i].0 {
                    10 => {
                        x = n(i);
                        have_x = true;
                    }
                    20 if have_x => {
                        ring.push(Pt { x, y: n(i) });
                        have_x = false;
                        taken += 1;
                    }
                    _ => {}
                }
                i += 1;
            }
        } else {
            // Edge path: per edge a 72 type (1 line, 2 arc, 3 ellipse, 4 spline).
            let mut ok = true;
            for _ in 0..count.min(100_000) {
                while i < end && p[i].0 != 72 {
                    i += 1;
                }
                if i >= end {
                    break;
                }
                let kind = n(i) as i64;
                i += 1;
                let from = i;
                while i < end && p[i].0 != 72 && p[i].0 != 97 && p[i].0 != 92 {
                    i += 1;
                }
                let seg = &p[from..i];
                let g = |code: i32| seg.iter().find(|(c, _)| *c == code).and_then(|(_, v)| v.trim().parse::<f64>().ok());
                match kind {
                    1 => {
                        let a = Pt { x: g(10).unwrap_or(0.0), y: g(20).unwrap_or(0.0) };
                        let b = Pt { x: g(11).unwrap_or(0.0), y: g(21).unwrap_or(0.0) };
                        if ring.is_empty() {
                            ring.push(a);
                        }
                        ring.push(b);
                    }
                    2 => {
                        let (cx, cy, r) = (g(10).unwrap_or(0.0), g(20).unwrap_or(0.0), g(40).unwrap_or(0.0));
                        let (a0, a1) = (g(50).unwrap_or(0.0), g(51).unwrap_or(360.0));
                        let ccw = g(73).unwrap_or(1.0) != 0.0;
                        let mut sweep = if ccw { (a1 - a0).rem_euclid(360.0) } else { -((a0 - a1).rem_euclid(360.0)) };
                        if sweep == 0.0 {
                            sweep = 360.0;
                        }
                        let steps = ((sweep.abs() / 6.0).ceil() as i32).clamp(2, 64);
                        for k in 0..=steps {
                            let a = (a0 + sweep * (k as f64 / steps as f64)).to_radians();
                            if !(k == 0 && !ring.is_empty()) {
                                ring.push(Pt { x: cx + r * a.cos(), y: cy + r * a.sin() });
                            }
                        }
                    }
                    3 => {
                        let c = Pt { x: g(10).unwrap_or(0.0), y: g(20).unwrap_or(0.0) };
                        let major = Pt { x: g(11).unwrap_or(0.0), y: g(21).unwrap_or(0.0) };
                        let ratio = g(40).unwrap_or(1.0);
                        let (a0, a1) = (g(50).unwrap_or(0.0).to_radians(), g(51).unwrap_or(360.0).to_radians());
                        let ccw = g(73).unwrap_or(1.0) != 0.0;
                        let mut pts = if ccw { ellipse_points(c, major, ratio, a0, a1) } else { ellipse_points(c, major, ratio, a1, a0) };
                        if !ccw {
                            pts.reverse();
                        }
                        if pts.is_empty() {
                            ok = false;
                        }
                        ring.extend(pts);
                    }
                    4 => {
                        let degree = g(94).unwrap_or(3.0).max(1.0) as usize;
                        // Knots follow the 95/96 counts; weights are 42, control points 10/20.
                        let pts = spline_from_pairs(seg, degree, 40, 42);
                        if pts.is_empty() {
                            ok = false;
                        }
                        ring.extend(pts);
                    }
                    _ => ok = false,
                }
            }
            if !ok {
                ring.clear();
            }
        }
        if ring.len() > 2 {
            rings.push(ring);
        }
    }
    rings
}

/// Parses a DXF file's raw bytes: binary DXF (detected by its sentinel) or
/// ASCII DXF in any encoding. Non-UTF-8 bytes (pre-2007 files are in the
/// drawing's code page) become U+FFFD, which only ever lands in text values,
/// never in the group codes or numbers the geometry comes from. This is the
/// entry point for callers holding a buffer rather than a path, e.g. the
/// Windows thumbnailer's `IInitializeWithStream`.
pub fn parse_bytes(bytes: &[u8]) -> Vec<Shape> {
    if binary::is_binary_dxf(bytes) {
        return parse(&binary::to_text(bytes));
    }
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
    parse(&String::from_utf8_lossy(bytes))
}

pub fn parse(text: &str) -> Vec<Shape> {
    let (raws, blocks) = collect(&tokenize(text));
    let mut out = Vec::new();
    convert(&raws, &blocks, 0, &mut out);
    out.retain(drawable);
    out
}

/// A coordinate of `nan`, `inf` or 1e300 would shrink everything else to a dot (or to NaN).
fn drawable(shape: &Shape) -> bool {
    let ok = |v: f64| v.abs() < 1e15; // false for NaN
    let pt = |p: &Pt| ok(p.x) && ok(p.y);
    match shape {
        Shape::Line(a, b) => pt(a) && pt(b),
        Shape::Circle(c, r) => pt(c) && ok(*r),
        Shape::Fill(rings) => rings.iter().flatten().all(pt),
    }
}

fn convert(raws: &[Raw], blocks: &HashMap<String, Block>, depth: usize, out: &mut Vec<Shape>) {
    // Legacy POLYLINE/VERTEX stitching state.
    let mut poly: Option<Vec<Pt>> = None;
    let mut poly_closed = false;
    let flush_poly = |poly: &mut Option<Vec<Pt>>, closed: &mut bool, out: &mut Vec<Shape>| {
        if let Some(v) = poly.take() {
            if v.len() > 1 {
                for i in 0..v.len() - 1 {
                    out.push(Shape::Line(v[i], v[i + 1]));
                }
                if *closed && v.len() > 2 {
                    out.push(Shape::Line(v[v.len() - 1], v[0]));
                }
            }
        }
        *closed = false;
    };

    for raw in raws {
        match raw.kind.as_str() {
            "LINE" => out.push(Shape::Line(
                Pt {
                    x: num(raw, 10, 0.0),
                    y: num(raw, 20, 0.0),
                },
                Pt {
                    x: num(raw, 11, 0.0),
                    y: num(raw, 21, 0.0),
                },
            )),
            "CIRCLE" => {
                let r = num(raw, 40, 0.0);
                if r > 0.0 {
                    out.push(Shape::Circle(
                        Pt {
                            x: num(raw, 10, 0.0),
                            y: num(raw, 20, 0.0),
                        },
                        r,
                    ));
                }
            }
            "ARC" => {
                let r = num(raw, 40, 0.0);
                if r > 0.0 {
                    arc_to_lines(
                        num(raw, 10, 0.0),
                        num(raw, 20, 0.0),
                        r,
                        num(raw, 50, 0.0),
                        num(raw, 51, 0.0),
                        out,
                    );
                }
            }
            "SPLINE" => {
                let degree = num(raw, 71, 3.0).max(1.0) as usize;
                let closed = (num(raw, 70, 0.0) as i64) & 1 == 1;
                let mut pts = spline_from_pairs(&raw.pairs, degree, 40, 41);
                if pts.is_empty() {
                    // No usable control net: fall back to the fit points (11/21).
                    let (xs, ys) = (nums(raw, 11), nums(raw, 21));
                    pts = (0..xs.len().min(ys.len())).map(|i| Pt { x: xs[i], y: ys[i] }).collect();
                }
                polyline_lines(&pts, closed && pts.len() > 2, out);
            }
            "ELLIPSE" => {
                let c = Pt { x: num(raw, 10, 0.0), y: num(raw, 20, 0.0) };
                let major = Pt { x: num(raw, 11, 0.0), y: num(raw, 21, 0.0) };
                let pts = ellipse_points(c, major, num(raw, 40, 1.0), num(raw, 41, 0.0), num(raw, 42, std::f64::consts::TAU));
                polyline_lines(&pts, false, out);
            }
            "LWPOLYLINE" => {
                let xs = nums(raw, 10);
                let ys = nums(raw, 20);
                let closed = (num(raw, 70, 0.0) as i64) & 1 == 1;
                let n = xs.len().min(ys.len());
                let verts: Vec<Pt> = (0..n).map(|i| Pt { x: xs[i], y: ys[i] }).collect();
                for i in 0..verts.len().saturating_sub(1) {
                    out.push(Shape::Line(verts[i], verts[i + 1]));
                }
                if closed && verts.len() > 2 {
                    out.push(Shape::Line(verts[verts.len() - 1], verts[0]));
                }
            }
            "POLYLINE" => {
                flush_poly(&mut poly, &mut poly_closed, out);
                poly = Some(Vec::new());
                poly_closed = (num(raw, 70, 0.0) as i64) & 1 == 1;
            }
            "VERTEX" => {
                if let Some(v) = poly.as_mut() {
                    v.push(Pt {
                        x: num(raw, 10, 0.0),
                        y: num(raw, 20, 0.0),
                    });
                }
            }
            "SEQEND" => flush_poly(&mut poly, &mut poly_closed, out),
            "HATCH" => {
                let rings = hatch_rings(raw);
                if !rings.is_empty() {
                    for ring in &rings {
                        for i in 0..ring.len() {
                            out.push(Shape::Line(ring[i], ring[(i + 1) % ring.len()]));
                        }
                    }
                    out.push(Shape::Fill(rings));
                }
            }
            "INSERT" | "DIMENSION" => {
                let name = raw
                    .pairs
                    .iter()
                    .find(|(c, _)| *c == 2)
                    .map(|(_, v)| v.trim().to_uppercase())
                    .unwrap_or_default();
                let Some(block) = blocks.get(&name) else { continue };
                if depth >= MAX_DEPTH || out.len() >= MAX_SHAPES {
                    continue;
                }
                let mut body = Vec::new();
                convert(&block.raws, blocks, depth + 1, &mut body);
                if raw.kind == "DIMENSION" {
                    // The `*D` block is already in world coordinates.
                    place(&body, block.base, block.base, 1.0, 1.0, 0.0, out);
                    continue;
                }
                let at = Pt { x: num(raw, 10, 0.0), y: num(raw, 20, 0.0) };
                let nz = |v: f64| if v == 0.0 { 1.0 } else { v };
                let (sx, sy) = (nz(num(raw, 41, 1.0)), nz(num(raw, 42, 1.0)));
                let rot = num(raw, 50, 0.0).to_radians();
                let cols = (num(raw, 70, 1.0) as i64).clamp(1, 1000);
                let rows = (num(raw, 71, 1.0) as i64).clamp(1, 1000);
                let (dc, dr) = (num(raw, 44, 0.0), num(raw, 45, 0.0));
                let (c, s) = (rot.cos(), rot.sin());
                'arr: for ci in 0..cols {
                    for ri in 0..rows {
                        if out.len() >= MAX_SHAPES {
                            break 'arr;
                        }
                        let (ox, oy) = (ci as f64 * dc, ri as f64 * dr);
                        let pos = Pt { x: at.x + ox * c - oy * s, y: at.y + ox * s + oy * c };
                        place(&body, block.base, pos, sx, sy, rot, out);
                    }
                }
            }
            _ => {}
        }
    }
    flush_poly(&mut poly, &mut poly_closed, out);
}

pub struct Bounds {
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

pub fn bounds(shapes: &[Shape]) -> Option<Bounds> {
    let mut b = Bounds {
        min_x: f64::INFINITY,
        min_y: f64::INFINITY,
        max_x: f64::NEG_INFINITY,
        max_y: f64::NEG_INFINITY,
    };
    let mut acc = |x: f64, y: f64| {
        b.min_x = b.min_x.min(x);
        b.min_y = b.min_y.min(y);
        b.max_x = b.max_x.max(x);
        b.max_y = b.max_y.max(y);
    };
    for s in shapes {
        match s {
            Shape::Line(a, c) => {
                acc(a.x, a.y);
                acc(c.x, c.y);
            }
            Shape::Circle(c, r) => {
                acc(c.x - r, c.y - r);
                acc(c.x + r, c.y + r);
            }
            Shape::Fill(rings) => {
                for p in rings.iter().flatten() {
                    acc(p.x, p.y);
                }
            }
        }
    }
    if b.min_x.is_finite() {
        Some(b)
    } else {
        None
    }
}

/// A line/circle in raster space: origin top-left, Y increasing downward,
/// already fitted into the `size`x`size` box. Consumers just stroke these.
#[derive(Clone, Copy)]
pub struct ProjLine {
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

#[derive(Clone, Copy)]
pub struct ProjCircle {
    pub cx: f64,
    pub cy: f64,
    pub r: f64,
}

pub struct Projection {
    pub lines: Vec<ProjLine>,
    pub circles: Vec<ProjCircle>,
    /// Hatch regions: even-odd rings of raster-space points.
    pub fills: Vec<Vec<Vec<(f64, f64)>>>,
}

/// Fit shapes into a `size`x`size` box with `pad` px of margin, flipping
/// world-Y-up to raster-Y-down. This is the same scale/offset math the GDI
/// rasteriser (`dxf-thumbnailer/src/render.rs`) and the SVG thumbnailer
/// (`@sketchor/core` `entitiesToSvg`) use, lifted here so every platform's
/// preview lands identically. Returns empty when there is nothing to draw.
pub fn project(shapes: &[Shape], size: f64, pad: f64) -> Projection {
    let mut lines = Vec::new();
    let mut circles = Vec::new();
    let mut fills = Vec::new();
    let Some(b) = bounds(shapes) else {
        return Projection { lines, circles, fills };
    };
    let w = (b.max_x - b.min_x).max(1e-6);
    let h = (b.max_y - b.min_y).max(1e-6);
    let scale = ((size - pad * 2.0) / w).min((size - pad * 2.0) / h);
    // From the middle, so a drawing without width or height is centred too.
    let (cx, cy) = ((b.min_x + b.max_x) / 2.0, (b.min_y + b.max_y) / 2.0);
    let sx = |x: f64| size / 2.0 + (x - cx) * scale;
    let sy = |y: f64| size / 2.0 + (cy - y) * scale; // Y down
    for s in shapes {
        match s {
            Shape::Line(a, c) => lines.push(ProjLine {
                x1: sx(a.x),
                y1: sy(a.y),
                x2: sx(c.x),
                y2: sy(c.y),
            }),
            Shape::Circle(c, r) => circles.push(ProjCircle {
                cx: sx(c.x),
                cy: sy(c.y),
                r: r * scale,
            }),
            Shape::Fill(rings) => fills.push(
                rings
                    .iter()
                    .map(|r| r.iter().map(|p| (sx(p.x), sy(p.y))).collect())
                    .collect(),
            ),
        }
    }
    Projection { lines, circles, fills }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The same file `packages/core/src/dxfThumbnailParity.test.ts` reads: both
    /// sides must agree on the drawing's extents.
    const PARITY: &str = include_str!("../tests/parity.dxf");

    #[test]
    fn parity_bounds_match_typescript() {
        let shapes = parse(PARITY);
        let b = bounds(&shapes).unwrap();
        let near = |a: f64, b: f64| (a - b).abs() < 1e-6;
        assert!(near(b.min_x, 0.0) && near(b.max_x, 100.0), "x {} {}", b.min_x, b.max_x);
        assert!(near(b.min_y, -2.0) && near(b.max_y, 70.0), "y {} {}", b.min_y, b.max_y);
    }

    #[test]
    fn insert_hatch_and_dimension_are_drawn() {
        let shapes = parse(PARITY);
        assert!(shapes.iter().any(|s| matches!(s, Shape::Fill(_))));
        // 2 inserted block lines + 1 dimension-block line + 4 hatch outline lines
        let lines = shapes.iter().filter(|s| matches!(s, Shape::Line(..))).count();
        assert_eq!(lines, 7);
        let proj = project(&shapes, 128.0, 10.0);
        assert_eq!(proj.fills.len(), 1);
        assert_eq!(proj.fills[0][0].len(), 4);
    }

    #[test]
    fn self_referencing_block_terminates() {
        let dxf = "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nA\n10\n0\n20\n0\n0\nINSERT\n2\nA\n10\n1\n20\n0\n0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nA\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n";
        let shapes = parse(dxf);
        assert!(shapes.len() <= 20);
    }

    #[test]
    fn missing_block_and_garbage_do_not_panic() {
        assert!(parse("0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nNOPE\n0\nENDSEC\n").is_empty());
        assert!(parse("not a dxf at all").is_empty());
        let _ = parse("0\nSECTION\n2\nENTITIES\n0\nHATCH\n91\n9\n92\n2\n93\n5\n10\n1\n0\nENDSEC\n");
    }
}

#[cfg(test)]
mod bytes_tests {
    use super::*;

    const LINE_ASCII: &str = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n1.5\n20\n2\n11\n10\n21\n-4\n0\nCIRCLE\n10\n0\n20\n0\n40\n3\n0\nENDSEC\n0\nEOF\n";

    /// Encodes `(code, value)` groups as binary DXF, R12 (1-byte codes) or
    /// R13+ (2-byte codes), the way AutoCAD writes them.
    fn binary(groups: &[(i32, &str)], two_byte: bool) -> Vec<u8> {
        let mut b = b"AutoCAD Binary DXF\r\n\x1a\0".to_vec();
        for &(code, v) in groups {
            if two_byte {
                b.extend_from_slice(&(code as i16).to_le_bytes());
            } else if code < 255 {
                b.push(code as u8);
            } else {
                b.push(255);
                b.extend_from_slice(&(code as i16).to_le_bytes());
            }
            match code {
                10..=59 => b.extend_from_slice(&v.parse::<f64>().unwrap().to_le_bytes()),
                60..=79 => b.extend_from_slice(&v.parse::<i16>().unwrap().to_le_bytes()),
                _ => {
                    b.extend_from_slice(v.as_bytes());
                    b.push(0);
                }
            }
        }
        b
    }

    fn groups() -> Vec<(i32, &'static str)> {
        let lines: Vec<&str> = LINE_ASCII.lines().collect();
        lines.chunks(2).map(|c| (c[0].parse().unwrap(), c[1])).collect()
    }

    fn summary(shapes: &[Shape]) -> String {
        let b = bounds(shapes).unwrap();
        format!("{} {:.3} {:.3} {:.3} {:.3}", shapes.len(), b.min_x, b.min_y, b.max_x, b.max_y)
    }

    #[test]
    fn ascii_bytes_match_text_parse() {
        assert_eq!(summary(&parse_bytes(LINE_ASCII.as_bytes())), summary(&parse(LINE_ASCII)));
        // CRLF + BOM + a Latin-1 layer name (not valid UTF-8) still parse.
        let mut crlf = vec![0xEF, 0xBB, 0xBF];
        crlf.extend(LINE_ASCII.replace("8\n0\n", "8\n\u{0}\n").replace('\n', "\r\n").bytes());
        let pos = crlf.iter().position(|&c| c == 0).unwrap();
        crlf[pos] = 0xE9;
        assert_eq!(summary(&parse_bytes(&crlf)), summary(&parse(LINE_ASCII)));
    }

    #[test]
    fn binary_r12_and_r13_match_ascii() {
        let want = summary(&parse(LINE_ASCII));
        for two in [false, true] {
            let bin = binary(&groups(), two);
            assert!(binary::is_binary_dxf(&bin));
            assert_eq!(summary(&parse_bytes(&bin)), want, "two-byte codes: {two}");
        }
    }

    #[test]
    fn empty_truncated_and_garbage_bytes_do_not_panic() {
        assert!(parse_bytes(&[]).is_empty());
        assert!(parse_bytes(b"AutoCAD Binary DXF").is_empty());
        let bin = binary(&groups(), true);
        for cut in 0..bin.len() {
            let _ = parse_bytes(&bin[..cut]);
        }
        let mut noise = b"AutoCAD Binary DXF\r\n\x1a\0".to_vec();
        let mut x: u32 = 12345;
        for _ in 0..20_000 {
            x = x.wrapping_mul(1103515245).wrapping_add(12345);
            noise.push((x >> 16) as u8);
        }
        let _ = parse_bytes(&noise);
        let _ = parse_bytes(&noise[22..]);
    }
}

#[cfg(test)]
mod spline_tests {
    use super::*;

    #[test]
    fn spline_entity_and_spline_hatch_edge_are_drawn() {
        // Quadratic clamped B-spline, 3 control points.
        let spline = "0\nSECTION\n2\nENTITIES\n0\nSPLINE\n70\n8\n71\n2\n72\n6\n73\n3\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n10\n0\n20\n0\n10\n5\n20\n10\n10\n10\n20\n0\n0\nENDSEC\n0\nEOF\n";
        let shapes = parse(spline);
        assert!(shapes.iter().filter(|s| matches!(s, Shape::Line(..))).count() > 10);
        let hatch = "0\nSECTION\n2\nENTITIES\n0\nHATCH\n2\nSOLID\n70\n1\n91\n1\n92\n0\n93\n1\n72\n4\n94\n2\n73\n0\n74\n0\n95\n6\n96\n3\n40\n0\n40\n0\n40\n0\n40\n1\n40\n1\n40\n1\n10\n0\n20\n0\n10\n5\n20\n10\n10\n10\n20\n0\n97\n0\n75\n0\n0\nENDSEC\n0\nEOF\n";
        let shapes = parse(hatch);
        assert!(shapes.iter().any(|s| matches!(s, Shape::Fill(_))));
    }
}

/// Both Explorer and Finder draw exactly what these return, inside a process that
/// can't be debugged: a wrong count or scale is a wrong picture on every file icon.
#[cfg(test)]
mod shape_tests {
    use super::*;

    /// An ENTITIES section from `code value` pairs written one per line.
    fn dxf(body: &str) -> String {
        let pairs: String = body.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| {
            let (code, value) = l.split_once(' ').unwrap();
            format!("{code}\n{value}\n")
        }).collect();
        format!("0\nSECTION\n2\nENTITIES\n{pairs}0\nENDSEC\n0\nEOF\n")
    }

    fn lines(shapes: &[Shape]) -> Vec<(Pt, Pt)> {
        shapes.iter().filter_map(|s| if let Shape::Line(a, b) = s { Some((*a, *b)) } else { None }).collect()
    }

    fn circles(shapes: &[Shape]) -> usize {
        shapes.iter().filter(|s| matches!(s, Shape::Circle(..))).count()
    }

    fn near(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    fn joined(run: &[(Pt, Pt)]) -> bool {
        run.windows(2).all(|w| near(w[0].1.x, w[1].0.x) && near(w[0].1.y, w[1].0.y))
    }

    #[test]
    fn a_real_drawing_gives_its_lines_and_circles() {
        // A closed 4-corner LWPOLYLINE, three CIRCLEs and a 140 degree ARC (a chord per 6 degrees).
        let shapes = parse(include_str!("../../dxf-thumbnailer/samples/gasket.dxf"));
        assert_eq!(circles(&shapes), 3);
        assert_eq!(lines(&shapes).len(), 4 + 24);
    }

    #[test]
    fn arcs_become_joined_chords_on_the_circle_and_keep_their_ends() {
        // Across zero degrees, where a naive end - start sweep is negative.
        let run = lines(&parse(&dxf("0 ARC\n10 5\n20 5\n40 10\n50 270\n51 90")));
        assert_eq!(run.len(), 30);
        assert!(joined(&run));
        for (a, _) in &run {
            assert!(near((a.x - 5.0).hypot(a.y - 5.0), 10.0));
            assert!(a.x >= 5.0 - 1e-9, "the arc is the right-hand half");
        }
        assert!(near(run[0].0.y, -5.0) && near(run[29].1.y, 15.0));
    }

    #[test]
    fn an_arc_with_equal_angles_is_a_full_turn_and_a_bad_radius_is_nothing() {
        let run = lines(&parse(&dxf("0 ARC\n40 1\n50 30\n51 30")));
        assert!(near(run[0].0.x, run[run.len() - 1].1.x) && run.len() == 60);
        for r in ["0", "-3", "abc", "nan"] {
            assert!(parse(&dxf(&format!("0 ARC\n40 {r}\n50 0\n51 90\n0 CIRCLE\n40 {r}"))).is_empty(), "{r}");
        }
    }

    #[test]
    fn polylines_old_and_new_give_one_line_per_side() {
        let new = |flag: i32| dxf(&format!("0 LWPOLYLINE\n70 {flag}\n10 0\n20 0\n10 4\n20 0\n10 4\n20 3"));
        let old = |flag: i32| {
            dxf(&format!(
                "0 POLYLINE\n70 {flag}\n0 VERTEX\n10 0\n20 0\n0 VERTEX\n10 4\n20 0\n0 VERTEX\n10 4\n20 3\n0 SEQEND"
            ))
        };
        for file in [new(0), old(0)] {
            assert_eq!(lines(&parse(&file)).len(), 2);
        }
        for file in [new(1), old(1)] {
            let run = lines(&parse(&file));
            assert!(run.len() == 3 && joined(&run) && near(run[2].1.x, 0.0) && near(run[2].1.y, 0.0));
        }
    }

    #[test]
    fn fits_the_box_centred_with_the_margin_and_y_up() {
        // 100 wide, 50 high: the width decides the scale.
        let shapes = parse(&dxf("0 LINE\n10 0\n20 0\n11 100\n21 50\n0 CIRCLE\n10 50\n20 25\n40 10"));
        let p = project(&shapes, 256.0, 25.6);
        let l = p.lines[0];
        assert!(near(l.x1, 25.6) && near(l.x2, 230.4), "{} {}", l.x1, l.x2);
        // The drawing's bottom is lower on screen, i.e. the larger y, and both margins are equal.
        assert!(l.y1 > l.y2 && near(l.y1 + l.y2, 256.0));
        let c = p.circles[0];
        assert!(near(c.cx, 128.0) && near(c.cy, 128.0) && near(c.r, 10.0 * 204.8 / 100.0));
    }

    #[test]
    fn zero_extent_drawings_land_in_the_middle_without_dividing_by_zero() {
        for file in ["0 LINE\n10 7\n20 7\n11 7\n21 7", "0 LINE\n10 0\n20 7\n11 10\n21 7", "0 LINE\n10 7\n20 0\n11 7\n21 10"] {
            let p = project(&parse(&dxf(file)), 128.0, 12.8);
            let l = p.lines[0];
            for v in [l.x1, l.y1, l.x2, l.y2] {
                assert!(v.is_finite() && (-1e-6..=128.0 + 1e-6).contains(&v), "{file}: {v}");
            }
            assert!((l.x1 + l.x2 - 128.0).abs() < 1e-3 && (l.y1 + l.y2 - 128.0).abs() < 1e-3, "{file}");
        }
    }

    #[test]
    fn nothing_to_draw_projects_to_nothing() {
        assert!(bounds(&[]).is_none());
        let p = project(&parse(""), 128.0, 12.8);
        assert!(p.lines.is_empty() && p.circles.is_empty() && p.fills.is_empty());
    }

    #[test]
    fn an_out_of_range_coordinate_does_not_blank_the_rest() {
        for bad in ["nan", "inf", "-inf", "1e999"] {
            let p = project(&parse(&dxf(&format!("0 LINE\n10 0\n20 0\n11 10\n21 10\n0 LINE\n10 0\n20 0\n11 {bad}\n21 0"))), 128.0, 12.8);
            assert!(p.lines.iter().all(|l| [l.x1, l.y1, l.x2, l.y2].iter().all(|v| v.is_finite())), "{bad}");
            assert!((p.lines[0].x2 - p.lines[0].x1).abs() > 50.0, "{bad}");
        }
    }

    #[test]
    fn damaged_files_return_and_never_panic() {
        let whole = include_str!("../tests/parity.dxf");
        for cut in (0..whole.len()).step_by(7).filter(|c| whole.is_char_boundary(*c)) {
            project(&parse(&whole[..cut]), 64.0, 6.4);
        }
        // Every value replaced in turn by something the reader doesn't expect.
        let rows: Vec<&str> = whole.lines().collect();
        for i in 0..rows.len() {
            for junk in ["", "-1", "99999999999", "1e308", "\u{fffd}"] {
                let mut r = rows.clone();
                r[i] = junk;
                project(&parse(&r.join("\r\n")), 64.0, 6.4);
            }
        }
        for text in ["\0\0\0", "0", "0\nSECTION", "AutoCAD Binary DXF\r\n\x1a\0", "0\nSECTION\n2\nENTITIES\n0\nVERTEX\n0\nSEQEND"] {
            assert!(parse(text).is_empty());
        }
    }
}
