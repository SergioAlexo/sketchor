import type { Command } from "../commands";
import type { SketchDocument } from "../document";
import { newEntityId, type DimensionEntity, type Entity, type EntityId, type MTextEntity, type TextEntity } from "../entities";
import type { Point } from "../geometry";
import { distToSegment } from "../geometry";
import { kindBounds, kindSnaps, kindTessellate } from "../kinds/registry";
import { spaceOf } from "../layouts/types";
import { refAtPoint } from "./build";
import { formatNumber } from "./format";
import { fieldUnitFor } from "./objectFields";
import { leaderPlainText } from "./leader";
import { dimTextAt } from "./layout";
import { layoutOf } from "./resolve";
import { dimStyleOf, type DimStyle } from "./style";

/**
 * D-02c: turns a hand-made dimension - a line, a text with the length, two
 * extension lines or end marks, all loose entities as Sketchor's old dimension
 * tool and exploded drawings leave them - into one real dimension.
 *
 * It deletes what it replaces, so it only acts on what cannot be anything
 * else: the number in the text must be the line's own length to the digits
 * written, and *both* ends must carry an extension line or an arrow / tick. A
 * plain edge with its length written beside it stays what it is.
 */

export interface DimConversion {
  /** One batch, or null when nothing was converted. */
  command: Command | null;
  created: EntityId[];
  /** Texts in the selection that hold a number but were left alone. */
  skipped: number;
}

type Seg = { id: EntityId; a: Point; b: Point; e: Entity; length: number };
type Label = TextEntity | MTextEntity;

const sub = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const cross = (a: Point, b: Point): number => a.x * b.y - a.y * b.x;
const dist = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** How far (in text heights) the text may sit from its line, a mark may reach, an extension line may run past, and a gap may be. */
const NEAR = 2.5;
const MARK = 3;
const OVERSHOOT = 3;
const GAP = 1.5;

const MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, ft: 304.8, "'": 304.8 };

interface Reading {
  value: number;
  decimals: number;
  sep: string;
  /** mm per written unit, when the text names one. */
  unit?: number;
  before: string;
  after: string;
}

