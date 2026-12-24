//! A small software renderer that draws a triangle mesh the way the app draws
//! its own 3D thumbnails (`packages/embed/src/three/modelScene.ts`): the same
//! isometric camera, framing, headlight rig, part colour, stage colour and
//! dark feature edges. Edges are found on the finished picture (a crease or a
//! step between neighbouring pixels) instead of from the mesh's topology.
//!
//! Work is bounded by triangles and by pixels written, so a hostile mesh costs
//! at most about a second.

use crate::image::{Preview, STAGE};

pub type Tri = [[f32; 3]; 3];
pub type Rgb = [u8; 3];

/// Anything that can hand its triangles over, twice, in the same order.
pub trait Mesh {
    fn each(&self, f: &mut dyn FnMut(Tri, Rgb));
}

/// `DEFAULT_PART_RGB` in packages/embed/src/three/buildModel.ts.
pub const PART: Rgb = [199, 201, 209];
/// What the app gives uncoloured triangles of a file whose others have a colour.
pub const UNCOLOURED: Rgb = [180, 180, 180];
/// `DEFAULT_DARK.model3d.edge` in packages/core/src/theme.ts.
const EDGE: Rgb = [0x1c, 0x1d, 0x21];

/// Most triangles drawn; larger models get no picture until the app renders one.
pub const MAX_TRIANGLES: usize = 5_000_000;
/// Most rows + pixels touched while filling triangles.
const MAX_WORK: u64 = 400_000_000;
/// Drawn at twice the size, then averaged down.
const SUPERSAMPLE: usize = 2;
/// A crease sharper than this is an edge (segment.ts splits faces at 20 degrees).
const CREASE_COS: f32 = 0.9397;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

// Camera axes of the "iso" preset: seen from (1, -1, 1) with Z up.
const R2: f64 = std::f64::consts::FRAC_1_SQRT_2;
const R3: f64 = 0.577_350_269_189_625_8;
const R6: f64 = 0.408_248_290_463_863;
const RIGHT: V3 = [R2, R2, 0.0];
const UP: V3 = [-R6, R6, 2.0 * R6];
const TOWARD: V3 = [R3, -R3, R3];

fn linear(c: u8) -> f64 {
    let c = c as f64 / 255.0;
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn srgb(c: f64) -> u8 {
    let c = c.clamp(0.0, 1.0);
    let v = if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 };
    (v * 255.0).round() as u8
}

/// `buildLights` through three's Lambert material: a sky/ground light along Z
/// plus a key light fixed to the camera. `n` faces the viewer.
fn shade(n: V3, colour: Rgb, ground: V3) -> Rgb {
    let key = {
        let l = (0.6f64 * 0.6 + 0.8 * 0.8 + 2.2 * 2.2).sqrt();
        (dot(n, RIGHT) * 0.6 + dot(n, UP) * 0.8 + dot(n, TOWARD) * 2.2) / l
    };
    let sky = 0.5 * n[2] + 0.5;
    let mut out = [0; 3];
    for k in 0..3 {
        let hemi = ground[k] + (1.0 - ground[k]) * sky;
        // Vertex colours are used as they are: three treats them as linear.
        let albedo = colour[k] as f64 / 255.0;
        out[k] = srgb(albedo * std::f64::consts::FRAC_1_PI * (1.6 * key.max(0.0) + 1.1 * hemi));
    }
    out
}

struct Canvas {
    n: usize,
    depth: Vec<f32>,
    colour: Vec<Rgb>,
    normal: Vec<[i8; 3]>,
    work: u64,
}

