import { openZip, type ZipReader } from "../mesh/parse2";
import { tags, type Attrs } from "./xml";

/**
 * FM-01: the 3D objects of a FreeCAD `.FCStd` file. The zip holds one OpenCascade shape per object (`*.brp`), the
 * object tree in `Document.xml` and the display state in `GuiDocument.xml`. This module only says *which* shapes are
 * shown, *where* and in what colour; reading a shape needs the CAD kernel, so the model worker does that.
 *
 * What the file format fixes, all checked against FreeCAD 1.1:
 * - a saved shape already contains its own object's `Placement`, so only what lies above it is applied here;
 * - an `App::Link` replaces the placement of what it shows unless `LinkTransform` is set;
 * - a body's `Shape` is its finished state: the feature steps it groups are never drawn.
 *
 * Never throws: a failure comes back as `error`.
 */

/** Affine map, three rows of four: `x' = m0 x + m1 y + m2 z + m3`. */
export type Matrix34 = number[];
type Rgb = [number, number, number];

export interface FcstdPlacedShape {
  name: string;
  /** Zip entry of the shape. */
  file: string;
  /** Applied to the coordinates in the file; null = as they are. */
  matrix: Matrix34 | null;
  color?: Rgb;
  /** One colour per face in the shape's own order, when the file has them. */
  faceColors?: Rgb[];
}

export interface FcstdNode {
  name: string;
  /** Indices into `shapes`. */
  shapes: number[];
  children: FcstdNode[];
}

export interface FcstdModel {
  shapes: FcstdPlacedShape[];
  root: FcstdNode;
  notes: string[];
  error?: string;
}

export const FCSTD_NOTES = {
  external: "Some parts of this assembly are in other FreeCAD files and are not shown.",
  hidden: "Everything in this file is hidden in FreeCAD; it is shown here anyway.",
  tooMany: "This file places more objects than Sketchor can show; some are left out.",
  noShapes: "this FreeCAD file has no saved 3D shapes to show",
  notFreecad: "this is not a FreeCAD file",
};

const MAX_XML_BYTES = 256 * 1024 * 1024;
const MAX_SHAPES = 20_000;
const MAX_STEPS = 200_000;
const MAX_DEPTH = 32;
const MAX_COORD = 1e9;

interface Prop {
  type: string;
  /** The start tags inside the property, in order. */
  tags: { name: string; attrs: Attrs }[];
}

interface Obj {
  name: string;
  type: string;
  props: Map<string, Prop>;
}

const IDENTITY: Matrix34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

const multiply = (a: Matrix34, b: Matrix34): Matrix34 => {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) out.push(a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0));
  }
  return out;
};

/** Inverse of a rigid placement. */
const inverse = (m: Matrix34): Matrix34 => {
  const row = (i: number) => [m[i], m[4 + i], m[8 + i], -(m[i] * m[3] + m[4 + i] * m[7] + m[8 + i] * m[11])];
  return [...row(0), ...row(1), ...row(2)];
};

const isIdentity = (m: Matrix34) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-12);

/** Position then quaternion (x y z w), as FreeCAD stores a placement. */
function placementMatrix(v: number[]): Matrix34 {
  const [x, y, z, q0, q1, q2, q3] = v;
  const n = Math.hypot(q0, q1, q2, q3);
  if (!v.every(Number.isFinite) || Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) > MAX_COORD || !(n > 1e-9)) return IDENTITY;
  const [a, b, c, w] = [q0 / n, q1 / n, q2 / n, q3 / n];
  return [
    1 - 2 * (b * b + c * c), 2 * (a * b - c * w), 2 * (a * c + b * w), x,
    2 * (a * b + c * w), 1 - 2 * (a * a + c * c), 2 * (b * c - a * w), y,
    2 * (a * c - b * w), 2 * (b * c + a * w), 1 - 2 * (a * a + b * b), z,
  ];
}

const scaling = (s: number[]): Matrix34 => [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0];

