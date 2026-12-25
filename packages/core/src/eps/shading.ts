/**
 * Axial and radial shadings (PostScript `shfill`, PDF `sh` and shading patterns) as Sketchor gradient hatches.
 *
 * Both formats describe a shading the same way - a function of one variable gives the colour, two points or two
 * circles place it - so the importers only hand over their dictionaries through {@link DictView}. A Sketchor gradient
 * is simpler: two colours, a named shape, an angle, always stretched over the hatch's own box. {@link shadingPaint}
 * therefore samples the shading over the region and picks the named gradient (evaluated through `gradientSpec`, the
 * code that draws it) and the two colours that come closest; when none does better than a flat colour by a clear
 * margin, the average colour is used.
 */
import { toHex } from "../contrast";
import type { HatchLoop, HatchPaint } from "../entities";
import type { Point } from "../geometry";
import { gradientSpec, type Box, type GradientName, type GradientSpec } from "../hatch/gradient";
import { loopPolygon } from "../hatch/loops";
import type { Rgb } from "./color";
import type { SubPath } from "./paint";
import { rectSubPath } from "./clip";

export type ShadeMat = [number, number, number, number, number, number];

/** What a shading or function dictionary looks like to this module. */
export interface DictView {
  num(key: string): number | null;
  nums(key: string): number[] | null;
  bools(key: string): boolean[] | null;
  /** The entry as one or more dictionaries (`/Function` and `/Functions` may be either). */
  dicts(key: string): DictView[];
  /** Sample data of a type 0 function. */
  bytes(): Uint8Array | null;
  /** Source of a type 4 (PostScript calculator) function. */
  code?(): string | null;
}

/* -------------------------------- functions ------------------------------- */

export interface ShadeFn {
  inputs: number;
  /** Rough work of one evaluation, for the caller's budget. */
  cost: number;
  eval(x: readonly number[]): number[];
}

const MAX_FUNCTIONS = 1024;
const MAX_FN_DEPTH = 8;
const clamp = (v: number, a: number, b: number): number => (Number.isFinite(v) ? Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b)) : a);
const lerp = (x: number, a: number, b: number, c: number, d: number): number => (b === a ? c : c + ((x - a) * (d - c)) / (b - a));

/** A PDF / PostScript function dictionary, or null when it is unsupported or damaged. */
export function makeFunction(d: DictView, seen = { n: 0 }, depth = 0): ShadeFn | null {
  if (++seen.n > MAX_FUNCTIONS || depth > MAX_FN_DEPTH) return null;
  const domain = d.nums("Domain") ?? [0, 1];
  const inputs = domain.length >> 1;
  if (inputs < 1) return null;
  const range = d.nums("Range");
  const input = (x: readonly number[], i: number) => clamp(x[i] ?? 0, domain[2 * i]!, domain[2 * i + 1]!);
  const output = (y: number[]) => (range ? y.slice(0, range.length >> 1).map((v, i) => clamp(v, range[2 * i]!, range[2 * i + 1]!)) : y);
  switch (d.num("FunctionType")) {
    case 0:
      return sampled(d, domain, range, input);
    case 2: {
      const c0 = d.nums("C0") ?? [0];
      const c1 = d.nums("C1") ?? [1];
      const n = d.num("N") ?? 1;
      return {
        inputs: 1,
        cost: c0.length,
        eval: (x) => {
          const t = Math.pow(input(x, 0), n);
          const k = Number.isFinite(t) ? t : 0;
          return output(c0.map((v, i) => v + k * ((c1[i] ?? v) - v)));
        },
      };
    }
    case 3: {
      const fns = d.dicts("Functions").map((f) => makeFunction(f, seen, depth + 1));
      const bounds = d.nums("Bounds") ?? [];
      const encode = d.nums("Encode") ?? [];
      if (!fns.length || fns.some((f) => !f) || bounds.length < fns.length - 1) return null;
      const [d0, d1] = [domain[0]!, domain[1]!];
      return {
        inputs: 1,
        cost: fns.length + Math.max(...fns.map((f) => f!.cost)),
        eval: (x) => {
          const t = input(x, 0);
          let k = 0;
          while (k < fns.length - 1 && t >= bounds[k]!) k++;
          const a = k === 0 ? d0 : bounds[k - 1]!;
          const b = k === fns.length - 1 ? d1 : bounds[k]!;
          return output(fns[k]!.eval([lerp(t, a, b, encode[2 * k] ?? 0, encode[2 * k + 1] ?? 1)]));
        },
      };
    }
    case 4: {
      const prog = d.code ? compileCalculator(d.code() ?? "") : null;
      if (!prog || !range) return null;
      const outs = range.length >> 1;
      return {
        inputs,
        cost: prog.size,
        eval: (x) => {
          const st = prog.run(Array.from({ length: inputs }, (_, i) => input(x, i)));
          const y = st.slice(-outs);
          while (y.length < outs) y.unshift(0);
          return output(y);
        },
      };
    }
    default:
      return null;
  }
}

