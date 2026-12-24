import type { Constraint, PointRef } from "../constraints";
import { dimBetweenPoints, dimOfCircle } from "../dimensions/build";
import { newEntityId, type Entity, type EntityId } from "../entities";
import { arcSweep, type Point } from "../geometry";
import { openZip } from "../mesh/parse2";

/**
 * IO-01: the sketches of a FreeCAD `.FCStd` file, constraints included. The
 * file is a zip; `Document.xml` holds each sketch's geometry and constraint
 * list as plain XML, so no CAD kernel is needed. Lengths and radii arrive as
 * driving dimensions, so their values stay editable. Each sketch lands on its own
 * layer in its own local XY (its 3D placement is not applied). Never throws:
 * a failure comes back as `error`.
 */

export interface FcstdImportResult {
  entities: Entity[];
  constraints: Constraint[];
  warnings: string[];
  /** Names of the sketches read, one layer each. */
  sketches: string[];
  error?: string;
}

const MAX_XML_BYTES = 64 * 1024 * 1024;
const MAX_GEOMETRY = 50_000;
const MAX_CONSTRAINTS = 100_000;
const MAX_COORD = 1e9;
const MAX_POLES = 10_000;

/** FreeCAD's `Sketcher::ConstraintType`. */
const T = { coincident: 1, horizontal: 2, vertical: 3, parallel: 4, tangent: 5, distance: 6, distanceX: 7, distanceY: 8, angle: 9, perpendicular: 10, radius: 11, equal: 12, pointOnObject: 13, symmetric: 14, internal: 15, block: 17, diameter: 18 } as const;

type Attrs = Record<string, string>;

const unescape = (s: string): string =>
  s.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (all, name: string, dec?: string, hex?: string) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    return { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[name.toLowerCase()] ?? all;
  });

/** Every start tag, in order, with its attributes. FreeCAD writes well-formed XML with double quotes. */
function* tags(xml: string): Generator<{ name: string; attrs: Attrs }> {
  for (const m of xml.matchAll(/<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+="[^"]*")*)\s*\/?>/g)) {
    const attrs: Attrs = {};
    for (const a of m[2].matchAll(/([\w.:-]+)="([^"]*)"/g)) attrs[a[1]] = unescape(a[2]);
    yield { name: m[1], attrs };
  }
}

interface RawGeometry {
  kind: string;
  attrs: Attrs;
  construction: boolean;
  /** B-spline only: its control points and distinct knots. */
  poles: Attrs[];
  knots: Attrs[];
}

interface RawSketch {
  name: string;
  geometry: RawGeometry[];
  constraints: Attrs[];
}

/** Picks the sketches out of the `ObjectData` section of Document.xml. */
function readSketches(xml: string): RawSketch[] {
  const types = new Map<string, string>();
  const labels = new Map<string, string>();
  const sketches = new Map<string, RawSketch>();
  let inData = false;
  let object = "";
  let property = "";
  let geometry: RawGeometry | null = null;
  for (const { name, attrs } of tags(xml)) {
    if (name === "ObjectData") inData = true;
    else if (name === "Object") {
      if (!inData) types.set(attrs.name, attrs.type ?? "");
      else object = attrs.name;
    } else if (!inData) continue;
    else if (name === "Property") {
      property = attrs.name;
      geometry = null;
    } else if (name === "String" && property === "Label") labels.set(object, attrs.value ?? "");
    else if (types.get(object)?.startsWith("Sketcher::Sketch")) {
      let sketch = sketches.get(object);
      if (!sketch) sketches.set(object, (sketch = { name: object, geometry: [], constraints: [] }));
      // "ExternalGeo" repeats the axes and projected edges; only the sketch's own geometry is read.
      if (property === "Geometry") {
        if (name === "Geometry" && sketch.geometry.length < MAX_GEOMETRY) sketch.geometry.push((geometry = { kind: attrs.type ?? "", attrs: {}, construction: false, poles: [], knots: [] }));
        else if (geometry && name === "Construction") geometry.construction = attrs.value === "1";
        else if (geometry && ["LineSegment", "Circle", "ArcOfCircle", "Ellipse", "ArcOfEllipse", "GeomPoint", "BSplineCurve"].includes(name)) geometry.attrs = attrs;
        else if (geometry && name === "Pole" && geometry.poles.length < MAX_POLES) geometry.poles.push(attrs);
        else if (geometry && name === "Knot" && geometry.knots.length < MAX_POLES) geometry.knots.push(attrs);
      } else if (property === "Constraints" && name === "Constrain" && sketch.constraints.length < MAX_CONSTRAINTS) sketch.constraints.push(attrs);
    }
  }
  return [...sketches.values()].map((s) => ({ ...s, name: labels.get(s.name) || s.name }));
}

