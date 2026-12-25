/**
 * L-07: dimensions, leaders and feature control frames drawn on a sheet. If this regresses, the notes on a printed
 * drawing turn into loose lines after a save, or - in an inch, centimetre or metre drawing, where the sheet and the
 * model count in different units - come back with text 25x or 1000x the size, or printing the wrong number.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { setActiveDimHost } from "../dimensions/context";
import { layoutOf } from "../dimensions/resolve";
import { CommandBus } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import type { DimensionEntity, Entity } from "../entities";
import { newLayout, paperSpec } from "../layouts/types";
import type { TableRecord } from "../tables";
import { entitiesToDxf2018 } from "./index";

const P = (x: number, y: number) => ({ x, y });
const D = (id: string, kind: DimensionEntity["kind"], pts: [number, number][], extra: Partial<DimensionEntity> = {}): DimensionEntity =>
  ({ id, type: "dimension", kind, defPoints: pts.map(([x, y]) => P(x, y)), driving: false, ...extra }) as DimensionEntity;

const SHEET: DimensionEntity[] = [
  D("lin", "linear", [[20, 20], [70, 20], [45, 40]], { angle: 0, style: "S" }),
  D("rad", "radial", [[100, 100], [112, 100]], { style: "S", overrides: { decimals: 1 } }),
  D("ang", "angular3p", [[150, 50], [170, 50], [150, 70], [164, 64]], { style: "S" }),
  D("ldr", "leader", [[30, 90], [40, 100], [50, 100]], { textOverride: "SEE NOTE 4", style: "S" }),
  D("bal", "leader", [[80, 90], [90, 100]], { branches: [[P(80, 80)]], balloon: "circle", textOverride: "7", style: "S" }),
  D("tol", "tolerance", [[200, 40]], { textOverride: "position|Ø0.5(M)|A|B", style: "S" }),
];
const STYLE: TableRecord = { name: "S", textHeight: 3.5, arrowSize: 3, gap: 1, decimals: 2 };
const UNITS = [["mm", 4, 1], ["cm", 5, 0.1], ["m", 6, 0.001], ["inch", 1, 1 / 25.4], ["foot", 2, 1 / 304.8]] as const;

function write(insUnits: number, scale: number, sheets: DimensionEntity[][] = [SHEET], model: Entity[] = []): string {
  return withStyles([STYLE], () =>
    entitiesToDxf2018(model, {
      insUnits,
      scale,
      dimStyles: [STYLE],
      layouts: sheets.map((entities, i) => ({ layout: newLayout(`Sheet ${i + 1}`, paperSpec("A4", "landscape")), entities: entities.map((e) => ({ ...e, space: `Sheet ${i + 1}` }) as Entity) })),
    }),
  );
}

/** Runs `fn` with a document holding these styles active, as the app does. */
function withStyles<T>(styles: readonly TableRecord[], fn: () => T): T {
  const bus = new CommandBus(new SketchDocument());
  for (const record of styles) bus.execute({ type: "put-table-record", table: "dimStyles", record });
  try {
    return fn();
  } finally {
    setActiveDimHost(null);
  }
}

const dims = (r: ReturnType<typeof parseDxf>) => r.paperEntities.filter((e): e is DimensionEntity => e.type === "dimension");
const records = (text: string, type: string) => text.split(/\n0\n(?=[A-Z])/).filter((r) => r.startsWith(`${type}\n`));
const drawn = (e: DimensionEntity, styles: readonly TableRecord[]) => withStyles(styles, () => layoutOf(e));