function sampled(d: DictView, domain: number[], range: number[] | null, input: (x: readonly number[], i: number) => number): ShadeFn | null {
  const m = domain.length >> 1;
  const size = d.nums("Size");
  const bits = d.num("BitsPerSample") ?? 0;
  const data = d.bytes();
  if (!range || !data || !size || size.length < m || m > 4 || ![1, 2, 4, 8, 12, 16, 24, 32].includes(bits)) return null;
  if (size.some((s) => !Number.isInteger(s) || s < 1)) return null;
  const n = range.length >> 1;
  const total = size.slice(0, m).reduce((a, b) => a * b, 1);
  if (n < 1 || n > 64 || total * n * bits > data.length * 8) return null;
  const encode = d.nums("Encode") ?? size.flatMap((s) => [0, s - 1]);
  const decode = d.nums("Decode") ?? range;
  const max = 2 ** bits - 1;
  const sample = (i: number): number => {
    let v = 0;
    let bit = i * bits;
    for (let left = bits; left > 0; ) {
      const take = Math.min(left, 8 - (bit & 7));
      v = v * 2 ** take + (((data[bit >> 3] ?? 0) >> (8 - (bit & 7) - take)) & ((1 << take) - 1));
      bit += take;
      left -= take;
    }
    return v / max;
  };
  return {
    inputs: m,
    cost: n * 2 ** m,
    eval: (x) => {
      const base: number[] = [];
      const frac: number[] = [];
      for (let i = 0; i < m; i++) {
        const e = clamp(lerp(input(x, i), domain[2 * i]!, domain[2 * i + 1]!, encode[2 * i] ?? 0, encode[2 * i + 1] ?? size[i]! - 1), 0, size[i]! - 1);
        base.push(Math.min(Math.floor(e), Math.max(0, size[i]! - 2)));
        frac.push(e - base[i]!);
      }
      const out = new Array<number>(n).fill(0);
      for (let corner = 0; corner < 1 << m; corner++) {
        let w = 1;
        let at = 0;
        let stride = 1;
        for (let i = 0; i < m; i++) {
          const up = (corner >> i) & 1;
          w *= up ? frac[i]! : 1 - frac[i]!;
          at += Math.min(base[i]! + up, size[i]! - 1) * stride;
          stride *= size[i]!;
        }
        if (w > 0) for (let j = 0; j < n; j++) out[j]! += w * sample(at * n + j);
      }
      return out.map((v, j) => clamp(lerp(v, 0, 1, decode[2 * j] ?? 0, decode[2 * j + 1] ?? 1), range[2 * j]!, range[2 * j + 1]!));
    },
  };
}

/* PostScript calculator functions: arithmetic and `if` / `ifelse`, no loops - one run costs at most the program's length. */
type CalcStep = number | string | { a: CalcStep[]; b?: CalcStep[] };
const MAX_CALC = 4000;

