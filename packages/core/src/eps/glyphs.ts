/**
 * Letters whose font travels inside the file, as painted regions: the outline of a glyph from any of the embedded font
 * formats (Type 1, Type 42 / TrueType, CFF) as exact path segments, and a collector that joins a run of them into as
 * few hatches as possible. Used where text cannot stay text: PostScript with its fonts embedded, and PDF text without
 * a Unicode mapping.
 */
import type { TtfContour, TtfPoint } from "../ttf";
import { subPathsBox, type ClipBox } from "./clip";
import type { SubPath } from "./paint";

type Mat = readonly [number, number, number, number, number, number];

/** What the interpreters ask of an embedded font; glyphs are numbers or names, whatever the format uses. */
export interface GlyphSource {
  /** The glyph for a character code, or null when the font has none. */
  glyph(code: number): { contours: TtfContour[]; advance: number } | null;
  /** Glyph units -> text space at size 1. */
  matrix: Mat;
}

/** A glyph's contours mapped by `m`; quadratic pieces become the cubics that draw the same curve. */
export function glyphPaths(contours: readonly TtfContour[], m: Mat): SubPath[] {
  const out: SubPath[] = [];
  const at = (p: { x: number; y: number }) => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
  const mid = (a: TtfPoint, b: TtfPoint): TtfPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  for (const c of contours) {
    if (c.length < 2) continue;
    const first = c.findIndex((p) => p.on);
    const pts = first >= 0 ? [...c.slice(first), ...c.slice(0, first)] : [mid(c[0]!, c[1]!), ...c.slice(1), c[0]!];
    const n = pts.length;
    let cur = pts[0]!;
    const s = at(cur);
    const sp: SubPath = { x0: s.x, y0: s.y, segs: [], closed: true };
    const curve = (a: { x: number; y: number }, b: { x: number; y: number }, to: TtfPoint) => {
      const [p, q, r] = [at(a), at(b), at(to)];
      sp.segs.push({ k: "C", x1: p.x, y1: p.y, x2: q.x, y2: q.y, x3: r.x, y3: r.y });
      cur = to;
    };
    for (let i = 1; i <= n; i++) {
      const p = pts[i % n]!;
      if (p.on) {
        const q = at(p);
        if (p !== cur && (i < n || p.x !== cur.x || p.y !== cur.y)) sp.segs.push({ k: "L", x: q.x, y: q.y });
        cur = p;
      } else if (p.cubic) {
        curve(p, pts[(i + 1) % n]!, pts[(i + 2) % n]!);
        i += 2;
      } else {
        const next = pts[(i + 1) % n]!;
        const to = next.on ? next : mid(p, next);
        const from = cur;
        curve({ x: from.x + (2 / 3) * (p.x - from.x), y: from.y + (2 / 3) * (p.y - from.y) }, { x: to.x + (2 / 3) * (p.x - to.x), y: to.y + (2 / 3) * (p.y - to.y) }, to);
        if (next.on) i++;
      }
    }
    if (sp.segs.length && [sp.x0, sp.y0].every(Number.isFinite)) out.push(sp);
  }
  return out;
}

/**
 * Joins glyphs into compound paths. A hatch fills by the even-odd rule, so letters that might overlap (script fonts,
 * tight kerning) must not share one: a glyph whose box meets the run's starts a new run.
 */
export class GlyphRun {
  private subs: SubPath[] = [];
  private box: ClipBox | null = null;
  constructor(private paint: (subs: SubPath[]) => void) {}

  add(subs: SubPath[]): void {
    if (!subs.length) return;
    const b = subPathsBox(subs);
    const o = this.box;
    if (o && (this.subs.length > 2000 || (b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1))) this.flush();
    this.subs.push(...subs);
    this.box = this.box ? { x0: Math.min(this.box.x0, b.x0), y0: Math.min(this.box.y0, b.y0), x1: Math.max(this.box.x1, b.x1), y1: Math.max(this.box.y1, b.y1) } : b;
  }

  flush(): void {
    const s = this.subs;
    this.subs = [];
    this.box = null;
    if (s.length) this.paint(s);
  }
}
