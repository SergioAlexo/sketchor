/**
 * SK-14: a cam or gear flank drawn from a formula is cut from the fitted
 * spline, so it has to stay on the formula between the samples too.
 */
import { describe, expect, it } from "vitest";
import { equationCurve, parseCurveText } from "./equationCurve";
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