const num = (a: Attrs, key: string): number => {
  const v = Number(a[key]);
  return Number.isFinite(v) && Math.abs(v) < MAX_COORD ? v : NaN;
};

const point = (a: Attrs, x: string, y: string): Point => ({ x: num(a, x), y: num(a, y) });

function toEntity(g: RawGeometry, layer: string): Entity | null {
  const a = g.attrs;
  const base = { id: newEntityId(), layer, ...(g.construction ? { construction: true, linetype: "DASHED" } : {}) };
  const finite = (...v: number[]) => v.every(Number.isFinite);
  if (g.kind === "Part::GeomLineSegment") {
    const p = point(a, "StartX", "StartY");
    const q = point(a, "EndX", "EndY");
    return finite(p.x, p.y, q.x, q.y) ? { ...base, type: "line", a: p, b: q } : null;
  }
  if (g.kind === "Part::GeomPoint") {
    const p = point(a, "X", "Y");
    return finite(p.x, p.y) ? { ...base, type: "point", p } : null;
  }
  if (g.kind === "Part::GeomBSplineCurve") {
    // A periodic curve's knots wrap round; our splines are clamped, so those are left out.
    if (a.IsPeriodic === "1") return null;
    const degree = num(a, "Degree");
    const controlPoints = g.poles.map((p) => point(p, "X", "Y"));
    const weights = g.poles.map((p) => (p.Weight === undefined ? 1 : num(p, "Weight")));
    const knots: number[] = [];
    for (const k of g.knots) {
      const value = num(k, "Value");
      const mult = num(k, "Mult");
      if (!(Number.isInteger(mult) && mult > 0 && mult <= 12) || !Number.isFinite(value) || value < (knots[knots.length - 1] ?? value)) return null;
      for (let i = 0; i < mult; i++) knots.push(value);
    }
    if (!(Number.isInteger(degree) && degree >= 1 && degree <= 11) || controlPoints.length <= degree) return null;
    if (knots.length !== controlPoints.length + degree + 1 || !finite(...controlPoints.flatMap((p) => [p.x, p.y])) || !weights.every((w) => w > 0)) return null;
    const rational = weights.some((w) => w !== 1);
    return { ...base, type: "spline", degree, controlPoints, knots, ...(rational ? { weights } : {}), closed: false };
  }
  const center = point(a, "CenterX", "CenterY");
  if (!finite(center.x, center.y)) return null;
  const turn = num(a, "AngleXU") || 0;
  // A normal of -Z mirrors the curve: its parameter runs clockwise.
  const ccw = !(num(a, "NormalZ") < 0);
  const world = (t: number) => turn + (ccw ? t : -t);
  if (g.kind === "Part::GeomCircle" || g.kind === "Part::GeomArcOfCircle") {
    const radius = num(a, "Radius");
    if (!(radius > 0)) return null;
    if (g.kind === "Part::GeomCircle") return { ...base, type: "circle", center, radius };
    const start = num(a, "StartAngle");
    const end = num(a, "EndAngle");
    return finite(start, end) ? { ...base, type: "arc", center, radius, startAngle: world(start), endAngle: world(end), ccw } : null;
  }
  if (g.kind === "Part::GeomEllipse" || g.kind === "Part::GeomArcOfEllipse") {
    const major = num(a, "MajorRadius");
    const minor = num(a, "MinorRadius");
    if (!(major > 0 && minor > 0 && minor <= major)) return null;
    const full = g.kind === "Part::GeomEllipse";
    const start = full ? 0 : num(a, "StartAngle");
    const end = full ? Math.PI * 2 : num(a, "EndAngle");
    if (!finite(start, end) || !ccw) return null;
    return { ...base, type: "ellipse", center, majorAxis: { x: major * Math.cos(turn), y: major * Math.sin(turn) }, ratio: minor / major, start, end };
  }
  return null;
}