describe("dimensions on a sheet", () => {
  it("are written as real records, not exploded", () => {
    const text = write(4, 1);
    expect(records(text, "DIMENSION")).toHaveLength(3);
    expect(records(text, "LEADER")).toHaveLength(1);
    expect(records(text, "MULTILEADER")).toHaveLength(1);
    expect(records(text, "TOLERANCE")).toHaveLength(1);
    for (const type of ["DIMENSION", "LEADER", "MULTILEADER", "TOLERANCE"]) for (const r of records(text, type)) expect(r).toContain("\n67\n1\n");
  });

  for (const [label, insUnits, scale] of UNITS) {
    it(`come back exactly in a ${label} drawing, on the right sheets`, () => {
      const second = [D("two", "aligned", [[10, 10], [40, 50], [20, 40]], { style: "S", scale: 2 })];
      const r = parseDxf(write(insUnits, scale, [SHEET, second]));
      expect(r.entities).toEqual([]);
      expect(dims(r).filter((e) => (e as { space?: string }).space === "Sheet 1"))
        // A leader's record always states its scale.
        .toEqual(SHEET.map((e) => ({ ...e, ...(e.kind === "leader" ? { scale: 1 } : {}), space: "Sheet 1" })));
      expect(dims(r).find((e) => e.id === "two")).toEqual({ ...second[0], space: "Sheet 2" });
    });

    it(`draw the same size and number in a ${label} drawing for a reader without Sketchor's record`, () => {
      const r = parseDxf(write(insUnits, scale).replace("SKETCHOR_DATA", "OTHER_DATA"));
      const got = dims(r);
      expect(got.map((e) => e.kind)).toEqual(SHEET.map((e) => e.kind));
      for (const want of SHEET.filter((e) => !e.balloon)) {
        const e = got.find((x) => x.id === want.id)!;
        const a = drawn(want, [STYLE]);
        const b = drawn(e, r.dimStyles);
        expect(b.text?.text, want.id).toBe(a.text?.text);
        if (a.text) expect(b.text!.height / a.text.height, want.id).toBeCloseTo(1, 2);
        expect(b.lines.length, want.id).toBe(a.lines.length);
        // Sketchor's own overrides aside, nothing is left over from the unit change.
        if (want.kind === "linear") expect(e.overrides).toBeUndefined();
      }
    });
  }

  it("a metre drawing's sheet carries DIMSCALE and DIMLFAC, so other CAD regenerates it in millimetres", () => {
    const lin = records(write(6, 0.001), "DIMENSION")[0];
    expect(lin).toContain("1070\n40\n1040\n1000\n");
    expect(lin).toContain("1070\n144\n1040\n1\n");
    expect(Number(/\n42\n([^\n]+)/.exec(lin)![1])).toBeCloseTo(50, 6); // the measurement, in plot units
  });

  it("the anonymous block of a sheet dimension is drawn in plot units", () => {
    const parsed = parseDxf(write(6, 0.001), { blocks: "explode" });
    const xs = parsed.paperEntities.flatMap((e) => (e.type === "polyline" ? e.points.map((p) => p.x) : []));
    expect(Math.max(...xs)).toBeGreaterThan(60);
    expect(Math.max(...xs)).toBeLessThan(400);
  });

  it("model and sheet dimensions in one file keep their own units", () => {
    const m = D("m", "linear", [[0, 0], [5000, 0], [2500, 300]], { angle: 0, style: "S" });
    const r = parseDxf(write(6, 0.001, [SHEET], [m as Entity]).replace("SKETCHOR_DATA", "OTHER_DATA"));
    const back = r.entities[0] as DimensionEntity;
    expect(back.scale ?? 1).toBe(1);
    expect(drawn(back, r.dimStyles).text?.text).toBe(drawn(m, [STYLE]).text?.text);
    expect(back.defPoints[1].x).toBeCloseTo(5000, 3);
  });

  it("another program's inch sheet in a foot drawing (no overrides) takes its style's numbers as inches", () => {
    const text = write(2, 1 / 304.8).replace("SKETCHOR_DATA", "OTHER_DATA").replace(/1001\nACAD\n1000\nDSTYLE\n1002\n\{\n[\s\S]*?1002\n\}\n/g, "");
    const r = parseDxf(text);
    const lin = dims(r).find((e) => e.id === "lin")!;
    // The DIMSTYLE says 3.5/304.8 units of text; on the sheet a unit is an inch.
    expect(drawn(lin, r.dimStyles).text!.height).toBeCloseTo((3.5 / 304.8) * 25.4, 3);
  });

  it("truncated and damaged sheet records never throw", () => {
    const text = write(1, 1 / 25.4);
    for (let i = 1; i < 12; i++) expect(() => parseDxf(text.slice(0, Math.floor((text.length * i) / 12)))).not.toThrow();
    const broken = text.replace(/\n10\n[^\n]+/g, "\n10\nabc").replace("SKETCHOR_DATA", "OTHER_DATA");
    expect(() => parseDxf(broken)).not.toThrow();
  });
});
