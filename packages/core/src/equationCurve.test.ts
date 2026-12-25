/**
 * SK-14: a cam or gear flank drawn from a formula is cut from the fitted
 * spline, so it has to stay on the formula between the samples too.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import { SketchDocument } from "./document";
import { parseDxf } from "./dxf";
import { entitiesToDxf2018 } from "./dxfw";
import { rotated, translated, type SplineEntity } from "./entities";
import { diffToCommands, parseCode, toCode } from "./sketchtext";
import { changeEquation, curveText, equationCurve, parseCurveText } from "./equationCurve";
import { nurbsEval } from "./nurbs";

const curve = (text: string, env = new Map<string, number>()) => {
  const spec = parseCurveText(text);
  return "error" in spec ? spec : equationCurve(spec, env, { x: 100, y: 0 });
};

describe("equationCurve", () => {
  it("stays on a circle between the samples, using a drawing variable", () => {
    const r = curve("r*cos(t) ; r*sin(t) ; 0 ; 2*pi", new Map([["r", 20]]));
    if (!("spline" in r)) throw new Error(r.error);
    for (let u = 0; u <= 1; u += 0.013) {
      const p = nurbsEval(r.spline, u).point;
      expect(Math.hypot(p.x - 100, p.y)).toBeCloseTo(20, 3);
    }
  });

  it("says what is wrong instead of throwing", () => {
    for (const text of ["t ; t ; 0", "t ; t ; 0 ; 0", "q ; t ; 0 ; 1", "1/t ; t ; 0 ; 1", "1 ; 1 ; 0 ; 1", "t ; t ; 0 ; 1 ; 100000", "t^1000 ; t ; 0 ; 10"]) {
      expect(curve(text)).toHaveProperty("error");
    }
  });
});

describe("curves that follow their formulas", () => {
  const draw = () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-param", name: "r", expression: "20" });
    const equation = { x: "r*cos(t)", y: "r*sin(t)", from: "0", to: "pi", samples: 16 };
    const r = equationCurve(equation, new Map([["r", 20]]), { x: 100, y: 0 });
    if (!("spline" in r)) throw new Error(r.error);
    bus.execute({ type: "add-entity", entity: { id: "s", name: "S1", type: "spline", ...r.spline, equation, closed: false } });
    const spline = () => doc.get("s") as SplineEntity;
    return { doc, bus, spline };
  };
  const radiusAbout = (s: SplineEntity, c: { x: number; y: number }) => s.fitPoints!.map((p) => Math.hypot(p.x - c.x, p.y - c.y));

  it("redraws where it now stands when a variable changes, in one undo step", () => {
    const { bus, spline } = draw();
    bus.execute({ type: "update-entity", entity: rotated(translated(spline(), 10, 5), { x: 0, y: 0 }, Math.PI / 2) });
    const moved = spline();
    bus.execute({ type: "put-param", name: "r", expression: "30" });
    for (const d of radiusAbout(spline(), { x: -5, y: 110 })) expect(d).toBeCloseTo(30, 6);
    bus.undo();
    expect(spline()).toEqual(moved);
    bus.redo();
    for (const d of radiusAbout(spline(), { x: -5, y: 110 })) expect(d).toBeCloseTo(30, 6);
  });

  it("leaves a hand-edited curve alone", () => {
    const { bus, spline } = draw();
    const fitPoints = spline().fitPoints!.map((p, i) => (i === 3 ? { x: p.x + 1, y: p.y } : p));
    bus.execute({ type: "update-entity", entity: { ...spline(), fitPoints } });
    const edited = spline();
    bus.execute({ type: "put-param", name: "r", expression: "30" });
    expect(spline()).toEqual(edited);
  });

  it("keeps its formulas through sketch code and DXF", () => {
    const { doc, spline } = draw();
    const code = toCode(doc);
    const parsed = parseCode(code.replace("spline S1", "spline S1"));
    for (const c of diffToCommands(doc, parsed.entities)) expect(c.type).not.toBe("delete-entity");
    const back = parseDxf(entitiesToDxf2018(doc.all())).entities[0] as SplineEntity;
    expect(back.equation).toEqual(spline().equation);
  });
});

describe("changing a curve's formulas", () => {
  const spec = { x: "t", y: "0.1*t*t", from: "0", to: "10", samples: 16 };
  const drawn = (): SplineEntity => {
    const r = equationCurve(spec, new Map(), { x: 5, y: 7 });
    if (!("spline" in r)) throw new Error(r.error);
    return { id: "s", type: "spline", ...r.spline, closed: false, equation: spec };
  };

  it("redraws it where it stands, turned the way it was turned", () => {
    const turned = rotated(drawn(), { x: 0, y: 0 }, Math.PI / 2) as SplineEntity;
    const r = changeEquation(turned, "t ; 0.2*t*t ; 0 ; 10 ; 32");
    if (!("spline" in r)) throw new Error(r.error);
    expect(r.spline.fitPoints).toHaveLength(33);
    // Local end (10, 20) from the origin (5, 7) is (15, 27), turned a quarter: (-27, 15).
    expect(r.spline.fitPoints![32].x).toBeCloseTo(-27, 6);
    expect(r.spline.fitPoints![32].y).toBeCloseTo(15, 6);
    expect(curveText(r.spline.equation!)).toBe("t ; 0.2*t*t ; 0 ; 10 ; 32");
  });

  it("refuses bad text and a hand-edited curve", () => {
    expect(changeEquation(drawn(), "nonsense")).toHaveProperty("error");
    const bent = drawn();
    bent.fitPoints = bent.fitPoints!.map((p, i) => (i === 3 ? { x: p.x + 1, y: p.y } : p));
    expect(changeEquation(bent, curveText(spec))).toHaveProperty("error");
  });
});