function compileCalculator(src: string): { size: number; run(x: number[]): number[] } | null {
  const toks = src.slice(0, 200_000).match(/[{}]|[^\s{}]+/g) ?? [];
  if (toks.length > MAX_CALC || toks[0] !== "{") return null;
  let p = 1;
  const block = (depth: number): CalcStep[] | null => {
    const out: CalcStep[] = [];
    while (p < toks.length) {
      const t = toks[p++]!;
      if (t === "}") return out;
      if (t === "{") {
        const a = depth < 32 ? block(depth + 1) : null;
        if (!a) return null;
        if (toks[p] === "if") {
          p++;
          out.push({ a });
        } else if (toks[p] === "{") {
          p++;
          const b = block(depth + 1);
          if (!b || toks[p++] !== "ifelse") return null;
          out.push({ a, b });
        } else return null;
      } else {
        const v = Number(t);
        out.push(Number.isFinite(v) ? v : t);
      }
    }
    return null;
  };
  const prog = block(0);
  if (!prog) return null;
  return {
    size: toks.length,
    run: (x) => {
      const st = x.slice();
      const exec = (steps: CalcStep[]): void => {
        for (const s of steps) {
          if (typeof s === "number") st.push(s);
          else if (typeof s === "string") calcOp(s, st);
          else {
            const c = st.pop() ?? 0;
            if (c) exec(s.a);
            else if (s.b) exec(s.b);
          }
          if (st.length > 200) st.length = 200;
        }
      };
      exec(prog);
      return st.map((v) => (Number.isFinite(v) ? v : 0));
    },
  };
}

function calcOp(op: string, st: number[]): void {
  const pop = () => st.pop() ?? 0;
  const un = (f: (a: number) => number) => void st.push(f(pop()));
  const bin = (f: (a: number, b: number) => number) => {
    const b = pop();
    st.push(f(pop(), b));
  };
  const D = Math.PI / 180;
  switch (op) {
    case "abs": return un(Math.abs);
    case "neg": return un((a) => -a);
    case "ceiling": return un(Math.ceil);
    case "floor": return un(Math.floor);
    case "round": return un((a) => Math.floor(a + 0.5));
    case "truncate": case "cvi": return un(Math.trunc);
    case "cvr": return;
    case "sqrt": return un((a) => Math.sqrt(Math.max(0, a)));
    case "sin": return un((a) => Math.sin(a * D));
    case "cos": return un((a) => Math.cos(a * D));
    case "ln": return un(Math.log);
    case "log": return un(Math.log10);
    case "not": return un((a) => (a === 0 || a === 1 ? 1 - a : ~a));
    case "add": return bin((a, b) => a + b);
    case "sub": return bin((a, b) => a - b);
    case "mul": return bin((a, b) => a * b);
    case "div": return bin((a, b) => (b ? a / b : 0));
    case "idiv": return bin((a, b) => (b ? Math.trunc(a / b) : 0));
    case "mod": return bin((a, b) => (b ? a % b : 0));
    case "exp": return bin((a, b) => Math.pow(a, b));
    case "atan": return bin((a, b) => ((Math.atan2(a, b) / D) + 360) % 360);
    case "bitshift": return bin((a, b) => (b >= 0 ? a << b : a >> -b));
    case "and": return bin((a, b) => a & b);
    case "or": return bin((a, b) => a | b);
    case "xor": return bin((a, b) => a ^ b);
    case "eq": return bin((a, b) => +(a === b));
    case "ne": return bin((a, b) => +(a !== b));
    case "gt": return bin((a, b) => +(a > b));
    case "ge": return bin((a, b) => +(a >= b));
    case "lt": return bin((a, b) => +(a < b));
    case "le": return bin((a, b) => +(a <= b));
    case "true": st.push(1); return;
    case "false": st.push(0); return;
    case "pop": pop(); return;
    case "exch": {
      const b = pop();
      const a = pop();
      st.push(b, a);
      return;
    }
    case "dup": st.push(st[st.length - 1] ?? 0); return;
    case "copy": {
      const n = pop();
      if (n > 0 && n <= st.length && n <= 100) st.push(...st.slice(-n));
      return;
    }
    case "index": {
      const n = pop();
      st.push(st[st.length - 1 - n] ?? 0);
      return;
    }
    case "roll": {
      const j = Math.trunc(pop());
      const n = Math.trunc(pop());
      if (n > 0 && n <= st.length) {
        const part = st.splice(st.length - n, n);
        const k = ((j % n) + n) % n;
        st.push(...part.slice(n - k), ...part.slice(0, n - k));
      }
      return;
    }
  }
}