/** Every way to read a number out of `text` ("1 200", "1,200", "12,5 mm", "2x 50"). */
function readings(text: string): Reading[] {
  const out: Reading[] = [];
  for (const m of text.matchAll(/\d{1,3}(?:[ \u00a0,]\d{3})+(?:\.\d+)?|\d*[.,]\d+|\d+/g)) {
    const raw = m[0];
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + raw.length);
    if (/[\d.,'"/-]$/.test(before) || /^[.,/]?\d/.test(after) || /^\s*[°]/.test(after)) continue;
    if (/(?:%%[cC]|[RrØø⌀])\s*$/.test(before)) continue; // a radius or diameter is not this line's length
    const unitText = /^\s*(mm|cm|m|in|ft|"|')(?![a-z\d])/i.exec(after)?.[1]?.toLowerCase();
    const add = (numeral: string, sep: string) => {
      const value = Number(numeral);
      if (Number.isFinite(value) && value > 0) out.push({ value, decimals: numeral.split(".")[1]?.length ?? 0, sep, before, after, ...(unitText ? { unit: MM[unitText] } : {}) });
    };
    if (/^\d{1,3}(?:[ \u00a0,]\d{3})+/.test(raw)) add(raw.replace(/[ \u00a0,]/g, ""), ".");
    if (/^\d*[.,]\d+$/.test(raw)) add(raw.replace(",", "."), raw.includes(",") ? "," : ".");
    else if (/^\d+$/.test(raw)) add(raw, ".");
  }
  return out;
}

function segmentOf(e: Entity): Seg | null {
  const ends = e.type === "line" && !e.infinite ? [e.a, e.b] : e.type === "polyline" && !e.closed && e.points.length === 2 && !e.bulges?.some((b) => b !== 0) ? e.points : null;
  if (!ends) return null;
  const length = dist(ends[0], ends[1]);
  return length > 1e-6 ? { id: e.id, a: ends[0], b: ends[1], e, length } : null;
}

const contentOf = (t: Label): string => (t.type === "text" ? t.text : leaderPlainText(t.text)).trim();

function centreOf(e: Entity): Point | null {
  const b = kindBounds(e);
  return b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : null;
}

interface Found {
  label: Label;
  line: Seg;
  points: [Point, Point];
  reading: Reading;
  factor: number;
  parts: EntityId[];
}

/** The number in the text that is `length` to the digits written, and the display factor (written units per mm) it takes. */
function matchValue(all: Reading[], length: number, factors: number[]): { reading: Reading; factor: number } | null {
  const hits: { reading: Reading; factor: number }[] = [];
  for (const reading of all) {
    for (const factor of reading.unit ? [1 / reading.unit] : factors) {
      const off = Math.abs(length * factor - reading.value);
      if (off <= 0.5 * 10 ** -reading.decimals + 1e-6 && off <= 0.02 * reading.value) {
        hits.push({ reading, factor });
        break;
      }
    }
  }
  // Two different numbers that both fit: no telling which one is the measurement.
  const places = new Set(hits.map((h) => h.reading.before));
  return places.size === 1 ? hits[0] : null;
}

/**
 * Converts the hand-made dimensions among `ids`. Only selected entities are
 * read as parts of a dimension or deleted; the rest of the drawing is used to
 * tell extension lines from part edges and to attach the new dimensions.
 */
export function convertHandMadeDimensions(doc: SketchDocument, ids: readonly EntityId[]): DimConversion {
  const selected = [...new Set(ids)].map((id) => doc.get(id)).filter((e): e is Entity => !!e);
  const labels = selected.filter((e): e is Label => (e.type === "text" || e.type === "mtext") && readings(contentOf(e)).length > 0);
  const segs = selected.map(segmentOf).filter((s): s is Seg => !!s);
  const segIds = new Set(segs.map((s) => s.id));
  const marks = selected.filter((e) => e.type === "hatch" || e.type === "polyline" || e.type === "line" || e.type === "circle");
  const styleName = doc.settings.currentDimStyle;
  const style = dimStyleOf(styleName ? doc.getRecord("dimStyles", styleName) : undefined, undefined, "linear");
  const factors = [...new Set([style.lengthFactor, 1, 1 / MM[fieldUnitFor(doc.settings.insUnits)]])];
  /** Entities that cannot be part of a hand-made dimension: what gets measured. */
  const others = doc.all().filter((e) => e.type !== "text" && e.type !== "mtext" && e.type !== "dimension");
  const corners = others.flatMap((e) => kindSnaps(e).flatMap((s) => (s.kind === "endpoint" || s.kind === "center" ? [{ id: e.id, space: spaceOf(e), point: s.point, corner: s.kind === "endpoint" }] : [])));
  const touches = (p: Point, except: (id: EntityId) => boolean): boolean => corners.some((c) => c.corner && !except(c.id) && dist(c.point, p) <= 1e-6);

  const analyse = (label: Label): Found | null => {
    const h = label.height;
    const centre = centreOf(label);
    if (!centre || !(h > 0)) return null;
    const near = segs
      .filter((s) => spaceOf(s.e) === spaceOf(label) && distToSegment(centre, s.a, s.b) <= NEAR * h)
      .sort((p, q) => distToSegment(centre, p.a, p.b) - distToSegment(centre, q.a, q.b));
    const found: Found[] = [];
    for (const line of near) {
      const match = matchValue(readings(contentOf(label)), line.length, factors);
      if (!match) continue;
      const u = { x: (line.b.x - line.a.x) / line.length, y: (line.b.y - line.a.y) / line.length };
      const points: Point[] = [];
      const parts: EntityId[] = [label.id, line.id];
      for (const end of [line.a, line.b]) {
        const ext = extensionAt(end, u, line, h);
        const mark = marks.filter((m) => m.id !== line.id && !ext?.ids.includes(m.id) && spaceOf(m) === spaceOf(label) && isMark(m, end, h));
        // Lines meeting in a plain corner are an outline, not a dimension.
        if (mark.length === 0 && !(ext && ext.past > 0.05 * h)) break;
        parts.push(...(ext?.ids ?? []), ...mark.map((m) => m.id));
        points.push(ext ? ext.measured : end);
      }
      if (points.length === 2) found.push({ label, line, points: [points[0], points[1]], ...match, parts });
    }
    return found[0] ?? null;
  };

  /** Selected segments lying on `s`: neighbouring dimensions each drew their own copy of a shared line. */
  const twinOf = (s: Seg) => (id: EntityId): boolean => segs.some((o) => o.id === id && distToSegment(o.a, s.a, s.b) <= 1e-6 && distToSegment(o.b, s.a, s.b) <= 1e-6);

  /** The selected extension line through `end`, square to the dimension line, and the point it was drawn from. */
  const extensionAt = (end: Point, u: Point, line: Seg, h: number): { ids: EntityId[]; measured: Point; past: number } | null => {
    for (const s of segs) {
      if (s.id === line.id) continue;
      const v = { x: (s.b.x - s.a.x) / s.length, y: (s.b.y - s.a.y) / s.length };
      if (Math.abs(dot(u, v)) > 1e-3 || distToSegment(end, s.a, s.b) > 0.05 * h) continue;
      const [far, tip] = dist(end, s.a) >= dist(end, s.b) ? [s.a, s.b] : [s.b, s.a];
      if (dist(end, tip) > OVERSHOOT * h || dist(end, far) <= dist(end, tip) + 1e-6) continue; // an edge crossing it, or a tick
      // The free end of an extension line touches nothing; an edge of the part ends in a corner.
      const twin = twinOf(s);
      if (touches(tip, (id) => id === line.id || twin(id))) continue;
      const away = { x: (far.x - end.x) / dist(far, end), y: (far.y - end.y) / dist(far, end) };
      let measured = far;
      let best = Infinity;
      for (const c of corners) {
        if (c.id === line.id || twin(c.id) || c.space !== spaceOf(line.e)) continue;
        const d = sub(c.point, far);
        const along = dot(d, away);
        if (along < -1e-6 || along > GAP * h || Math.abs(cross(d, away)) > 1e-4 || along >= best) continue;
        best = along;
        measured = c.point;
      }
      return { ids: segs.filter((o) => twin(o.id)).map((o) => o.id), measured, past: dist(end, tip) };
    }
    return null;
  };

  const isMark = (m: Entity, end: Point, h: number): boolean => {
    const b = kindBounds(m);
    if (!b || b.maxX - b.minX > MARK * h || b.maxY - b.minY > MARK * h) return false;
    if (m.type === "circle") return dist(m.center, end) <= 0.05 * h; // a dot, not a small hole beside the line
    if (m.type === "polyline" && m.points.length > 4) return false;
    const pts = kindTessellate(m).flat();
    // The far end of a tick or an arrow stroke is free; a short edge of the part is joined to the next one.
    const s = segIds.has(m.id) ? segmentOf(m) : null;
    const same = s ? twinOf(s) : (id: EntityId) => id === m.id;
    if ((m.type === "line" || (m.type === "polyline" && !m.closed)) && [pts[0], pts[pts.length - 1]].some((p) => dist(p, end) > 0.05 * h && touches(p, same))) return false;
    if (pts.some((p) => dist(p, end) <= 0.05 * h)) return true;
    return !!s && distToSegment(end, s.a, s.b) <= 0.05 * h;
  };

  const found: Found[] = [];
  const usedLines = new Set<EntityId>();
  for (const label of labels) {
    const f = analyse(label);
    if (!f || usedLines.has(f.line.id)) continue;
    usedLines.add(f.line.id);
    found.push(f);
  }
  const skipped = labels.length - found.length;
  if (found.length === 0) return { command: null, created: [], skipped };

  // An extension line shared with a dimension that stays hand-made must stay too.
  const converted = new Set(found.map((f) => f.label.id));
  const kept = labels.filter((l) => !converted.has(l.id)).flatMap((l) => {
    const c = centreOf(l);
    return c ? segs.filter((s) => !usedLines.has(s.id) && distToSegment(c, s.a, s.b) <= NEAR * l.height) : [];
  });
  const shared = (id: EntityId): boolean => {
    const s = segs.find((x) => x.id === id);
    return !!s && kept.some((k) => k.id === id || [k.a, k.b].some((p) => distToSegment(p, s.a, s.b) <= 1e-3));
  };
  const own = new Set(found.flatMap((f) => [f.label.id, f.line.id]));
  const gone = new Set(found.flatMap((f) => f.parts).filter((id) => own.has(id) || !shared(id)));

  const rest = doc.all().filter((e) => !gone.has(e.id));
  const dims = found.map((f) => build(f, rest, style, styleName, doc));
  const commands: Command[] = [
    { type: "delete-entities", ids: [...gone] },
    // The old tool grouped each dimension; such a group is now empty.
    ...doc.groups().filter((g) => g.members.length > 0 && g.members.every((m) => gone.has(m))).map((g): Command => ({ type: "ungroup", groupId: g.id })),
    ...dims.map((entity): Command => ({ type: "add-entity", entity })),
  ];
  return { command: { type: "batch", commands }, created: dims.map((d) => d.id), skipped };
}

function build(f: Found, rest: Entity[], style: DimStyle, styleName: string | undefined, doc: SketchDocument): DimensionEntity {
  const { line, label, reading } = f;
  const d = sub(line.b, line.a);
  const m = sub(f.points[1], f.points[0]);
  const flat = Math.abs(d.y) <= 1e-6 * line.length;
  const upright = Math.abs(d.x) <= 1e-6 * line.length;
  const aligned = !flat && !upright && Math.abs(cross(d, m)) <= 1e-6 * line.length * Math.hypot(m.x, m.y);
  const at = { x: (line.a.x + line.b.x) / 2, y: (line.a.y + line.b.y) / 2 };
  const refs = [...f.points.map((p) => refAtPoint(rest.filter((e) => spaceOf(e) === spaceOf(line.e)), p)), null];

  // Everything the text said stays: its size, decimals, unit and the words around the number.
  const overrides: Partial<DimStyle> = {};
  const k = style.scale > 0 ? style.scale : 1;
  if (Math.abs(label.height - style.textHeight * k) > 1e-6) overrides.textHeight = label.height / k;
  if (style.unitFormat !== "decimal") overrides.unitFormat = "decimal";
  if (Math.abs(f.factor - style.lengthFactor) > 1e-12) overrides.lengthFactor = f.factor;
  if (style.round > 0) overrides.round = 0;
  if (style.prefix) overrides.prefix = "";
  if (style.suffix) overrides.suffix = "";
  if (style.alt) overrides.alt = false;
  if (style.tolMode !== "none") overrides.tolMode = "none";
  const written = formatNumber(reading.value, reading.decimals, "none", reading.sep);
  if (style.unitFormat !== "decimal" || style.round > 0 || formatNumber(line.length * f.factor, style.decimals, style.zeroSuppress, style.decimalSep) !== written) {
    overrides.decimals = reading.decimals;
    overrides.zeroSuppress = "none";
    if (reading.decimals > 0) overrides.decimalSep = reading.sep as DimStyle["decimalSep"];
  }
  const words = reading.before.trim() !== "" || reading.after.trim() !== "";
  const layer = line.e.layer ?? label.layer;
  const space = spaceOf(line.e);
  const dim: DimensionEntity = {
    id: newEntityId(),
    type: "dimension",
    kind: aligned ? "aligned" : "linear",
    defPoints: [f.points[0], f.points[1], at],
    driving: false,
    ...(aligned ? {} : { angle: flat ? 0 : upright ? Math.PI / 2 : Math.atan2(d.y, d.x) }),
    ...(refs.some(Boolean) ? { refs } : {}),
    ...(words ? { textOverride: `${reading.before}<>${reading.after}` } : {}),
    ...(styleName ? { style: styleName } : {}),
    ...(Object.keys(overrides).length ? { overrides } : {}),
    ...(layer && layer !== "0" ? { layer } : {}),
    ...(line.e.color ? { color: line.e.color } : {}),
    ...(space ? { space } : {}),
  };
  // Text that was moved off its usual place (to clear something) stays where it was put.
  const was = centreOf(label);
  const now = dimTextAt(layoutOf(dim, doc));
  return was && now && dist(was, now) > 1.5 * label.height ? { ...dim, textPos: was } : dim;
}
