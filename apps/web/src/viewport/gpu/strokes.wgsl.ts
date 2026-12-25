/**
 * One quad per instance, antialiased by distance in the fragment shader instead of multisampling. The instance
 * layout and the flags are core's `render2d/strokeBuffers.ts`.
 */
export const STROKE_SHADER = /* wgsl */ `
struct Camera {
  size: vec2f,      // canvas, pixels
  at: vec2f,        // where 'center' is on the canvas
  center: vec2i,    // integer position next to the middle of the canvas
  perUnit: f32,     // pixels per integer unit
  perWorld: f32,    // pixels per world unit
  halfWidth: f32,   // half the line width, pixels
  ratio: f32,       // device pixels per CSS pixel
  speck: f32,       // entities smaller than this many pixels are drawn as a dot
  pad: f32,
};
@group(0) @binding(0) var<uniform> cam: Camera;
@group(0) @binding(1) var<storage, read> dashes: array<f32>;

const ARC = 1u; const JOIN_A = 2u; const JOIN_B = 4u; const FIRST = 8u; const CLOCKWISE = 16u; const ROUND = 32u; const INNER_A = 64u; const INNER_B = 128u;
// What the fragment shader does with each end: cut by the quad, butt, or round.
const CUT = 0u; const BUTT = 1u; const ROUNDED = 2u;
const SPECK = 1u << 6u; const IS_ARC = 1u << 7u;

struct Out {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,                              // segment: along, across. arc: from the centre, y up. speck: from its middle
  @location(1) @interpolate(flat) color: vec4f,
  @location(2) @interpolate(flat) v: vec4f,           // length; arc: + radius and the direction of its start
  @location(3) @interpolate(flat) mode: u32,          // ends (2 bits each), kind, clockwise (bit 8), style from bit 16
  @location(4) @interpolate(flat) base: f32,          // dash phase at the start
};

fn place(p: vec2i) -> vec2f {
  let d = vec2f(p - cam.center) * cam.perUnit;
  return cam.at + vec2f(d.x, -d.y);
}
fn clip(p: vec2f) -> vec4f {
  return vec4f(p.x / cam.size.x * 2.0 - 1.0, 1.0 - p.y / cam.size.y * 2.0, 0.0, 1.0);
}

@vertex fn vs(
  @builtin(vertex_index) vi: u32,
  @location(0) a: vec2i, @location(1) b: vec2u, @location(2) t: vec2f, @location(3) dist: f32,
  @location(4) flags: u32, @location(5) size: f32, @location(6) color: vec4f,
) -> Out {
  var o: Out;
  o.pos = vec4f(2.0, 2.0, 0.0, 1.0);
  if (color.a == 0.0) { return o; }
  o.color = vec4f(color.rgb * color.a, color.a);
  let far = f32(vi & 1u);
  let side = f32(vi >> 1u) * 2.0 - 1.0;
  let style = flags >> 8u;
  let isArc = (flags & ARC) != 0u;
  let ang = bitcast<vec2f>(b);
  let A = place(a);

  if (size * cam.perWorld < cam.speck) {
    if ((flags & FIRST) == 0u) { return o; }
    var m = A;
    if (isArc && flags != 0u) { m = A + vec2f(cos(ang.x), -sin(ang.x)) * t.x * cam.perWorld; }
    let mid = (floor(m / cam.ratio + 0.5) + 0.25) * cam.ratio;
    let q = vec2f(far * 2.0 - 1.0, side) * (cam.speck * 0.5 + 1.0);
    o.p = q;
    o.mode = SPECK;
    o.pos = clip(mid + q);
    return o;
  }

  let h = cam.halfWidth + 1.0;
  let period = dashes[style * 16u];
  o.base = select(0.0, (dist * cam.perWorld) % max(period, 1.0), period > 0.0);
  var endA = select(BUTT, CUT, (flags & JOIN_A) != 0u);
  var endB = select(BUTT, CUT, (flags & JOIN_B) != 0u);

  if (isArc) {
    let r = t.x * cam.perWorld;
    if ((flags & ROUND) != 0u) {
      if (endA == CUT && (flags & INNER_A) == 0u) { endA = ROUNDED; }
      if (endB == CUT && (flags & INNER_B) == 0u) { endB = ROUNDED; }
    }
    let turn = select(1.0, -1.0, (flags & CLOCKWISE) != 0u);
    let more = h / max(r, h);
    let begin = ang.x - turn * select(more, 0.0, endA == CUT);
    let stop = ang.y + turn * select(more, 0.0, endB == CUT);
    let halfTurn = min(abs(stop - begin) * 0.5, 1.3);
    let R = select(max(r - h, 0.0), (r + h) / cos(halfTurn), side > 0.0);
    let th = select(begin, stop, far > 0.5);
    let q = vec2f(cos(th), sin(th)) * R;
    o.p = q;
    o.v = vec4f(abs(ang.y - ang.x) * r, r, cos(ang.x), sin(ang.x));
    o.mode = endA | (endB << 2u) | IS_ARC | select(0u, 256u, turn < 0.0) | (style << 16u);
    o.pos = clip(A + vec2f(q.x, -q.y));
    return o;
  }

  let B = place(bitcast<vec2i>(b));
  let len = length(B - A);
  let d = select(vec2f(1.0, 0.0), (B - A) / max(len, 1e-6), len > 1e-6);
  // To the left of the path in the world, whose y points up.
  let n = vec2f(d.y, -d.x);
  // NaN marks a corner too sharp to mitre; tested on the bits, because a compiler may assume there are none.
  let sharp = (bitcast<vec2u>(t) & vec2u(0x7fffffffu)) > vec2u(0x7f800000u);
  let tA = select(t.x, 0.0, sharp.x);
  let tB = select(t.y, 0.0, sharp.y);
  let tight = len < h * (abs(tA) + abs(tB));
  if (endA == CUT && (sharp.x || tight)) { endA = ROUNDED; }
  if (endB == CUT && (sharp.y || tight)) { endB = ROUNDED; }
  let s0 = select(-h, side * h * tA, endA == CUT);
  let s1 = len + select(h, -side * h * tB, endB == CUT);
  o.p = vec2f(select(s0, s1, far > 0.5), side * h);
  o.v = vec4f(len, 0.0, 0.0, 0.0);
  o.mode = endA | (endB << 2u) | (style << 16u);
  o.pos = clip(A + d * o.p.x + n * o.p.y);
  return o;
}

/** How much of the pixel-long stretch around 't' the pattern has ink on. */
fn dashed(style: u32, t0: f32) -> f32 {
  let k = style * 16u;
  let period = dashes[k];
  if (period <= 0.0) { return 1.0; }
  let t = t0 - floor(t0 / period) * period;
  var ink = 0.0;
  var start = 0.0;
  let n = u32(dashes[k + 1u]);
  for (var i = 0u; i < n; i = i + 2u) {
    let end = dashes[k + 2u + i];
    ink += max(0.0, min(end, t + 0.5) - max(start, t - 0.5));
    ink += max(0.0, min(end + period, t + 0.5) - max(start + period, t - 0.5));
    ink += max(0.0, min(end - period, t + 0.5) - max(start - period, t - 0.5));
    start = dashes[k + 3u + i];
  }
  return min(ink, 1.0);
}

@fragment fn fs(i: Out) -> @location(0) vec4f {
  if ((i.mode & SPECK) != 0u) {
    let c = clamp(vec2f(cam.speck * 0.5 + 0.5) - abs(i.p), vec2f(0.0), vec2f(1.0));
    return i.color * c.x * c.y;
  }
  let len = i.v.x;
  var along = i.p.x;
  var off = abs(i.p.y);
  if ((i.mode & IS_ARC) != 0u) {
    let turn = select(1.0, -1.0, (i.mode & 256u) != 0u);
    let r = i.v.y;
    off = abs(length(i.p) - r);
    along = atan2((i.v.z * i.p.y - i.v.w * i.p.x) * turn, dot(i.v.zw, i.p)) * r;
  }
  let endA = i.mode & 3u;
  let endB = (i.mode >> 2u) & 3u;
  if (endA == ROUNDED && along < 0.0) { off = length(vec2f(along, off)); }
  if (endB == ROUNDED && along > len) { off = length(vec2f(along - len, off)); }
  var c = clamp(cam.halfWidth + 0.5 - off, 0.0, 1.0);
  let lo = select(along - 0.5, max(along - 0.5, 0.0), endA == BUTT);
  let hi = select(along + 0.5, min(along + 0.5, len), endB == BUTT);
  c = c * clamp(hi - lo, 0.0, 1.0) * dashed(i.mode >> 16u, i.base + along);
  return i.color * c;
}
`;