/* -------------------------------- shadings -------------------------------- */

export interface Shading {
  kind: "axial" | "radial";
  coords: number[];
  extend: [boolean, boolean];
  /** Colours at equal steps over the shading's domain. */
  lut: Rgb[];
  /** Shading space -> page points. */
  toPage: ShadeMat;
  /** Page points -> shading space. */
  fromPage: ShadeMat;
  /** Clip box in shading space. */
  bbox?: [number, number, number, number];
  /** Painted where the shading itself is not (shading patterns only). */
  background?: Rgb;
}

const LUT = 256;

/** Reads a type 2 or 3 shading; null for the others (mesh and function-based) and for damaged ones. */
export function makeShading(d: DictView, toPage: ShadeMat, toRgb: (c: number[]) => Rgb): Shading | null {
  const type = d.num("ShadingType");
  const coords = d.nums("Coords");
  if ((type !== 2 && type !== 3) || !coords || coords.length !== (type === 2 ? 4 : 6) || !coords.every(Number.isFinite)) return null;
  const placed = matrices(toPage);
  if (!placed) return null;
  const seen = { n: 0 };
  const fns = d.dicts("Function").map((f) => makeFunction(f, seen));
  if (!fns.length || fns.length > 32 || fns.some((f) => !f || f.inputs !== 1)) return null;
  const dom = d.nums("Domain") ?? [0, 1];
  const lut = Array.from({ length: LUT }, (_, i) => {
    const t = [dom[0]! + ((dom[1]! - dom[0]!) * i) / (LUT - 1)];
    return toRgb(fns.length === 1 ? fns[0]!.eval(t) : fns.map((f) => f!.eval(t)[0] ?? 0)).map((v) => clamp(v, 0, 1)) as Rgb;
  });
  const ext = d.bools("Extend");
  const bb = d.nums("BBox");
  const bg = d.nums("Background");
  return {
    kind: type === 2 ? "axial" : "radial",
    coords,
    extend: [ext?.[0] === true, ext?.[1] === true],
    lut,
    ...placed,
    ...(bb && bb.length === 4 && bb.every(Number.isFinite) ? { bbox: [Math.min(bb[0]!, bb[2]!), Math.min(bb[1]!, bb[3]!), Math.max(bb[0]!, bb[2]!), Math.max(bb[1]!, bb[3]!)] as [number, number, number, number] } : {}),
    ...(bg ? { background: toRgb(bg) } : {}),
  };
}

function matrices(toPage: ShadeMat): Pick<Shading, "toPage" | "fromPage"> | null {
  const [a, b, c, d, x, y] = toPage;
  const det = a * d - b * c;
  if (!toPage.every(Number.isFinite) || !(Math.abs(det) > 1e-14)) return null;
  return { toPage, fromPage: [d / det, -b / det, -c / det, a / det, (c * y - d * x) / det, (b * x - a * y) / det] };
}

/** The same shading placed by another matrix (its colours need no second look). */
export function placeShading(s: Shading, toPage: ShadeMat): Shading | null {
  const m = matrices(toPage);
  return m && { ...s, ...m };
}

const apply = (m: ShadeMat, x: number, y: number): Point => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });

/** The mean colour, for things a gradient cannot paint (strokes, text). */
export function averageColor(s: Shading): Rgb {
  const sum = s.lut.reduce<Rgb>((a, c) => [a[0] + c[0], a[1] + c[1], a[2] + c[2]], [0, 0, 0]);
  return [sum[0] / s.lut.length, sum[1] / s.lut.length, sum[2] / s.lut.length];
}

