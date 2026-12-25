import { shownText } from "../dimensions/context";
import { entityOpacity, explodeDimensionsKeepingTransparency } from "../transparency";
import { inDrawOrder, layerRuns } from "../drawOrder";
/**
 * F-02 / SV-08 — EPS writer. DSC-conformant (`%!PS-Adobe-3.0 EPSF-3.0`,
 * `%%BoundingBox`/`%%HiResBoundingBox`, LanguageLevel 2) plain PostScript that
 * Illustrator, Inkscape, CorelDRAW and this package's own importer read.
 *
 * Geometry is exact where PostScript can say it: lines/polylines as `lineto`,
 * arcs and bulges as Béziers of at most 45° (radial error ≈ 4e-6 of the radius),
 * ellipses as Béziers, splines as their Bézier pieces, circles as four. Units:
 * 1 pt = 25.4/72 mm; the drawing is translated so its lower-left corner sits
 * at (0,0) — `%%SketchorOrigin` records the offset in mm so a round trip
 * through Sketchor puts it back. Hatches come from the same `hatchArt` as SVG
 * and PDF: pattern lines as strokes, gradients as `shfill`; pictures go in as
 * they are (JPEG) or Flate-compressed. PostScript has no transparency, so it is
 * blended toward white. Gradients and Flate need LanguageLevel 3, which the
 * header then declares. Optional DOS binary header with a TIFF
 * preview ({@link entitiesToEpsFile}, off by default) for old DTP software.
 */
import type { Entity, HatchEntity, ImageEntity, PolylineEntity } from "../entities";
import { layerOf, ownColor } from "../entities";
import type { Point } from "../geometry";
import { arcSweep, bulgeToArc } from "../geometry";
import { kindTessellate } from "../kinds/registry";
import { builtinLinetype, effectiveLtscale } from "../linetypes";
import { bezierPieces } from "../nurbs";
import { ellipsePointAt, ellipseSweep, minorAxisOf } from "../ellipse";
import { blendWithWhite, hatchArt } from "../hatch/render";
import { embeddableImage, orientationMatrix } from "../image/codec";
import { deflate } from "../image/deflate";
import { boundsOf } from "../dxf";
import { withLoadedFontLettering } from "../textOutline";
import { channelsOf, filteredRows } from "./png";

const PT_PER_MM = 72 / 25.4;
const MAX_SEG = Math.PI / 4;

export interface EpsExportOptions {
  title?: string;
  creator?: string;
  /** Stroke width for entities without a lineweight, in mm (default hairline 0.1). */
  defaultLineweight?: number;
  /** Page margin around the geometry, in mm (default 0). */
  margin?: number;
  /** D-01: the drawing's text styles; a text whose style names a loaded TrueType / SHX font is written as that lettering. */
  textStyles?: readonly { name: string; font: string }[];
  /** Prepend a DOS binary header with a TIFF preview — {@link entitiesToEpsFile} only. */
  tiffPreview?: boolean;
  /** Longest side of the preview, in pixels (default 256). */
  previewSize?: number;
}

const f6 = (v: number): string => {
  const s = (Math.round(v * 1e6) / 1e6).toString();
  return s === "-0" ? "0" : s;
};

const hexRgb = (c: string | undefined): [number, number, number] | null => {
  if (!c) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (m) {
    const n = parseInt(m[1], 16);
    return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const s = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c.trim());
  return s ? [parseInt(s[1] + s[1], 16) / 255, parseInt(s[2] + s[2], 16) / 255, parseInt(s[3] + s[3], 16) / 255] : null;
};

const psString = (s: string): string => "(" + s.replace(/[\\()]/g, (c) => "\\" + c).replace(/[^\x20-\x7e]/g, "?") + ")";

