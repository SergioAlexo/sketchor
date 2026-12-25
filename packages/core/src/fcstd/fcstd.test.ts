/**
 * IO-01: an imported FreeCAD sketch that loses or invents constraints behaves
 * differently from the one its author drew, the first time a value is edited.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import type { ArcEntity, DimensionEntity, LineEntity } from "../entities";
import { writeZip } from "../mesh/zipWrite";
import { importFcstd } from ".";

const line = (x1: number, y1: number, x2: number, y2: number, construction = 0) =>
  `<Geometry type="Part::GeomLineSegment" id="1"><LineSegment StartX="${x1}" StartY="${y1}" StartZ="0" EndX="${x2}" EndY="${y2}" EndZ="0"/><Construction value="${construction}"/></Geometry>`;
const c = (type: number, first: number, firstPos = 0, second = -2000, secondPos = 0, value = 0, extra = "") =>
  `<Constrain Name="" Type="${type}" Value="${value}" First="${first}" FirstPos="${firstPos}" Second="${second}" SecondPos="${secondPos}" Third="-2000" ThirdPos="0" IsDriving="1" ${extra}/>`;

const documentXml = (geometry: string[], constraints: string[]) => `<?xml version="1.0" encoding="utf-8"?>
<Document SchemaVersion="4">
 <Objects Count="1"><Object type="Sketcher::SketchObject" name="Sketch" id="2"/></Objects>
 <ObjectData Count="1"><Object name="Sketch"><Properties Count="3">
  <Property name="Label" type="App::PropertyString"><String value="Base &amp; plate"/></Property>
  <Property name="Geometry" type="Part::PropertyGeometryList"><GeometryList count="${geometry.length}">${geometry.join("")}</GeometryList></Property>
  <Property name="Constraints" type="Sketcher::PropertyConstraintList"><ConstraintList count="${constraints.length}">${constraints.join("")}</ConstraintList></Property>
 </Properties></Object></ObjectData>
</Document>`;

const open = async (xml: string) => importFcstd(await writeZip({ "Document.xml": xml }));

/** A rectangle drawn a little crooked, pinned to the origin and dimensioned 40 x 20. */
const rectangle = documentXml(
  [line(0, 0, 39, 0.4), line(39, 0.4, 40, 19), line(40, 19, 0.3, 20), line(0.3, 20, 0, 0)],
  [
    c(1, 0, 2, 1, 1),
    c(1, 1, 2, 2, 1),
    c(1, 2, 2, 3, 1),
    c(1, 3, 2, 0, 1),
    c(2, 0),
    c(2, 2),
    c(3, 1),
    c(3, 3),
    c(1, 0, 1, -1, 1),
    c(6, 0, 0, -2000, 0, 40),
    c(6, 1, 0, -2000, 0, 20),
  ],
);

describe("importFcstd", () => {
  it("opens a rectangle that solves to its dimensions with no freedom left", async () => {
    const r = await open(rectangle);
    expect(r).toMatchObject({ sketches: ["Base & plate"], warnings: [] });
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({
      type: "batch",
      commands: [...r.entities.map((entity) => ({ type: "add-entity" as const, entity })), ...r.constraints.map((constraint) => ({ type: "add-constraint" as const, constraint }))],
    });
    expect(bus.lastSolve).toMatchObject({ dof: 0, conflicts: [] });
    const [bottom, right] = r.entities.map((e) => doc.get(e.id) as LineEntity);
    // The two lengths are driving dimensions: editing one reshapes the sketch.
    const width = r.entities.find((e) => e.type === "dimension")!;
    expect(width).toMatchObject({ driving: true, value: 40 });
    bus.execute({ type: "update-entity", entity: { ...(width as DimensionEntity), value: 55 } });
    expect((doc.get(bottom.id) as LineEntity).b.x).toBeCloseTo(55, 6);
    bus.undo();
    expect(bottom.a.x).toBeCloseTo(0, 6);
    expect(bottom.a.y).toBeCloseTo(0, 6);
    expect(bottom.b.x).toBeCloseTo(40, 6);
    expect(right.b.y).toBeCloseTo(20, 6);
  });

  it("reads arcs (with their turn), construction lines, and skips what it has no equivalent for", async () => {
    const arc = `<Geometry type="Part::GeomArcOfCircle"><ArcOfCircle CenterX="5" CenterY="5" CenterZ="0" NormalX="0" NormalY="0" NormalZ="1" AngleXU="1.5707963267949" Radius="10" StartAngle="0" EndAngle="1.5707963267949"/><Construction value="0"/></Geometry>`;
    const spline = `<Geometry type="Part::GeomBSplineCurve"><BSplineCurve/></Geometry>`;
    const r = await open(documentXml([arc, line(0, 0, 1, 1, 1), spline], [c(11, 0, 0, -2000, 0, 10), c(5, 0, 0, 2), c(15, 2, 0, 0)]));
    const a = r.entities[0] as ArcEntity;
    expect(a.startAngle).toBeCloseTo(Math.PI / 2, 9);
    expect(a.endAngle).toBeCloseTo(Math.PI, 9);
    expect(r.entities[1]).toMatchObject({ construction: true });
    expect(r.constraints).toEqual([]);
    expect(r.entities).toContainEqual(expect.objectContaining({ type: "dimension", kind: "radial", target: a.id, driving: true, value: 10 }));
    expect(r.warnings).toHaveLength(2);
  });

  it("reads a B-spline exactly, its ends usable by constraints", async () => {
    const pole = (x: number, y: number, w = 1) => `<Pole X="${x}" Y="${y}" Z="0" Weight="${w}"/>`;
    const curve = (periodic: number, poles: string) =>
      `<Geometry type="Part::GeomBSplineCurve"><BSplineCurve PolesCount="4" KnotsCount="2" Degree="3" IsPeriodic="${periodic}">${poles}<Knot Value="0" Mult="4"/><Knot Value="1" Mult="4"/></BSplineCurve><Construction value="0"/></Geometry>`;
    const poles = pole(0, 0) + pole(1, 2, 2) + pole(3, 2) + pole(4, 0);
    const r = await open(documentXml([curve(0, poles), line(4, 0, 9, 0), curve(1, poles)], [c(1, 0, 2, 1, 1)]));
    expect(r.entities[0]).toMatchObject({ type: "spline", degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 1], weights: [1, 2, 1, 1] });
    expect(r.entities).toHaveLength(2);
    expect(r.constraints).toEqual([expect.objectContaining({ type: "coincident" })]);
    expect(r.warnings).toEqual([expect.stringContaining("periodic")]);
  });

  it("returns an error rather than throwing on anything that is not a sketch file", async () => {
    const good = await writeZip({ "Document.xml": rectangle });
    const bad = [new Uint8Array(0), good.subarray(0, 60), new TextEncoder().encode("hello"), await writeZip({ "other.xml": "x" }), await writeZip({ "Document.xml": "<Document><ObjectData><Object name=" })];
    for (const bytes of bad) {
      const r = await importFcstd(bytes);
      expect(r.error).toBeTruthy();
      expect(r.entities).toEqual([]);
    }
  });
});