/** The colour at a page point; null where the shading paints nothing. */
export function shadingColorAt(s: Shading, px: number, py: number): Rgb | null {
  const p = apply(s.fromPage, px, py);
  const c = s.coords;
  let t: number | null = null;
  if (s.kind === "axial") {
    const dx = c[2]! - c[0]!;
    const dy = c[3]! - c[1]!;
    const l2 = dx * dx + dy * dy;
    t = l2 > 0 ? ((p.x - c[0]!) * dx + (p.y - c[1]!) * dy) / l2 : null;
    if (t !== null && ((t < 0 && !s.extend[0]) || (t > 1 && !s.extend[1]))) t = null;
  } else {
    // The largest s whose circle (centre and radius interpolated between the two) passes through the point.
    const [x0, y0, r0, x1, y1, r1] = c as [number, number, number, number, number, number];
    const [dx, dy, dr] = [x1 - x0, y1 - y0, r1 - r0];
    const [qx, qy] = [p.x - x0, p.y - y0];
    const A = dx * dx + dy * dy - dr * dr;
    const B = qx * dx + qy * dy + r0 * dr;
    const C = qx * qx + qy * qy - r0 * r0;
    let roots: number[] = [];
    if (Math.abs(A) < 1e-12 * (dx * dx + dy * dy + dr * dr)) roots = B ? [C / (2 * B)] : [];
    else {
      const disc = B * B - A * C;
      if (disc >= 0) {
        const q = Math.sqrt(disc);
        roots = [(B + q) / A, (B - q) / A].sort((a, b) => b - a);
      }
    }
    for (const r of roots) {
      if (r0 + r * dr < 0 || (r < 0 && !s.extend[0]) || (r > 1 && !s.extend[1])) continue;
      t = r;
      break;
    }
  }
  if (t === null || !Number.isFinite(t)) return s.background ?? null;
  return s.lut[Math.round(clamp(t, 0, 1) * (s.lut.length - 1))]!;
}

/**
 * Paths (page points) the shading is confined to, beyond the clip: its `/BBox`, and where it stops when it does not
 * extend past its ends. A background paints everywhere, so there is no limit then.
 */
export function shadingLimits(s: Shading): SubPath[] {
  const out: SubPath[] = [];
  const quad = (pts: Point[]): SubPath => {
    const q = pts.map((p) => apply(s.toPage, p.x, p.y));
    return { x0: q[0]!.x, y0: q[0]!.y, segs: q.slice(1).map((p) => ({ k: "L", x: p.x, y: p.y })), closed: true };
  };
  if (s.bbox) {
    const b = rectSubPath({ x0: s.bbox[0], y0: s.bbox[1], x1: s.bbox[2], y1: s.bbox[3] });
    out.push(quad([{ x: b.x0, y: b.y0 }, ...b.segs.map((g) => (g.k === "L" ? { x: g.x, y: g.y } : { x: g.x3, y: g.y3 }))]));
  }
  if (s.background || (s.extend[0] && s.extend[1])) return out;
  const c = s.coords;
  if (s.kind === "axial") {
    const dx = c[2]! - c[0]!;
    const dy = c[3]! - c[1]!;
    const l = Math.hypot(dx, dy);
    if (!(l > 0)) return out;
    // Far enough to pass any page, near enough for the clip arithmetic.
    const far = 1e5 / Math.sqrt(Math.abs(s.toPage[0] * s.toPage[3] - s.toPage[1] * s.toPage[2]));
    const [ux, uy] = [dx / l, dy / l];
    const at = (along: number, across: number): Point => ({ x: c[0]! + ux * along - uy * across, y: c[1]! + uy * along + ux * across });
    const a = s.extend[0] ? -far : 0;
    const b = s.extend[1] ? l + far : l;
    out.push(quad([at(a, -far), at(b, -far), at(b, far), at(a, far)]));
  } else if (!s.extend[1]) {
    // One circle inside the other (the usual radial gradient): it ends at the larger one.
    const [x0, y0, r0, x1, y1, r1] = c as [number, number, number, number, number, number];
    const [x, y, r] = r1 >= r0 ? [x1, y1, r1] : [x0, y0, r0];
    if (Math.hypot(x1 - x0, y1 - y0) <= Math.abs(r1 - r0) + 1e-9 && r > 0 && (r1 >= r0 || !s.extend[0])) {
      const k = 0.5522847498307936 * r;
      const m = (px: number, py: number) => apply(s.toPage, px, py);
      const start = m(x + r, y);
      const seg = (a: Point, b: Point, e: Point): SubPath["segs"][number] => ({ k: "C", x1: a.x, y1: a.y, x2: b.x, y2: b.y, x3: e.x, y3: e.y });
      out.push({
        x0: start.x,
        y0: start.y,
        closed: true,
        segs: [
          seg(m(x + r, y + k), m(x + k, y + r), m(x, y + r)),
          seg(m(x - k, y + r), m(x - r, y + k), m(x - r, y)),
          seg(m(x - r, y - k), m(x - k, y - r), m(x, y - r)),
          seg(m(x + k, y - r), m(x + r, y - k), start),
        ],
      });
    }
  }
  return out;
}