/** ASCII85 in lines of 75 characters, with its `~>`. */
export function encodeAscii85(b: Uint8Array): string {
  const lines: string[] = [];
  let line = "";
  for (let i = 0; i < b.length; i += 4) {
    const n = Math.min(4, b.length - i);
    let v = b[i]! * 16777216 + (b[i + 1] ?? 0) * 65536 + (b[i + 2] ?? 0) * 256 + (b[i + 3] ?? 0);
    if (v === 0 && n === 4) line += "z";
    else {
      let g = "";
      for (let k = 0; k < 5; k++) {
        g = String.fromCharCode(33 + (v % 85)) + g;
        v = Math.floor(v / 85);
      }
      line += g.slice(0, n + 1);
    }
    if (line.length >= 75) {
      lines.push(line);
      line = "";
    }
  }
  // A line that starts with "%" reads as a comment to naive tools.
  return [...lines, line].map((l) => (l.startsWith("%") ? " " + l : l)).join("\n") + "~>";
}

/** Cubic Bézier pieces of an arc from angle `a0` sweeping `sweep` (signed). */
function arcBeziers(c: Point, r: number, a0: number, sweep: number): [Point, Point, Point][] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / MAX_SEG - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: [Point, Point, Point][] = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + i * step;
    const b = a + step;
    out.push([
      { x: c.x + r * (Math.cos(a) - k * Math.sin(a)), y: c.y + r * (Math.sin(a) + k * Math.cos(a)) },
      { x: c.x + r * (Math.cos(b) + k * Math.sin(b)), y: c.y + r * (Math.sin(b) - k * Math.cos(b)) },
      { x: c.x + r * Math.cos(b), y: c.y + r * Math.sin(b) },
    ]);
  }
  return out;
}

/** Path as `[op, points]` steps in mm; `closed` when it ends with closepath. */
type Step = { op: "m"; p: Point } | { op: "l"; p: Point } | { op: "c"; p1: Point; p2: Point; p3: Point };
interface Sub {
  steps: Step[];
  closed: boolean;
}

function ellipseSubs(e: Extract<Entity, { type: "ellipse" }>): Sub[] {
  const sweep = ellipseSweep(e);
  const full = sweep >= Math.PI * 2 - 1e-9;
  const n = Math.max(1, Math.ceil(sweep / MAX_SEG - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4);
  const major = e.majorAxis;
  const minor = minorAxisOf(e);
  const at = (t: number, sgn: number): Point => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    // point + sgn*k*tangent, tangent = d/dt (major cos + minor sin)
    return {
      x: e.center.x + major.x * c + minor.x * s + sgn * k * (-major.x * s + minor.x * c),
      y: e.center.y + major.y * c + minor.y * s + sgn * k * (-major.y * s + minor.y * c),
    };
  };
  const steps: Step[] = [{ op: "m", p: ellipsePointAt(e, e.start) }];
  for (let i = 0; i < n; i++) {
    const a = e.start + i * step;
    const b = a + step;
    steps.push({ op: "c", p1: at(a, 1), p2: at(b, -1), p3: ellipsePointAt(e, b) });
  }
  return [{ steps, closed: full }];
}