impl Canvas {
    /// Fills one triangle given in pixels (y down) and depth (larger = nearer).
    fn fill(&mut self, p: [V3; 3], colour: Rgb, normal: [i8; 3]) {
        let (e1, e2) = (sub(p[1], p[0]), sub(p[2], p[0]));
        let area = e1[0] * e2[1] - e1[1] * e2[0];
        if area.abs() < 1e-9 {
            return;
        }
        let dzdx = (e1[2] * e2[1] - e2[2] * e1[1]) / area;
        let dzdy = (e2[2] * e1[0] - e1[2] * e2[0]) / area;
        let of = |k: usize| (p[0][k].min(p[1][k]).min(p[2][k]), p[0][k].max(p[1][k]).max(p[2][k]));
        let ((y0, y1), (z0, z1)) = (of(1), of(2));
        let last = self.n as f64 - 1.0;
        let first_row = (y0 - 0.5).ceil().max(0.0);
        let last_row = (y1 - 0.5).floor().min(last);
        if first_row > last_row {
            return;
        }
        for row in first_row as usize..=last_row as usize {
            let y = row as f64 + 0.5;
            let (mut x0, mut x1) = (f64::INFINITY, f64::NEG_INFINITY);
            for i in 0..3 {
                let (a, b) = (p[i], p[(i + 1) % 3]);
                if (a[1] <= y) == (b[1] <= y) && a[1] != y && b[1] != y {
                    continue;
                }
                let dy = b[1] - a[1];
                let x = if dy == 0.0 { a[0] } else { a[0] + (b[0] - a[0]) * ((y - a[1]) / dy).clamp(0.0, 1.0) };
                x0 = x0.min(x);
                x1 = x1.max(x);
                if dy == 0.0 {
                    x0 = x0.min(b[0]);
                    x1 = x1.max(b[0]);
                }
            }
            self.work += 1;
            let from = (x0 - 0.5).ceil().max(0.0);
            let to = (x1 - 0.5).floor().min(last);
            if !(from <= to) {
                continue;
            }
            self.work += (to - from) as u64 + 1;
            for col in from as usize..=to as usize {
                let z = p[0][2] + dzdx * (col as f64 + 0.5 - p[0][0]) + dzdy * (y - p[0][1]);
                let z = z.clamp(z0, z1) as f32;
                let i = row * self.n + col;
                if z > self.depth[i] {
                    self.depth[i] = z;
                    self.colour[i] = colour;
                    self.normal[i] = normal;
                }
            }
        }
    }

    /// Whether the surface breaks between pixel `a` and its neighbour `b`
    /// (`slope` = the depth step `a`'s own plane predicts).
    fn breaks(&self, a: usize, b: usize, down: bool, step: f32) -> bool {
        if self.depth[a] == f32::NEG_INFINITY || self.depth[b] == f32::NEG_INFINITY {
            return false;
        }
        let v = |i: usize| self.normal[i].map(|c| c as f32 / 127.0);
        let (na, nb) = (v(a), v(b));
        if na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] < CREASE_COS {
            return true;
        }
        // Normals are in view axes: the plane's depth change per pixel to the right / down.
        let slope = |n: [f32; 3]| (if down { n[1] } else { -n[0] }) / n[2].max(0.02);
        let dz = self.depth[b] - self.depth[a];
        (dz - slope(na)).abs().min((dz - slope(nb)).abs()) > step
    }
}

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