/* ------------------------------ the closest hatch ------------------------- */

/** Share of the second colour a gradient of [black, white] shows at a point: how `gradientSpec` mixes, as a number. */
function mixAt(spec: GradientSpec, x: number, y: number): number {
  let t: number;
  if (spec.kind === "linear") {
    const dx = spec.x2 - spec.x1;
    const dy = spec.y2 - spec.y1;
    t = ((x - spec.x1) * dx + (y - spec.y1) * dy) / (dx * dx + dy * dy || 1);
  } else {
    // Circles from the focus (radius 0) to the rim.
    const [dx, dy] = [spec.cx - spec.fx, spec.cy - spec.fy];
    const [qx, qy] = [x - spec.fx, y - spec.fy];
    const A = dx * dx + dy * dy - spec.r * spec.r;
    const B = qx * dx + qy * dy;
    const C = qx * qx + qy * qy;
    t = A < 0 ? (B - Math.sqrt(Math.max(0, B * B - A * C))) / A : 1;
  }
  t = clamp(t, 0, 1);
  const st = spec.stops;
  let i = 1;
  while (i < st.length - 1 && t > st[i]!.t) i++;
  const w = (k: number) => (st[k]!.color === "#ffffff" ? 1 : 0);
  return lerp(t, st[i - 1]!.t, st[i]!.t, w(i - 1), w(i));
}

export interface ShadingPaint {
  paint: HatchPaint;
  /** How true the paint is: the gradient itself, a simpler gradient, or only its average colour. */
  match: "exact" | "simplified" | "average";
}

const GRID = 16;