/** Subpaths (mm) for one entity, or null when it is drawn another way (text, hatch, point). */
function subpathsOf(e: Entity): Sub[] | null {
  switch (e.type) {
    case "line":
      return e.infinite ? [] : [{ steps: [{ op: "m", p: e.a }, { op: "l", p: e.b }], closed: false }];
    case "circle": {
      const steps: Step[] = [{ op: "m", p: { x: e.center.x + e.radius, y: e.center.y } }];
      for (const [p1, p2, p3] of arcBeziers(e.center, e.radius, 0, Math.PI * 2)) steps.push({ op: "c", p1, p2, p3 });
      return [{ steps, closed: true }];
    }
    case "arc": {
      const sweep = arcSweep(e.startAngle, e.endAngle, e.ccw) * (e.ccw ? 1 : -1);
      const steps: Step[] = [{ op: "m", p: { x: e.center.x + e.radius * Math.cos(e.startAngle), y: e.center.y + e.radius * Math.sin(e.startAngle) } }];
      for (const [p1, p2, p3] of arcBeziers(e.center, e.radius, e.startAngle, sweep)) steps.push({ op: "c", p1, p2, p3 });
      return [{ steps, closed: false }];
    }
    case "ellipse":
      return ellipseSubs(e);
    case "polyline": {
      const pts = e.points;
      if (pts.length < 2) return [];
      const steps: Step[] = [{ op: "m", p: pts[0] }];
      const n = e.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const arc = bulgeToArc(a, b, (e as PolylineEntity).bulges?.[i] ?? 0);
        if (!arc) {
          if (!(e.closed && i === n - 1 && Math.hypot(a.x - b.x, a.y - b.y) < 1e-12)) steps.push({ op: "l", p: b });
          continue;
        }
        const sweep = arcSweep(arc.startAngle, arc.endAngle, arc.ccw) * (arc.ccw ? 1 : -1);
        const pieces = arcBeziers(arc.center, arc.radius, arc.startAngle, sweep);
        pieces.forEach(([p1, p2, p3], k) => steps.push({ op: "c", p1, p2, p3: k === pieces.length - 1 ? b : p3 }));
      }
      return [{ steps, closed: e.closed }];
    }
    case "spline": {
      const pieces = !e.weights || e.weights.every((w) => w === 1) ? bezierPieces(e) : null;
      if (pieces && pieces.length && pieces.every((p) => p.points.length === 4)) {
        const steps: Step[] = [{ op: "m", p: pieces[0].points[0] }];
        for (const p of pieces) steps.push({ op: "c", p1: p.points[1], p2: p.points[2], p3: p.points[3] });
        return [{ steps, closed: !!e.closed }];
      }
      // rational / non-cubic / unclamped: a fine polyline instead
      const polys = kindTessellate(e, 0.005);
      return polys.filter((l) => l.length >= 2).map((l) => ({ steps: l.map((p, i) => ({ op: i === 0 ? ("m" as const) : ("l" as const), p })), closed: false }));
    }
    case "hatch":
    case "point":
    case "text":
    case "image":
    case "insert":
      return null;
  }
  return kindTessellate(e).filter((l) => l.length >= 2).map((l) => ({ steps: l.map((p, i) => ({ op: i === 0 ? ("m" as const) : ("l" as const), p })), closed: false }));
}

/** Drawing extent (mm) including text boxes and points, or null for nothing drawable. */
function extent(entities: Entity[]): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const solid = entities.filter((e) => !(e.type === "line" && e.infinite));
  const b = boundsOf(solid);
  return b ? { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY } : null;
}

