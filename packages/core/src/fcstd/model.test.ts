/**
 * A FreeCAD file says what is shown in three places: the object tree, the display state and the placements. Mixing
 * them up does not fail, it draws a wrong model: every step of a part on top of the finished one, hidden cutters, or a
 * linked part at the wrong place. The rules here were checked against FreeCAD 1.1's own bounding boxes.
 */
import { describe, expect, it } from "vitest";
import { writeZip } from "../mesh/zipWrite";
import { FCSTD_NOTES, fcstdContents, readFcstdModel, type FcstdNode } from "./model";

interface Item {
  type: string;
  /** Property name to its inner XML. */
  props?: Record<string, string>;
  /** View provider properties; `hidden` is the usual one. */
  gui?: Record<string, string>;
  hidden?: boolean;
}

const at = (x: number, y = 0, z = 0, q = [0, 0, 0, 1]) => `<PropertyPlacement Px="${x}" Py="${y}" Pz="${z}" Q0="${q[0]}" Q1="${q[1]}" Q2="${q[2]}" Q3="${q[3]}"/>`;
const shape = (file: string) => `<Part ElementMap="" file="${file}"/>`;
const list = (...names: string[]) => `<LinkList count="${names.length}">${names.map((n) => `<Link value="${n}"/>`).join("")}</LinkList>`;
const xlink = (name: string, file = "") => `<XLink file="${file}" stamp="" name="${name}"/>`;
const yes = `<Bool value="true"/>`;
const props = (p: Record<string, string>) => `<Properties Count="1">${Object.entries(p).map(([n, v]) => `<Property name="${n}" type="t">${v}</Property>`).join("")}</Properties>`;

function file(items: Record<string, Item>, more: Record<string, Uint8Array> = {}, gui = true): Promise<Uint8Array> {
  const names = Object.keys(items);
  const doc = `<Document><Objects Count="1">${names.map((n) => `<Object type="${items[n].type}" name="${n}" id="1"/>`).join("")}</Objects><ObjectData Count="1">${names
    .map((n) => `<Object name="${n}">${props({ Label: `<String value="${n} &amp; co"/>`, ...items[n].props })}</Object>`)
    .join("")}</ObjectData></Document>`;
  const view = `<Document><ViewProviderData Count="1">${names
    .map((n) => `<ViewProvider name="${n}">${props({ Visibility: `<Bool value="${!items[n].hidden}"/>`, ...items[n].gui })}</ViewProvider>`)
    .join("")}</ViewProviderData></Document>`;
  const enc = new TextEncoder();
  const entries: Record<string, Uint8Array> = { "Document.xml": enc.encode(doc), ...more };
  if (gui) entries["GuiDocument.xml"] = enc.encode(view);
  for (const item of Object.values(items)) {
    const brp = /file="([^"]+\.(?:brp|bin))"/.exec(item.props?.Shape ?? "")?.[1];
    if (brp) entries[brp] = enc.encode("shape");
  }
  return writeZip(entries);
}

const box = (name: string, extra: Partial<Item> & { place?: string } = {}): Item => ({
  type: "Part::Box",
  ...extra,
  props: { Shape: shape(`${name}.brp`), ...(extra.place ? { Placement: extra.place } : {}), ...extra.props },
});
/** Where the shape's own origin goes. */
const origin = (m: number[] | null) => (m ? [m[3], m[7], m[11]].map((v) => +v.toFixed(9)) : [0, 0, 0]);
const files = async (bytes: Promise<Uint8Array>) => (await readFcstdModel(await bytes)).shapes.map((s) => [s.file, ...origin(s.matrix)]);