/** Objects (or view providers) with their properties; `section` is the element that holds them. */
function readObjects(xml: string, section: string, item: string): Map<string, Obj> {
  const types = new Map<string, string>();
  const out = new Map<string, Obj>();
  let inside = false;
  let object: Obj | null = null;
  let prop: Prop | null = null;
  for (const { name, attrs } of tags(xml)) {
    if (name === section) inside = true;
    else if (name === item) {
      if (!inside) types.set(attrs.name, attrs.type ?? "");
      else out.set(attrs.name, (object = { name: attrs.name, type: types.get(attrs.name) ?? "", props: new Map() }));
      prop = null;
    } else if (!inside || !object) continue;
    else if (name === "Property") object.props.set(attrs.name, (prop = { type: attrs.type ?? "", tags: [] }));
    else if (name === "Properties" || name === "Extension") prop = null;
    else prop?.tags.push({ name, attrs });
  }
  return out;
}

const first = (o: Obj | undefined, prop: string): Attrs | undefined => o?.props.get(prop)?.tags[0]?.attrs;
const bool = (o: Obj | undefined, prop: string): boolean | undefined => {
  const v = first(o, prop)?.value;
  return v === undefined ? undefined : v === "true" || v === "1";
};
const numberOf = (o: Obj, prop: string): number => Number(first(o, prop)?.value ?? NaN);
const links = (o: Obj, prop: string): string[] => (o.props.get(prop)?.tags ?? []).filter((t) => t.name === "Link" && t.attrs.value).map((t) => t.attrs.value);

const rgb = (packed: number): Rgb => [((packed >>> 24) & 255) / 255, ((packed >>> 16) & 255) / 255, ((packed >>> 8) & 255) / 255];

/** Helpers and annotations whose shape is not part of the model. */
const isHelper = (type: string) =>
  /^(Sketcher::|TechDraw::|Spreadsheet::|Fem::|Path::|Measure::|App::(Origin|Line|Plane|Point|LocalCoordinateSystem)$|PartDesign::(Plane|Line|Point|CoordinateSystem|ShapeBinder|SubShapeBinder)$|Part::(Datum|LocalCoordinateSystem|Part2DObject))/.test(type);

const isPlacedGroup = (type: string) => type === "App::Part" || type.startsWith("Assembly::Assembly");

const shapeFile = (o: Obj): string => o.props.get("Shape")?.tags.find((t) => t.name === "Part")?.attrs.file ?? "";

class Reader {
  readonly shapes: FcstdPlacedShape[] = [];
  readonly notes = new Set<string>();
  /** Side files: placement and scale lists, colours. */
  private readonly lists = new Map<string, number[][]>();
  private readonly colors = new Map<string, Rgb[]>();
  private readonly parent = new Map<string, string>();
  /** What another feature is built from. Without a GUI file nothing says what is hidden, and then these are. */
  private readonly used = new Set<string>();
  private steps = 0;
  /** Set when the file shows nothing: then only the objects other ones are built from stay out. */
  showHidden = false;

  constructor(private readonly zip: ZipReader, private readonly objects: Map<string, Obj>, private readonly gui: Map<string, Obj> | null) {
    for (const o of objects.values()) {
      for (const child of this.members(o)) if (!this.parent.has(child)) this.parent.set(child, o.name);
      if (!/^Part(Design)?::(?!Body|FeaturePython)/.test(o.type)) continue;
      for (const [name, p] of o.props) {
        if (name === "Group" || name === "ElementList" || name === "LinkedObject") continue;
        for (const t of p.tags) if (/^(Link|LinkSub)$/.test(t.name) && t.attrs.value) this.used.add(t.attrs.value);
      }
    }
  }

  /** What an object holds in the tree. */
  private members(o: Obj): string[] {
    const held = o.props.has("Group") ? links(o, "Group") : o.type === "App::LinkGroup" || this.expanded(o) ? links(o, "ElementList") : [];
    return held.filter((n) => n !== o.name && this.objects.has(n));
  }

  private expanded(o: Obj): boolean {
    return bool(o, "ShowElement") !== false && links(o, "ElementList").length > 0;
  }