/** The EPS text for `entities` (inserts must already be flattened — see `flattenInserts`). */
export function entitiesToEps(entitiesIn: Entity[], opts: EpsExportOptions = {}): string {
  const entities = withLoadedFontLettering(explodeDimensionsKeepingTransparency(inDrawOrder(entitiesIn)), opts.textStyles);
  const ext = extent(entities) ?? { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const margin = opts.margin ?? 0;
  const ox = ext.minX - margin;
  const oy = ext.minY - margin;
  const wMm = ext.maxX - ext.minX + 2 * margin;
  const hMm = ext.maxY - ext.minY + 2 * margin;
  const W = wMm * PT_PER_MM;
  const H = hMm * PT_PER_MM;
  const X = (p: Point): string => f6((p.x - ox) * PT_PER_MM);
  const Y = (p: Point): string => f6((p.y - oy) * PT_PER_MM);
  const out: string[] = [];
  const P = (s: string) => out.push(s);

  P("%!PS-Adobe-3.0 EPSF-3.0");
  P(`%%Creator: ${opts.creator ?? "Sketchor"}`);
  P(`%%Title: ${(opts.title ?? "drawing").replace(/[\r\n]/g, " ")}`);
  P(`%%BoundingBox: 0 0 ${Math.ceil(W - 1e-9)} ${Math.ceil(H - 1e-9)}`);
  P(`%%HiResBoundingBox: 0 0 ${f6(W)} ${f6(H)}`);
  P(`%%SketchorOrigin: ${f6(ox)} ${f6(oy)} mm`);
  const levelAt = out.length;
  P("%%LanguageLevel: 2");
  P("%%Pages: 1");
  P("%%EndComments");
  P("%%BeginProlog");
  P("/m {moveto} bind def /l {lineto} bind def /c {curveto} bind def /h {closepath} bind def");
  P("/S {stroke} bind def /F {fill} bind def /EF {eofill} bind def /rg {setrgbcolor} bind def /lw {setlinewidth} bind def");
  P("%%EndProlog");
  P("%%Page: 1 1");
  P("0 setlinecap 0 setlinejoin 10 setmiterlimit");

  let level = 2;
  const defLw = opts.defaultLineweight ?? 0.1;
  const setStroke = (e: Entity) => {
    const c = hexRgb((e as { color?: string }).color) ?? [0, 0, 0];
    const lw = (e as { lineweight?: number }).lineweight;
    P(`${f6(c[0])} ${f6(c[1])} ${f6(c[2])} rg ${f6((lw && lw > 0 ? lw : defLw) * PT_PER_MM)} lw`);
    const lt = builtinLinetype((e as { linetype?: string }).linetype);
    const k = effectiveLtscale(1, e);
    if (lt.pattern.length) P(`[${lt.pattern.map((v) => f6(Math.abs(v) * k * PT_PER_MM)).join(" ")}] 0 setdash`);
    else P("[] 0 setdash");
  };
  const pathOps = (subs: Sub[]): string => {
    const t: string[] = [];
    for (const s of subs) {
      for (const st of s.steps) {
        if (st.op === "m") t.push(`${X(st.p)} ${Y(st.p)} m`);
        else if (st.op === "l") t.push(`${X(st.p)} ${Y(st.p)} l`);
        else t.push(`${X(st.p1)} ${Y(st.p1)} ${X(st.p2)} ${Y(st.p2)} ${X(st.p3)} ${Y(st.p3)} c`);
      }
      if (s.closed) t.push("h");
    }
    return t.join("\n");
  };

  const setRgb = (color: string | undefined) => P(`${(hexRgb(color) ?? [0, 0, 0]).map(f6).join(" ")} rg`);
  const ringPath = (rings: readonly (readonly Point[])[]) => {
    P("newpath");
    for (const ring of rings) {
      ring.forEach((p, i) => P(`${X(p)} ${Y(p)} ${i === 0 ? "m" : "l"}`));
      P("h");
    }
  };
  const fillRings = (rings: readonly (readonly Point[])[], color: string) => {
    setRgb(color);
    ringPath(rings);
    P("EF");
  };
  /** Strokes `segments` a few hundred at a time: old interpreters cap the points of one path. */
  const strokeSegments = (seg: ArrayLike<number>) => {
    for (let i = 0; i + 3 < seg.length; i += 4) {
      if (i % 2000 === 0) P(i ? "S newpath" : "newpath");
      P(`${X({ x: seg[i]!, y: seg[i + 1]! })} ${Y({ x: seg[i]!, y: seg[i + 1]! })} m ${X({ x: seg[i + 2]!, y: seg[i + 3]! })} ${Y({ x: seg[i + 2]!, y: seg[i + 3]! })} l`);
    }
    P("S");
  };

  const hatch = (h: HatchEntity) => {
    const art = hatchArt(h);
    if (!art) return;
    const t = art.transparency;
    const ink = h.color ?? "#000000";
    P("gsave");
    if (art.background) fillRings(art.rings, blendWithWhite(art.background, t));
    const a = art.paint;
    if (a.kind === "solid") fillRings(art.rings, blendWithWhite(a.color, t));
    else if (a.kind === "gradient") {
      const g = a.spec;
      const rgb = (c: string) => `[${(hexRgb(blendWithWhite(c, t)) ?? [0, 0, 0]).map(f6).join(" ")}]`;
      const stops = [...g.stops].sort((p, q) => p.t - q.t);
      const parts = stops.slice(1).map((s, i) => `<< /FunctionType 2 /Domain [0 1] /C0 ${rgb(stops[i]!.color)} /C1 ${rgb(s.color)} /N 1 >>`);
      const fn = `<< /FunctionType 3 /Domain [0 1] /Functions [${parts.join(" ")}] /Bounds [${stops.slice(1, -1).map((s) => f6(s.t)).join(" ")}] /Encode [${parts.map(() => "0 1").join(" ")}] >>`;
      const pt = (x: number, y: number) => `${X({ x, y })} ${Y({ x, y })}`;
      const coords = g.kind === "linear" ? `${pt(g.x1, g.y1)} ${pt(g.x2, g.y2)}` : `${pt(g.fx, g.fy)} 0 ${pt(g.cx, g.cy)} ${f6(g.r * PT_PER_MM)}`;
      ringPath(art.rings);
      P("eoclip newpath");
      P(`<< /ShadingType ${g.kind === "linear" ? 2 : 3} /ColorSpace /DeviceRGB /Coords [${coords}] /Extend [true true]\n/Function ${fn} >> shfill`);
      level = 3;
    } else if (a.kind === "tint" && a.opacity > 0) fillRings(art.rings, blendWithWhite(ink, 1 - a.opacity * (1 - t)));
    else {
      setStroke({ ...h, color: blendWithWhite(ink, t), linetype: undefined });
      if (a.kind === "lines") {
        if (a.segments.length) strokeSegments(a.segments);
        if (a.dots.length) {
          P("1 setlinecap newpath");
          for (let i = 0; i < a.dots.length; i += 2) P(`${X({ x: a.dots[i]!, y: a.dots[i + 1]! })} ${Y({ x: a.dots[i]!, y: a.dots[i + 1]! })} m 0 0 rlineto`);
          P("S");
        }
      } else {
        ringPath(art.rings);
        P("S");
      }
    }
    P("grestore");
  };

  /** SV-03: a transparent entity in the colour it has on white paper. */
  const onWhite = (e: Entity): Entity => {
    const o = entityOpacity(e);
    if (o === 1 || e.type === "hatch" || e.type === "image") return e;
    return { ...e, color: blendWithWhite(ownColor(e) ?? "#000000", 1 - o), ...("fill" in e && e.fill ? { fill: blendWithWhite(e.fill, 1 - o) } : {}) } as Entity;
  };

  const image = (e: ImageEntity) => {
    const [c, s] = [Math.cos(e.rotation), Math.sin(e.rotation)];
    const src = embeddableImage(e.dataUrl);
    P("gsave");
    P(`[${f6(e.width * c * PT_PER_MM)} ${f6(e.width * s * PT_PER_MM)} ${f6(-e.height * s * PT_PER_MM)} ${f6(e.height * c * PT_PER_MM)} ${X(e.insert)} ${Y(e.insert)}] concat`);
    if (!src) {
      // A format core cannot read: its frame, so the place is not silently empty.
      P("0 0 0 rg 0 lw newpath 0 0 m 1 0 l 1 1 l 0 1 l h S grestore");
      return;
    }
    let [w, h, n] = [0, 0, 3];
    let filter = "";
    let data: Uint8Array;
    let decode = "";
    if (src.kind === "jpeg") {
      ({ width: w, height: h, components: n } = src.info);
      if (src.info.orientation !== 1) P(`[${orientationMatrix(src.info.orientation).join(" ")}] concat`);
      decode = Array.from({ length: n }, () => (n === 4 && src.info.adobe ? "1 0" : "0 1")).join(" ");
      filter = "/DCTDecode filter";
      data = src.bytes;
    } else {
      const im = src.image;
      [w, h] = [im.width, im.height];
      // No transparency in PostScript: on white paper.
      const px = im.rgba.slice();
      for (let i = 0; i < px.length; i += 4) {
        const a = (px[i + 3]! / 255) * entityOpacity(e);
        for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k]! * a + 255 * (1 - a));
        px[i + 3] = 255;
      }
      n = channelsOf(px);
      decode = Array.from({ length: n }, () => "0 1").join(" ");
      filter = `<< /Predictor 15 /Colors ${n} /Columns ${w} >> /FlateDecode filter`;
      data = deflate(filteredRows(w, h, n, px));
      level = 3;
    }
    P(`/${n === 1 ? "DeviceGray" : n === 4 ? "DeviceCMYK" : "DeviceRGB"} setcolorspace`);
    P(`<< /ImageType 1 /Width ${w} /Height ${h} /BitsPerComponent 8 /Decode [${decode}] /ImageMatrix [${w} 0 0 ${-h} 0 ${h}]`);
    P(`/DataSource currentfile /ASCII85Decode filter ${filter} >> image`);
    P(encodeAscii85(data));
    P("grestore");
  };

  for (const { layer, entities: list } of layerRuns(entities)) {
    P(`%%Sketchor layer: ${layer.replace(/[\r\n]/g, " ")}`);
    for (const e of list.map(onWhite)) {
      if (e.type === "hatch") {
        hatch(e);
        continue;
      }
      if (e.type === "image") {
        image(e);
        continue;
      }
      if (e.type === "text") {
        const c = hexRgb(e.color) ?? [0, 0, 0];
        P("gsave");
        P(`${f6(c[0])} ${f6(c[1])} ${f6(c[2])} rg`);
        P(`/Helvetica findfont ${f6(e.height * PT_PER_MM)} scalefont setfont`);
        const lift = e.valign === "middle" ? -0.35 * e.height * PT_PER_MM : e.valign === "top" ? -0.7 * e.height * PT_PER_MM : 0;
        P(`${X(e.at)} ${Y(e.at)} translate ${f6((e.rotation * 180) / Math.PI)} rotate 0 ${f6(lift)} moveto`);
        P(e.halign === "center" ? `${psString(shownText(e.text))} dup stringwidth pop 2 div neg 0 rmoveto show` : e.halign === "right" ? `${psString(shownText(e.text))} dup stringwidth pop neg 0 rmoveto show` : `${psString(shownText(e.text))} show`);
        P("grestore");
        continue;
      }
      if (e.type === "point") {
        P("gsave");
        setStroke(e);
        P(`newpath ${X(e.p)} ${Y(e.p)} m 0 0 rlineto S`);
        P("grestore");
        continue;
      }
      if (e.type === "insert") continue;
      const subs = subpathsOf(e);
      if (!subs || !subs.length) continue;
      const fill = (e as { fill?: string }).fill;
      const closed = subs.every((s) => s.closed);
      P("gsave");
      P("newpath");
      const body = pathOps(subs);
      if (fill && closed) {
        const fc = hexRgb(fill) ?? [0, 0, 0];
        P(body);
        P(`gsave ${f6(fc[0])} ${f6(fc[1])} ${f6(fc[2])} rg F grestore`);
      }
      setStroke(e);
      if (fill && closed) P("newpath");
      P(body);
      P("S");
      P("grestore");
    }
  }
  P("showpage");
  P("%%Trailer");
  P("%%EOF");
  out[levelAt] = `%%LanguageLevel: ${level}`;
  return out.join("\n") + "\n";
}