/// Draws `mesh` into a square of about `size` pixels (16 to 512). None when it
/// has no visible triangle or is too much to draw.
pub fn render(mesh: &dyn Mesh, size: u32) -> Option<Preview> {
    let size = size.clamp(16, 512) as usize;
    let finite = |t: &Tri| t.iter().flatten().all(|v| v.is_finite());

    let (mut lo, mut hi, mut count) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0usize);
    mesh.each(&mut |t, _| {
        count += 1;
        if finite(&t) {
            for v in t {
                for k in 0..3 {
                    lo[k] = lo[k].min(v[k] as f64);
                    hi[k] = hi[k].max(v[k] as f64);
                }
            }
        }
    });
    if count == 0 || count > MAX_TRIANGLES || lo[0] > hi[0] {
        return None;
    }

    // `frameOrthographic`: the box's own projected extent, 10 % to spare.
    let mid: V3 = std::array::from_fn(|k| (lo[k] + hi[k]) / 2.0);
    let half: V3 = std::array::from_fn(|k| (hi[k] - lo[k]) / 2.0);
    let reach = |axis: V3| (0..3).map(|k| (half[k] * axis[k]).abs()).sum::<f64>();
    let half_view = reach(RIGHT).max(reach(UP)) * 1.1;
    if !(half_view > 0.0) {
        return None;
    }
    let n = size * SUPERSAMPLE;
    let scale = n as f64 / 2.0 / half_view;

    let mut c = Canvas {
        n,
        depth: vec![f32::NEG_INFINITY; n * n],
        colour: vec![STAGE; n * n],
        normal: vec![[0; 3]; n * n],
        work: 0,
    };
    let ground = [0x66, 0x6a, 0x72].map(linear);
    mesh.each(&mut |t, colour| {
        if c.work > MAX_WORK || !finite(&t) {
            return;
        }
        let w: [V3; 3] = t.map(|v| std::array::from_fn(|k| v[k] as f64 - mid[k]));
        // Depth is in pixels too, so slopes and steps compare with screen distances.
        let p = w.map(|v| {
            [n as f64 / 2.0 + dot(v, RIGHT) * scale, n as f64 / 2.0 - dot(v, UP) * scale, dot(v, TOWARD) * scale]
        });
        let (a, b) = (sub(w[1], w[0]), sub(w[2], w[0]));
        let normal = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        let len = dot(normal, normal).sqrt();
        if !(len > 0.0) || !len.is_finite() {
            return;
        }
        // Both sides are lit, as with three's DoubleSide.
        let sign = if dot(normal, TOWARD) < 0.0 { -1.0 } else { 1.0 };
        let normal = normal.map(|v| v / len * sign);
        let view = [dot(normal, RIGHT), dot(normal, UP), dot(normal, TOWARD)].map(|v| (v * 127.0).round() as i8);
        c.fill(p, shade(normal, colour, ground), view);
    });
    if c.work > MAX_WORK || c.depth.iter().all(|d| *d == f32::NEG_INFINITY) {
        return None;
    }

    let step = n as f32 * 0.012;
    let mut edge = vec![false; n * n];
    for y in 0..n {
        for x in 0..n {
            let i = y * n + x;
            for (inside, j, down) in [(x + 1 < n, i + 1, false), (y + 1 < n, i + n, true)] {
                if inside && c.breaks(i, j, down, step) {
                    edge[i] = true;
                    edge[j] = true;
                }
            }
        }
    }

    let mut rgba = Vec::with_capacity(size * size * 4);
    for y in 0..size {
        for x in 0..size {
            let mut sum = [0u32; 3];
            for s in 0..SUPERSAMPLE * SUPERSAMPLE {
                let i = (y * SUPERSAMPLE + s / SUPERSAMPLE) * n + x * SUPERSAMPLE + s % SUPERSAMPLE;
                let px = if edge[i] { EDGE } else { c.colour[i] };
                for k in 0..3 {
                    sum[k] += px[k] as u32;
                }
            }
            let mean = |v: u32| (v / (SUPERSAMPLE * SUPERSAMPLE) as u32) as u8;
            rgba.extend_from_slice(&[mean(sum[0]), mean(sum[1]), mean(sum[2]), 255]);
        }
    }
    Some(Preview { rgba, size: size as u32 })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub struct Soup(pub Vec<Tri>);
    impl Mesh for Soup {
        fn each(&self, f: &mut dyn FnMut(Tri, Rgb)) {
            self.0.iter().for_each(|t| f(*t, PART));
        }
    }

    /// A box from the origin, outward winding.
    pub fn cube(x: f32, y: f32, z: f32) -> Vec<Tri> {
        let v = |i: usize| [if i & 1 > 0 { x } else { 0.0 }, if i & 2 > 0 { y } else { 0.0 }, if i & 4 > 0 { z } else { 0.0 }];
        [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]
            .iter()
            .flat_map(|q| [[v(q[0]), v(q[1]), v(q[2])], [v(q[0]), v(q[2]), v(q[3])]])
            .collect()
    }

    pub fn px(p: &Preview, x: u32, y: u32) -> [u8; 3] {
        let i = ((y * p.size + x) * 4) as usize;
        [p.rgba[i], p.rgba[i + 1], p.rgba[i + 2]]
    }

    #[test]
    fn a_cube_shows_three_shaded_faces_with_dark_edges_on_the_stage() {
        let p = render(&Soup(cube(10.0, 10.0, 10.0)), 256).unwrap();
        assert_eq!((p.size, p.rgba.len()), (256, 256 * 256 * 4));
        assert_eq!(px(&p, 2, 2), STAGE);
        let (top, left, right) = (px(&p, 128, 70), px(&p, 80, 160), px(&p, 176, 160));
        // Read off the app's own WebGL thumbnail of the same faces.
        assert_eq!((top, left, right), ([202, 203, 206], [134, 135, 139], [166, 167, 170]));
        // The nearest corner is the picture's centre; three edges meet there.
        let darkest = (126..130).flat_map(|y| (126..130).map(move |x| (x, y))).map(|(x, y)| px(&p, x, y)[0]).min();
        assert!(darkest.unwrap() < 60, "{darkest:?}");
        // No edge along the diagonal that splits the top face into triangles.
        let row: Vec<u8> = (90..166).map(|x| px(&p, x, 70)[0]).collect();
        assert!(row.iter().all(|v| *v == top[0]), "{row:?}");
    }

    #[test]
    fn depth_wins_over_drawing_order_and_winding_does_not_matter() {
        let whole = render(&Soup(cube(10.0, 6.0, 4.0)), 64).unwrap();
        let mut back: Vec<Tri> = cube(10.0, 6.0, 4.0).into_iter().rev().collect();
        back.iter_mut().for_each(|t| t.swap(1, 2));
        let other = render(&Soup(back), 64).unwrap();
        let differing = whole.rgba.iter().zip(&other.rgba).filter(|(a, b)| a.abs_diff(**b) > 8).count();
        assert!(differing < 64, "{differing}");
    }

    #[test]
    fn hostile_coordinates_are_skipped_or_refused() {
        let bad = [f32::NAN, f32::INFINITY, 0.0];
        assert!(render(&Soup(vec![]), 256).is_none());
        assert!(render(&Soup(vec![[bad; 3]]), 256).is_none());
        assert!(render(&Soup(vec![[[1.0; 3]; 3]]), 256).is_none());
        let mut t = cube(10.0, 10.0, 10.0);
        t.push([bad, [0.0; 3], [1.0; 3]]);
        assert!(render(&Soup(t), 0).is_some());
        let huge = f32::MAX;
        let _ = render(&Soup(vec![[[huge, -huge, huge], [-huge, huge, 0.0], [0.0, 0.0, -huge]]]), 128);
        let _ = render(&Soup(cube(1e-30, 1e-30, 1e-30)), 128);
        let _ = render(&Soup(cube(1e30, 1e-30, 1.0)), 128);
    }

    #[test]
    fn overdraw_is_bounded() {
        struct Many(usize);
        impl Mesh for Many {
            fn each(&self, f: &mut dyn FnMut(Tri, Rgb)) {
                (0..self.0).for_each(|_| f([[0.0, 0.0, 0.0], [100.0, 0.0, 0.0], [0.0, 0.0, 100.0]], PART));
            }
        }
        let start = std::time::Instant::now();
        assert!(render(&Many(MAX_TRIANGLES), 512).is_none());
        assert!(render(&Many(MAX_TRIANGLES + 1), 16).is_none());
        assert!(start.elapsed().as_secs() < 20);
    }
}