  private visible(o: Obj): boolean {
    if (this.showHidden) return !this.used.has(o.name);
    if (this.gui) return bool(this.gui.get(o.name), "Visibility") ?? bool(o, "Visibility") ?? true;
    return (bool(o, "Visibility") ?? true) && !this.used.has(o.name);
  }

  private label(o: Obj): string {
    return first(o, "Label")?.value || o.name;
  }

  /** Loads the little binary files the walk below needs, so that it can stay synchronous. */
  async load(): Promise<void> {
    for (const o of this.objects.values()) {
      for (const [prop, width] of [["PlacementList", 7], ["ScaleList", 3]] as const) {
        const file = first(o, prop)?.file;
        if (file) this.lists.set(file, readTable(await this.zip.read(file), width));
      }
    }
    for (const v of this.gui?.values() ?? []) {
      const list = first(v, "DiffuseColor")?.file;
      if (list) this.colors.set(list, readColorList(await this.zip.read(list)));
      const look = first(v, "ShapeAppearance");
      if (look?.file) this.colors.set(look.file, readMaterials(await this.zip.read(look.file), Number(look.version ?? 0)));
    }
  }

  roots(): string[] {
    return [...this.objects.keys()].filter((n) => !this.parent.has(n));
  }

  private placement(o: Obj): Matrix34 {
    const a = first(o, "Placement") ?? first(o, "LinkPlacement");
    return a ? placementMatrix(["Px", "Py", "Pz", "Q0", "Q1", "Q2", "Q3"].map((k) => Number(a[k]))) : IDENTITY;
  }

  private look(o: Obj): { color?: Rgb; faceColors?: Rgb[] } {
    const v = this.gui?.get(o.name);
    if (!v) return {};
    const faces = this.colors.get(first(v, "ShapeAppearance")?.file ?? "") ?? this.colors.get(first(v, "DiffuseColor")?.file ?? "") ?? [];
    const packed = Number(first(v, "ShapeColor")?.value ?? NaN);
    const color = faces.length === 1 ? faces[0] : Number.isFinite(packed) ? rgb(packed) : faces[0];
    if (faces.length > 1) return { color, faceColors: faces };
    // A body of one colour shows the face colours of its last feature.
    const tip = o.type === "PartDesign::Body" ? this.objects.get(first(o, "Tip")?.value ?? "") : undefined;
    const fromTip = tip && tip !== o && tip.type !== "PartDesign::Body" ? this.look(tip).faceColors : undefined;
    return { color, faceColors: fromTip };
  }