/* ------------------------------ TIFF preview ------------------------------ */

/** Uncompressed little-endian RGB TIFF. */
export function encodeTiffRgb(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const entries: [number, number, number, number][] = [
    [254, 4, 1, 0], [256, 4, 1, width], [257, 4, 1, height], [258, 3, 3, 0], [259, 3, 1, 1], [262, 3, 1, 2], [273, 4, 1, 0],
    [277, 3, 1, 3], [278, 4, 1, height], [279, 4, 1, rgb.length], [282, 5, 1, 0], [283, 5, 1, 0], [284, 3, 1, 1], [296, 3, 1, 2],
  ];
  const ifdAt = 8 + rgb.length + (rgb.length & 1);
  const extra = ifdAt + 2 + entries.length * 12 + 4;
  const buf = new Uint8Array(extra + 6 + 16);
  const dv = new DataView(buf.buffer);
  buf.set([0x49, 0x49, 42, 0]);
  dv.setUint32(4, ifdAt, true);
  buf.set(rgb, 8);
  dv.setUint16(ifdAt, entries.length, true);
  entries.forEach(([tag, type, count, val], i) => {
    const o = ifdAt + 2 + i * 12;
    dv.setUint16(o, tag, true);
    dv.setUint16(o + 2, type, true);
    dv.setUint32(o + 4, count, true);
    if (tag === 258) dv.setUint32(o + 8, extra, true);
    else if (tag === 273) dv.setUint32(o + 8, 8, true);
    else if (tag === 282) dv.setUint32(o + 8, extra + 6, true);
    else if (tag === 283) dv.setUint32(o + 8, extra + 14, true);
    else if (type === 3) dv.setUint16(o + 8, val, true);
    else dv.setUint32(o + 8, val, true);
  });
  for (let k = 0; k < 3; k++) dv.setUint16(extra + k * 2, 8, true);
  dv.setUint32(extra + 6, 72, true);
  dv.setUint32(extra + 10, 1, true);
  dv.setUint32(extra + 14, 72, true);
  dv.setUint32(extra + 18, 1, true);
  return buf;
}