describe("FreeCAD models", () => {
  it("shows the finished body, not its steps, sketches or datum planes", async () => {
    const model = await readFcstdModel(
      await file({
        Body: { type: "PartDesign::Body", props: { Shape: shape("Body.brp"), Group: list("Sketch", "Pad", "Plane"), Tip: `<Link value="Pad"/>`, Placement: at(5) } },
        Sketch: { type: "Sketcher::SketchObject", props: { Shape: shape("Sketch.brp") } },
        Pad: { type: "PartDesign::Pad", props: { Shape: shape("Pad.brp") } },
        Plane: { type: "PartDesign::Plane", props: { Shape: shape("Plane.brp") } },
      }),
    );
    expect(model.shapes).toMatchObject([{ name: "Body & co", file: "Body.brp", matrix: null }]);
  });

  it("leaves out what is hidden, and everything inside a hidden part", async () => {
    const bytes = file({
      Cut: box("Cut"),
      Tool: box("Tool", { hidden: true }),
      Part: { type: "App::Part", hidden: true, props: { Group: list("In") } },
      In: box("In"),
    });
    expect(await files(bytes)).toEqual([["Cut.brp", 0, 0, 0]]);
  });

  it("looks past a group's own flag: FreeCAD hides its members one by one", async () => {
    const bytes = file({ G: { type: "App::DocumentObjectGroup", hidden: true, props: { Group: list("A", "B") } }, A: box("A"), B: box("B", { hidden: true }) });
    const model = await readFcstdModel(await bytes);
    expect(model.root.children).toMatchObject([{ name: "G & co", children: [{ name: "A & co", shapes: [0] }] }]);
    expect(model.shapes).toHaveLength(1);
  });

  it("applies the placement of the parts above a shape, never its own: the saved shape already has it", async () => {
    const quarter = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
    const bytes = file({
      Outer: { type: "App::Part", props: { Group: list("Inner"), Placement: at(100) } },
      Inner: { type: "App::Part", props: { Group: list("A"), Placement: at(10, 0, 0, quarter) } },
      A: box("A", { place: at(1, 2, 3) }),
    });
    const { shapes } = await readFcstdModel(await bytes);
    expect(origin(shapes[0].matrix)).toEqual([110, 0, 0]);
    // Turned a quarter: x goes to y.
    expect(shapes[0].matrix!.slice(0, 3).map((v) => +v.toFixed(9))).toEqual([0, -1, 0]);
  });

  it("a link replaces the placement of what it shows, or adds to it when told to, and shows a hidden original", async () => {
    const bytes = file({
      A: box("A", { hidden: true, place: at(7) }),
      Moved: { type: "App::Link", props: { LinkedObject: xlink("A"), LinkTransform: `<Bool value="false"/>`, Placement: at(50) } },
      Added: { type: "App::Link", props: { LinkedObject: xlink("A"), LinkTransform: yes, Placement: at(50) } },
      Big: { type: "App::Link", props: { LinkedObject: xlink("A"), Placement: at(0, 9), Scale: `<Float value="2"/>` } },
    });
    // The file's coordinates include the 7 already.
    expect(await files(bytes)).toEqual([["A.brp", 43, 0, 0], ["A.brp", 50, 0, 0], ["A.brp", -14, 9, 0]]);
  });

  it("expands link arrays, from the placement list or from element objects, and honours hidden elements", async () => {
    const table = new Uint8Array(4 + 2 * 7 * 8);
    const dv = new DataView(table.buffer);
    dv.setUint32(0, 2, true);
    [0, 0, 0, 0, 0, 0, 1, 0, -100, 0, 0, 0, 0, 1].forEach((v, i) => dv.setFloat64(4 + i * 8, v, true));
    const bytes = file(
      {
        A: box("A", { hidden: true }),
        Row: { type: "App::Link", props: { LinkedObject: xlink("A"), ElementCount: `<Integer value="2"/>`, ShowElement: `<Bool value="false"/>`, PlacementList: `<PlacementList file="P"/>` } },
        Set: { type: "App::Link", props: { LinkedObject: xlink("A"), ElementCount: `<Integer value="2"/>`, ElementList: list("E0", "E1"), VisibilityList: `<BoolList value="10"/>` } },
        E0: { type: "App::LinkElement", props: { LinkedObject: xlink("A"), Placement: at(1) } },
        E1: { type: "App::LinkElement", props: { LinkedObject: xlink("A"), Placement: at(2) } },
      },
      { P: table },
    );
    // The bit string starts with the last element: "10" hides the first.
    expect(await files(bytes)).toEqual([["A.brp", 0, 0, 0], ["A.brp", 0, -100, 0], ["A.brp", 2, 0, 0]]);
  });

  it("builds an assembly as a tree, with one shape file used twice", async () => {
    const model = await readFcstdModel(
      await file({
        Asm: { type: "Assembly::AssemblyObject", props: { Group: list("L1", "L2", "Joints") } },
        Joints: { type: "Assembly::JointGroup", props: { Group: list() } },
        L1: { type: "App::Link", props: { LinkedObject: xlink("A"), Placement: at(1) } },
        L2: { type: "App::Link", props: { LinkedObject: xlink("A"), Placement: at(2) } },
        A: box("A", { hidden: true }),
      }),
    );
    const names = (n: FcstdNode): unknown => [n.name, ...n.children.map(names)];
    expect(model.root.children.map(names)).toEqual([["Asm & co", ["L1 & co"], ["L2 & co"]]]);
  });

  it("without display data, leaves out whatever another feature is built from", async () => {
    const bytes = file({ A: box("A"), B: box("B"), Cut: { type: "Part::Cut", props: { Shape: shape("Cut.brp"), Base: `<Link value="A"/>`, Tool: `<Link value="B"/>` } } }, {}, false);
    expect(await files(bytes)).toEqual([["Cut.brp", 0, 0, 0]]);
  });

  it("shows a file where everything is hidden, and says so", async () => {
    const model = await readFcstdModel(await file({ A: box("A", { hidden: true }) }));
    expect(model.shapes).toHaveLength(1);
    expect(model.notes).toEqual([FCSTD_NOTES.hidden]);
  });

  it("reads one colour, a colour per face, and a link's own colour over both", async () => {
    const colors = (...c: number[]) => {
      const dv = new DataView(new ArrayBuffer(4 + c.length * 4));
      dv.setUint32(0, c.length, true);
      c.forEach((v, i) => dv.setUint32(4 + i * 4, v, true));
      return new Uint8Array(dv.buffer);
    };
    // One material: ambient, diffuse, specular, emissive, shininess, transparency, three empty strings.
    const material = new Uint8Array(4 + 24 + 12);
    new DataView(material.buffer).setUint32(0, 1, true);
    new DataView(material.buffer).setUint32(8, 0x00ff00ff, true);
    const bytes = file(
      {
        Old: box("Old", { gui: { ShapeColor: `<PropertyColor value="${0xff000000}"/>` } }),
        New: box("New", { gui: { ShapeAppearance: `<MaterialList file="M" version="3"/>` } }),
        Faces: box("Faces", { gui: { DiffuseColor: `<ColorList file="C"/>` } }),
        Link: { type: "App::Link", props: { LinkedObject: xlink("Faces") }, gui: { OverrideMaterial: yes, ShapeMaterial: `<PropertyMaterial diffuseColor="${0x0000ff00}"/>` } },
      },
      { M: material, C: colors(0xff000000, 0x00ff0000) },
    );
    const { shapes } = await readFcstdModel(await bytes);
    expect(shapes.map((s) => s.color)).toEqual([[1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, 1]]);
    expect(shapes.map((s) => s.faceColors?.length)).toEqual([undefined, undefined, 2, undefined]);
  });

  it("names what it cannot show, parts in other files, and lists shapes saved in the binary form", async () => {
    const model = await readFcstdModel(await file({ A: box("A"), L: { type: "App::Link", props: { LinkedObject: xlink("X", "other.FCStd") } }, B: { type: "Part::Box", props: { Shape: shape("B.bin") } } }, { "B.bin": new Uint8Array(1) }));
    expect(model.shapes.map((x) => x.file)).toContain("B.bin");
    expect(model.notes).toEqual([FCSTD_NOTES.external]);
  });

  it("ends on links and groups that contain themselves", async () => {
    const bytes = file({
      A: { type: "App::Link", props: { LinkedObject: xlink("B") } },
      B: { type: "App::Link", props: { LinkedObject: xlink("A") } },
      P: { type: "App::Part", props: { Group: list("Q") } },
      Q: { type: "App::Part", props: { Group: list("P") } },
      Ok: box("Ok"),
    });
    expect(await files(bytes)).toEqual([["Ok.brp", 0, 0, 0]]);
  });

  it("returns an error, never throws, on empty, truncated and malformed files", async () => {
    const good = await file({ A: box("A", { place: at(NaN) }) });
    for (const bytes of [new Uint8Array(), good.subarray(0, 40), good.subarray(0, good.length - 30), await writeZip({ x: new Uint8Array(3) }), await file({})]) {
      const model = await readFcstdModel(bytes);
      expect(model.error).toBeTruthy();
      expect(await fcstdContents(bytes)).toMatchObject({ solids: false, sketches: false });
    }
    expect((await readFcstdModel(good)).shapes).toHaveLength(1);
  });

  it("tells a file of sketches from a 3D one", async () => {
    const sketch: Item = { type: "Sketcher::SketchObject", props: { Shape: shape("S.brp") } };
    expect(await fcstdContents(await file({ S: sketch }))).toMatchObject({ solids: false, sketches: true });
    expect(await fcstdContents(await file({ S: sketch, A: box("A") }, { "thumbnails/Thumbnail.png": new Uint8Array([1]) }))).toMatchObject({ solids: true, sketches: true, thumbnail: new Uint8Array([1]) });
  });
});