  /**
   * Draws `o` in the frame `m`. `bare` leaves out the object's own placement (a link that replaces it); `forced` shows
   * it whatever its own visibility says (the target of a link); `paint` is a link's colour, which wins over everything.
   */
  draw(o: Obj, m: Matrix34, bare: boolean, forced: boolean, paint: Rgb | undefined, path: string[]): FcstdNode | null {
    if (++this.steps > MAX_STEPS || this.shapes.length >= MAX_SHAPES) {
      this.notes.add(FCSTD_NOTES.tooMany);
      return null;
    }
    if (path.length > MAX_DEPTH || path.includes(o.name) || isHelper(o.type)) return null;
    const plainGroup = !o.props.has("LinkedObject") && o.type !== "PartDesign::Body" && o.props.has("Group") && !isPlacedGroup(o.type);
    const members = this.members(o);
    // Hiding an ordinary group hides its members one by one, so the group's own flag says nothing.
    if (!forced && !this.visible(o) && !(plainGroup && members.length)) return null;
    const here = [...path, o.name];
    const node: FcstdNode = { name: this.label(o), shapes: [], children: [] };
    const add = (child: FcstdNode | null) => child && node.children.push(child);
    const own = bare ? IDENTITY : this.placement(o);

    const target = this.target(o);
    if (target !== undefined) {
      const style = this.gui?.get(o.name);
      if (!paint && bool(style, "OverrideMaterial")) {
        const packed = Number(style?.props.get("ShapeMaterial")?.tags[0]?.attrs.diffuseColor ?? NaN);
        if (Number.isFinite(packed)) paint = rgb(packed);
      }
      const frame = multiply(multiply(m, own), scaling(this.scale(o)));
      const shown = (i: number) => this.elementShown(o, i);
      if (this.expanded(o)) {
        links(o, "ElementList").forEach((n, i) => {
          const element = this.objects.get(n);
          if (element && shown(i)) add(this.draw(element, frame, false, true, paint, here));
        });
        return node.children.length ? node : null;
      }
      if (!target) return null;
      const follow = bool(o, "LinkTransform") ?? false;
      const count = numberOf(o, "ElementCount");
      const places = this.lists.get(first(o, "PlacementList")?.file ?? "") ?? [];
      const copies = count > 0 ? Math.min(count, MAX_SHAPES) : o.props.has("LinkedObject") ? 0 : places.length;
      if (!copies) {
        const inner = this.draw(target, frame, !follow, true, paint, here);
        return inner && { ...inner, name: node.name };
      }
      const scales = this.lists.get(first(o, "ScaleList")?.file ?? "") ?? [];
      for (let i = 0; i < copies; i++) {
        if (!shown(i)) continue;
        let at = places[i] ? multiply(frame, placementMatrix(places[i])) : frame;
        if (scales[i]?.every((s) => Number.isFinite(s) && s !== 0)) at = multiply(at, scaling(scales[i]));
        add(this.draw(target, at, !follow, true, paint, here));
      }
      return node.children.length ? node : null;
    }

    if (o.type === "App::LinkGroup" || isPlacedGroup(o.type)) {
      const frame = multiply(m, own);
      members.forEach((n, i) => {
        const forcedHere = o.type === "App::LinkGroup";
        if (!forcedHere || this.elementShown(o, i)) add(this.draw(this.objects.get(n)!, frame, false, forcedHere, paint, here));
      });
      return node.children.length ? node : null;
    }
    if (plainGroup && members.length) {
      for (const n of members) if (this.parent.get(n) === o.name) add(this.draw(this.objects.get(n)!, m, false, false, paint, here));
      return node.children.length ? node : null;
    }

    const file = shapeFile(o);
    if (!file) return null;
    if (!this.zip.has(file)) return null;
    const matrix = bare ? multiply(m, inverse(this.placement(o))) : m;
    const look = paint ? { color: paint } : this.look(o);
    node.shapes.push(this.shapes.length);
    this.shapes.push({ name: node.name, file, matrix: isIdentity(matrix) ? null : matrix, ...look });
    return node;
  }

  /** What a link (or a Draft array made of links) shows; null when it cannot be shown, undefined when `o` is no link. */
  private target(o: Obj): Obj | null | undefined {
    const linked = o.props.get("LinkedObject");
    if (linked) {
      const a = linked.tags[0]?.attrs ?? {};
      if (a.file) this.notes.add(FCSTD_NOTES.external);
      return a.file ? null : (this.objects.get(a.name || a.value || "") ?? null);
    }
    if (shapeFile(o) || !first(o, "PlacementList")?.file) return undefined;
    return this.objects.get(first(o, "Base")?.value ?? "");
  }

  private scale(o: Obj): number[] {
    const v = first(o, "ScaleVector");
    const s = numberOf(o, "Scale");
    const uniform = Number.isFinite(s) && s !== 0 ? s : 1;
    const xyz = v ? [Number(v.valueX), Number(v.valueY), Number(v.valueZ)] : [];
    return xyz.length === 3 && xyz.every((c) => Number.isFinite(c) && c !== 0) && !(xyz[0] === xyz[1] && xyz[1] === xyz[2]) ? xyz : [uniform, uniform, uniform];
  }

  /** `VisibilityList` is a bit string, first element last. */
  private elementShown(o: Obj, i: number): boolean {
    const bits = first(o, "VisibilityList")?.value ?? "";
    return bits[bits.length - 1 - i] !== "0";
  }
}