/** The paint for `loops` (world mm) that comes closest to the shading; `toPagePt` maps mm to page points. Null when nothing is painted there. */
export function shadingPaint(s: Shading, loops: readonly HatchLoop[], toPagePt: (p: Point) => Point): ShadingPaint | null {
  const rings = loops.map((l) => loopPolygon(l, 0.05)).filter((r) => r.length >= 3);
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const r of rings) for (const p of r) {
    box.minX = Math.min(box.minX, p.x);
    box.minY = Math.min(box.minY, p.y);
    box.maxX = Math.max(box.maxX, p.x);
    box.maxY = Math.max(box.maxY, p.y);
  }
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  const inside: { x: number; y: number; c: Rgb }[] = [];
  const all: { x: number; y: number; c: Rgb }[] = [];
  for (let j = 0; j < GRID; j++) {
    const y = box.minY + (h * (j + 0.5)) / GRID;
    const xs: number[] = [];
    for (const r of rings) for (let i = 0, k = r.length - 1; i < r.length; k = i++) {
      const [a, b] = [r[k]!, r[i]!];
      if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
    for (let i = 0; i < GRID; i++) {
      const x = box.minX + (w * (i + 0.5)) / GRID;
      const q = toPagePt({ x, y });
      const c = shadingColorAt(s, q.x, q.y);
      if (!c) continue;
      all.push({ x, y, c });
      if (xs.reduce((n, v) => (v > x ? n + 1 : n), 0) % 2 === 1) inside.push({ x, y, c });
    }
  }
  const pts = inside.length >= 8 ? inside : all;
  if (!pts.length) return null;

  // One colour everywhere is the baseline every gradient has to beat.
  const n = pts.length;
  const mean = [0, 1, 2].map((k) => pts.reduce((t, p) => t + p.c[k]!, 0) / n) as Rgb;
  const flat = Math.sqrt(pts.reduce((t, p) => t + p.c.reduce((u, v, k) => u + (v - mean[k]!) ** 2, 0), 0) / n / 3);
  const hex = (c: readonly number[]) => toHex({ r: c[0]! * 255, g: c[1]! * 255, b: c[2]! * 255, a: 1 });
  const solid: HatchPaint = { kind: "solid", color: hex(mean) };
  if (flat < 0.004) return { paint: solid, match: "exact" };

  let best: { err: number; paint: Extract<HatchPaint, { kind: "gradient" }> } | null = null;
  const attempt = (name: GradientName, angle: number, shift?: number) => {
    const shape = { angle, ...(shift !== undefined ? { centered: false, shift } : {}) };
    const spec = gradientSpec({ kind: "gradient", name, colors: ["#000000", "#ffffff"], ...shape }, box);
    if (!spec) return;
    // Least squares for the two colours: colour(p) = c1 (1 - w) + c2 w.
    const ws = pts.map((p) => mixAt(spec, p.x, p.y));
    let [saa, sab, sbb] = [0, 0, 0];
    for (const v of ws) {
      saa += (1 - v) * (1 - v);
      sab += (1 - v) * v;
      sbb += v * v;
    }
    const det = saa * sbb - sab * sab;
    if (!(det > 1e-9 * n * n)) return;
    const c1: number[] = [];
    const c2: number[] = [];
    let err = 0;
    for (let k = 0; k < 3; k++) {
      let [ya, yb] = [0, 0];
      pts.forEach((p, i) => {
        ya += p.c[k]! * (1 - ws[i]!);
        yb += p.c[k]! * ws[i]!;
      });
      const a = clamp((ya * sbb - yb * sab) / det, 0, 1);
      const b = clamp((yb * saa - ya * sab) / det, 0, 1);
      c1.push(a);
      c2.push(b);
      pts.forEach((p, i) => (err += (p.c[k]! - a * (1 - ws[i]!) - b * ws[i]!) ** 2));
    }
    err = Math.sqrt(err / n / 3);
    // The simplest shape (tried first) wins unless a later one is really closer.
    if (!best || err < best.err - 0.002) best = { err, paint: { kind: "gradient", name, colors: [hex(c1), hex(c2)], ...shape } };
  };

  const deg = (x: number, y: number) => Math.round(((Math.atan2(y, x) * 180) / Math.PI) * 1e4) / 1e4;
  const c = s.coords;
  if (s.kind === "axial") {
    // Lines of equal colour stay straight under the page matrix, but not square to the mapped axis: take the gradient of t.
    const [dx, dy] = [c[2]! - c[0]!, c[3]! - c[1]!];
    const m = s.fromPage;
    const angle = deg(m[0] * dx + m[1] * dy, m[2] * dx + m[3] * dy);
    attempt("LINEAR", angle);
    attempt("CYLINDER", angle);
    for (let k = -9; k <= 9; k++) if (k) attempt("CYLINDER", angle, k / 10);
  } else {
    const small = c[2]! <= c[5]! ? 0 : 3;
    const f = apply(s.toPage, c[small]!, c[small + 1]!);
    const mid = toPagePt({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 });
    const off = Math.hypot(mid.x - f.x, mid.y - f.y) > 1e-6;
    const angle = off ? deg(mid.x - f.x, mid.y - f.y) : 0;
    attempt("SPHERICAL", 0);
    if (off) {
      for (const k of [0.2, 0.4, 0.6, 0.8]) attempt("SPHERICAL", angle, k);
      attempt("HEMISPHERICAL", angle);
      attempt("CURVED", angle);
      attempt("LINEAR", angle);
    }
  }
  const won = best as { err: number; paint: Extract<HatchPaint, { kind: "gradient" }> } | null;
  if (won && won.err < 0.03) return { paint: won.paint, match: "exact" };
  if (won && won.err < flat * 0.8) return { paint: won.paint, match: "simplified" };
  return { paint: solid, match: "average" };
}