/** A small black-on-white outline rendering of the drawing, as TIFF bytes. */
export function renderPreviewTiff(entities: Entity[], size = 256): Uint8Array {
  const flat = entities.filter((e) => !(e.type === "line" && e.infinite));
  const b = boundsOf(flat);
  const w0 = b ? Math.max(b.maxX - b.minX, 1e-9) : 1;
  const h0 = b ? Math.max(b.maxY - b.minY, 1e-9) : 1;
  const s = (size - 8) / Math.max(w0, h0);
  const W = Math.max(8, Math.round(w0 * s) + 8);
  const H = Math.max(8, Math.round(h0 * s) + 8);
  const rgb = new Uint8Array(W * H * 3).fill(255);
  const dot = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const o = (y * W + x) * 3;
    rgb[o] = rgb[o + 1] = rgb[o + 2] = 0;
  };
  if (b) {
    for (const e of flat) {
      for (const pl of kindTessellate(e)) {
        for (let i = 1; i < pl.length; i++) {
          const x0 = (pl[i - 1].x - b.minX) * s + 4;
          const y0 = H - 4 - (pl[i - 1].y - b.minY) * s;
          const x1 = (pl[i].x - b.minX) * s + 4;
          const y1 = H - 4 - (pl[i].y - b.minY) * s;
          const n = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))) + 1;
          for (let k = 0; k <= n; k++) dot(Math.round(x0 + ((x1 - x0) * k) / n), Math.round(y0 + ((y1 - y0) * k) / n));
        }
      }
    }
  }
  return encodeTiffRgb(W, H, rgb);
}

/**
 * The `.eps` file as bytes. With `tiffPreview` it carries the DOS binary
 * header (`C5 D0 D3 C6`) and a TIFF preview after the PostScript, which is
 * what old DTP software shows for the placed file; without it, plain text.
 */
export function entitiesToEpsFile(entities: Entity[], opts: EpsExportOptions = {}): Uint8Array {
  const text = entitiesToEps(entities, opts);
  const ps = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) ps[i] = text.charCodeAt(i) & 255;
  if (!opts.tiffPreview) return ps;
  const tiff = renderPreviewTiff(entities, opts.previewSize ?? 256);
  const out = new Uint8Array(30 + ps.length + tiff.length);
  const dv = new DataView(out.buffer);
  out.set([0xc5, 0xd0, 0xd3, 0xc6]);
  dv.setUint32(4, 30, true);
  dv.setUint32(8, ps.length, true);
  dv.setUint32(12, 0, true);
  dv.setUint32(16, 0, true);
  dv.setUint32(20, 30 + ps.length, true);
  dv.setUint32(24, tiff.length, true);
  dv.setUint16(28, 0xffff, true);
  out.set(ps, 30);
  out.set(tiff, 30 + ps.length);
  return out;
}