/** `count`, then `count` rows of `width` doubles (or floats: the length tells). */
function readTable(bytes: Uint8Array | undefined, width: number): number[][] {
  if (!bytes || bytes.length < 4) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(0, true);
  const size = bytes.length === 4 + count * width * 8 ? 8 : bytes.length === 4 + count * width * 4 ? 4 : 0;
  if (!size) return [];
  return Array.from({ length: count }, (_, r) =>
    Array.from({ length: width }, (_, c) => (size === 8 ? dv.getFloat64(4 + (r * width + c) * 8, true) : dv.getFloat32(4 + (r * width + c) * 4, true))),
  );
}

function readColorList(bytes: Uint8Array | undefined): Rgb[] {
  if (!bytes || bytes.length < 4) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(0, true);
  return bytes.length === 4 + count * 4 ? Array.from({ length: count }, (_, i) => rgb(dv.getUint32(4 + i * 4, true))) : [];
}

/** The diffuse colour of each material; version 3 adds three strings per material. */
function readMaterials(bytes: Uint8Array | undefined, version: number): Rgb[] {
  if (!bytes || bytes.length < 4) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  // Early versions put a negative marker before the count.
  if (version < 2 && dv.getInt32(0, true) < 0) at = 4;
  if (at + 4 > bytes.length) return [];
  const count = dv.getUint32(at, true);
  at += 4;
  if (count > (bytes.length - at) / 24) return [];
  const out: Rgb[] = [];
  for (let i = 0; i < count; i++) out.push(rgb(dv.getUint32(at + i * 24 + 4, true)));
  return out;
}

async function readDocument(bytes: Uint8Array): Promise<{ zip: ZipReader; objects: Map<string, Obj> } | null> {
  const zip = openZip(bytes, { maxEntryBytes: MAX_XML_BYTES, maxTotalBytes: 2 * 1024 * 1024 * 1024 });
  const data = await zip.read("Document.xml");
  return data ? { zip, objects: readObjects(new TextDecoder().decode(data), "ObjectData", "Object") } : null;
}

/** Which shapes the file shows, and where. The shapes themselves are read through `readShape`. */
export async function readFcstdModel(bytes: Uint8Array): Promise<FcstdModel & { readShape: (file: string) => Promise<Uint8Array | undefined> }> {
  const empty = { shapes: [], root: { name: "", shapes: [], children: [] }, notes: [] as string[], readShape: async () => undefined };
  try {
    const doc = await readDocument(bytes);
    if (!doc) return { ...empty, error: FCSTD_NOTES.notFreecad };
    const gui = await doc.zip.read("GuiDocument.xml");
    const reader = new Reader(doc.zip, doc.objects, gui ? readObjects(new TextDecoder().decode(gui), "ViewProviderData", "ViewProvider") : null);
    await reader.load();
    const draw = () => reader.roots().flatMap((n) => reader.draw(doc.objects.get(n)!, IDENTITY, false, false, undefined, []) ?? []);
    let children = draw();
    if (!reader.shapes.length && !reader.notes.size) {
      reader.showHidden = true;
      children = draw();
      if (reader.shapes.length) reader.notes.add(FCSTD_NOTES.hidden);
    }
    const notes = [...reader.notes];
    return {
      shapes: reader.shapes,
      root: { name: "", shapes: [], children },
      notes,
      readShape: (file) => doc.zip.read(file),
      ...(reader.shapes.length ? {} : { error: FCSTD_NOTES.noShapes }),
    };
  } catch {
    return { ...empty, error: FCSTD_NOTES.notFreecad };
  }
}

/** What is worth opening: 3D objects, sketches, and the picture FreeCAD saved (PNG). */
export async function fcstdContents(bytes: Uint8Array): Promise<{ solids: boolean; sketches: boolean; thumbnail?: Uint8Array }> {
  try {
    const doc = await readDocument(bytes);
    if (!doc) return { solids: false, sketches: false };
    const all = [...doc.objects.values()];
    return {
      solids: all.some((o) => shapeFile(o) && !isHelper(o.type)) || all.some((o) => o.props.has("LinkedObject")),
      sketches: all.some((o) => o.type.startsWith("Sketcher::Sketch")),
      thumbnail: await doc.zip.read("thumbnails/Thumbnail.png"),
    };
  } catch {
    return { solids: false, sketches: false };
  }
}