/** Turns one sketch's constraint list into ours, adding the helper geometry some of them need. */
function convert(sketch: RawSketch, layer: string, out: FcstdImportResult): void {
  const geometry = sketch.geometry.map((g) => toEntity(g, layer));
  for (const e of geometry) if (e) out.entities.push(e);
  const unread = geometry.filter((e) => !e).length;
  if (unread) out.warnings.push(`${sketch.name}: ${unread} shapes of a kind Sketchor cannot read (periodic B-splines and others) were skipped`);

  let skipped = 0;
  let dimensions = 0;
  let n = 0;
  const drive = (dim: Entity) => {
    out.entities.push(dim);
    dimensions++;
  };
  const cid = () => `fc-${newEntityId()}-${n++}`;
  const push = (c: Constraint) => out.constraints.push(c);
  const helpers = new Map<string, Entity>();
  /** Origin and axes as fixed construction geometry, made only when a constraint names them. */
  const helper = (key: "origin" | "x" | "y"): Entity => {
    let e = helpers.get(key);
    if (!e) {
      const base = { id: newEntityId(), layer, construction: true, linetype: "DASHED" };
      e = key === "origin" ? { ...base, type: "point", p: { x: 0, y: 0 } } : { ...base, type: "line", a: { x: 0, y: 0 }, b: key === "x" ? { x: 100, y: 0 } : { x: 0, y: 100 } };
      helpers.set(key, e);
      out.entities.push(e);
      push({ id: cid(), type: "fix", entityId: e.id });
    }
    return e;
  };
  /** A constraint operand: GeoId -1 is the X axis (its start is the origin), -2 the Y axis. */
  const entityOf = (geo: number, pos: number): Entity | null => {
    if (geo >= 0) return geometry[geo] ?? null;
    if (geo === -1) return helper(pos ? "origin" : "x");
    if (geo === -2) return helper(pos ? "origin" : "y");
    return null;
  };
  const pointOf = (geo: number, pos: number): PointRef | null => {
    const e = entityOf(geo, pos);
    if (!e || !pos) return null;
    const ref = (p: PointRef["point"]): PointRef => ({ entityId: e.id, point: p });
    if (e.type === "point") return ref("a");
    if (pos === 3) return e.type === "circle" || e.type === "arc" || e.type === "ellipse" ? ref("center") : null;
    return e.type === "circle" ? null : ref(pos === 2 ? "b" : "a");
  };
  /** Where a referenced point is now. */
  const at = (r: PointRef): Point => {
      const e = out.entities.find((x) => x.id === r.entityId)!;
      if (e.type === "line") return r.point === "b" ? e.b : e.a;
      if (e.type === "point") return e.p;
      if (e.type === "spline") return e.controlPoints[r.point === "b" ? e.controlPoints.length - 1 : 0];
      if (e.type === "arc" && r.point !== "center") {
        const t = r.point === "b" ? e.endAngle : e.startAngle;
        return { x: e.center.x + e.radius * Math.cos(t), y: e.center.y + e.radius * Math.sin(t) };
      }
      return (e as { center?: Point }).center ?? { x: 0, y: 0 };
  };
  /** A construction line between two points, for relations we only express on lines. */
  const joining = (a: PointRef, b: PointRef): EntityId => {
    const line: Entity = { id: newEntityId(), layer, construction: true, linetype: "DASHED", type: "line", a: at(a), b: at(b) };
    out.entities.push(line);
    push({ id: cid(), type: "coincident", a: { entityId: line.id, point: "a" }, b: a });
    push({ id: cid(), type: "coincident", a: { entityId: line.id, point: "b" }, b });
    return line.id;
  };

  const isLine = (e: Entity | null): boolean => e?.type === "line";
  const isRound = (e: Entity | null): boolean => e?.type === "circle" || e?.type === "arc";

  for (const c of sketch.constraints) {
    // A reference (non-driving) value constrains nothing.
    if (c.IsDriving === "0" && ([T.distance, T.distanceX, T.distanceY, T.angle, T.radius, T.diameter] as number[]).includes(Number(c.Type))) continue;
    const type = Number(c.Type);
    const [first, second, third] = [Number(c.First), Number(c.Second ?? -2000), Number(c.Third ?? -2000)];
    const [p1, p2, p3] = [Number(c.FirstPos ?? 0), Number(c.SecondPos ?? 0), Number(c.ThirdPos ?? 0)];
    const value = Number(c.Value);
    const off = c.IsActive === "0" ? ({ active: false } as const) : {};
    const A = first !== -2000 ? entityOf(first, p1) : null;
    const B = second !== -2000 ? entityOf(second, p2) : null;
    const a = first !== -2000 ? pointOf(first, p1) : null;
    const b = second !== -2000 ? pointOf(second, p2) : null;
    const add = (k: Constraint) => push({ ...k, ...off });
    const before = out.constraints.length + dimensions;

    switch (type) {
      case T.coincident:
        if (a && b) add({ id: cid(), type: "coincident", a, b });
        break;
      case T.horizontal:
      case T.vertical: {
        const kind = type === T.horizontal ? "horizontal" : "vertical";
        if (second === -2000 && isLine(A)) add({ id: cid(), type: kind, entityId: A!.id });
        else if (a && b) add({ id: cid(), type: kind, entityId: joining(a, b) });
        break;
      }
      case T.parallel:
        if (isLine(A) && isLine(B)) add({ id: cid(), type: "parallel", a: A!.id, b: B!.id });
        break;
      case T.tangent:
      case T.perpendicular: {
        const kind = type === T.tangent ? "tangent" : "perpendicular";
        if (a && b) add({ id: cid(), type: "coincident", a, b });
        if (A && B && (kind === "tangent" ? (isRound(A) && (isLine(B) || isRound(B))) || (isLine(A) && isRound(B)) : isLine(A) && isLine(B))) {
          add({ id: cid(), type: kind, a: A.id, b: B.id });
        }
        break;
      }
      case T.equal:
        if ((isLine(A) && isLine(B)) || (isRound(A) && isRound(B))) add({ id: cid(), type: "equal", a: A!.id, b: B!.id });
        break;
      case T.pointOnObject:
        if (a && B && !b) add({ id: cid(), type: "point-on-curve", point: a, entityId: B.id });
        break;
      case T.symmetric: {
        const C = third !== -2000 ? entityOf(third, p3) : null;
        if (!a || !b) break;
        const middle = third !== -2000 ? pointOf(third, p3) : null;
        if (middle) add({ id: cid(), type: "midpoint", point: middle, entityId: joining(a, b) });
        else if (isLine(C)) add({ id: cid(), type: "symmetric", a, b, axis: C!.id });
        break;
      }
      case T.block:
        if (A) add({ id: cid(), type: "fix", entityId: A.id });
        break;
      case T.radius:
      case T.diameter:
        if (!isRound(A) || !(value > 0)) break;
        if (c.IsActive === "0") add({ id: cid(), type: "radius", entityId: A!.id, value: type === T.radius ? value : value / 2 });
        else {
          const round = A as Extract<Entity, { type: "circle" | "arc" }>;
          // The leader leaves through the middle of an arc, up and to the right of a circle.
          const sweep = round.type === "arc" ? arcSweep(round.startAngle, round.endAngle, round.ccw) : 0;
          const angle = round.type === "arc" ? round.startAngle + (round.ccw ? sweep : -sweep) / 2 : Math.PI / 4;
          const through = { x: round.center.x + round.radius * Math.cos(angle), y: round.center.y + round.radius * Math.sin(angle) };
          const dim = dimOfCircle(round, through, type === T.radius ? "radial" : "diametric", { layer });
          if (dim) drive({ ...dim, driving: true, value });
        }
        break;
      case T.distance:
      case T.distanceX:
      case T.distanceY: {
        const axis = type === T.distanceX ? ({ axis: "x" } as const) : type === T.distanceY ? ({ axis: "y" } as const) : {};
        let from = a;
        let to = b;
        if (second === -2000 && isLine(A) && !p1) {
          from = { entityId: A!.id, point: "a" };
          to = { entityId: A!.id, point: "b" };
        } else if (second === -2000 && a) {
          // One point only: measured from the origin.
          from = { entityId: helper("origin").id, point: "a" };
          to = a;
        }
        if (!from || !to || !Number.isFinite(value) || value === 0) break;
        if (c.IsActive === "0") add({ id: cid(), type: "distance", a: from, b: to, value: Math.abs(value), ...axis });
        else {
          const [s, e] = [at(from), at(to)];
          const length = Math.hypot(e.x - s.x, e.y - s.y);
          const off = Math.max(5, length * 0.15);
          const mid = { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 };
          // Beside the measured direction: below a horizontal one, left of a vertical one, off to the side of a slope.
          const placement =
            type === T.distanceX ? { x: mid.x, y: Math.min(s.y, e.y) - off }
            : type === T.distanceY ? { x: Math.min(s.x, e.x) - off, y: mid.y }
            : { x: mid.x - ((e.y - s.y) / (length || 1)) * off, y: mid.y + ((e.x - s.x) / (length || 1)) * off };
          const dim = dimBetweenPoints(s, e, placement, "axis" in axis ? "linear" : "aligned", { layer }, [from, to]);
          drive({ ...dim, ...("axis" in axis ? { angle: axis.axis === "x" ? 0 : Math.PI / 2 } : {}), driving: true, value: Math.abs(value) });
        }
        break;
      }
      case T.angle: {
        const l1 = second === -2000 ? helper("x") : A;
        const l2 = second === -2000 ? A : B;
        if (!isLine(l1) || !isLine(l2) || !Number.isFinite(value)) break;
        // The position id names the end the angle is measured from; "end" reverses that line's direction.
        const flips = second === -2000 ? Number(p1 === 2) : Number(p1 === 2) + Number(p2 === 2);
        add({ id: cid(), type: "angle", a: l1!.id, b: l2!.id, value: value + (flips % 2 ? Math.PI : 0) });
        break;
      }
      case T.internal:
        continue;
      default:
        break;
    }
    if (out.constraints.length + dimensions === before) skipped++;
  }
  if (skipped) out.warnings.push(`${sketch.name}: ${skipped} constraints with no equivalent here were skipped`);
}

export async function importFcstd(bytes: Uint8Array): Promise<FcstdImportResult> {
  const out: FcstdImportResult = { entities: [], constraints: [], warnings: [], sketches: [] };
  const fail = (error: string): FcstdImportResult => ({ ...out, error, warnings: [error] });
  try {
    const zip = openZip(bytes, { maxEntryBytes: MAX_XML_BYTES, maxTotalBytes: MAX_XML_BYTES });
    const data = await zip.read("Document.xml");
    if (!data) return fail("Not a FreeCAD file: it has no Document.xml");
    const sketches = readSketches(new TextDecoder().decode(data));
    if (sketches.length === 0) return fail("This FreeCAD file has no sketches (3D bodies are not imported; export them as STEP)");
    const used = new Set<string>();
    for (const sketch of sketches) {
      let layer = sketch.name;
      for (let i = 2; used.has(layer); i++) layer = `${sketch.name} ${i}`;
      used.add(layer);
      out.sketches.push(layer);
      convert(sketch, layer, out);
    }
    return out;
  } catch (e) {
    return fail(`Could not read the FreeCAD file: ${(e as Error).message}`);
  }
}
