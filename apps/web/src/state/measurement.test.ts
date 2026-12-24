/**
 * The measurement text is what Ctrl+C puts on the clipboard, so a wrong unit
 * factor or a missing arc length ends up on someone's cut list, not only on
 * the screen.
 */
import { describe, expect, it } from "vitest";
import type { ClosedRegion, Entity } from "@sketchor/core";
import { entityMeasurement, measurementText } from "./measurement";

const origin = { x: 0, y: 0 };
const text = (e: Entity) => measurementText(entityMeasurement(e)!, "mm");

describe("measurementText", () => {
  const d = { kind: "distance", a: { x: 10, y: 10 }, b: { x: -20, y: 50 } } as const;

  it("gives a distance with unsigned deltas, whichever way it was picked", () => {
    expect(measurementText(d, "mm")).toBe("distance 50mm  (Δx 30mm, Δy 40mm)");
    expect(measurementText({ ...d, a: d.b, b: d.a }, "mm")).toBe(measurementText(d, "mm"));
  });

  it("converts lengths by the unit factor and areas by its square", () => {
    expect(measurementText({ kind: "length", ids: ["a"], total: 254 }, "in")).toBe("length 10in");
    const region: ClosedRegion = { entityIds: [], area: 25.4 * 50.8, points: [origin, { x: 25.4, y: 0 }, { x: 25.4, y: 50.8 }, { x: 0, y: 50.8 }] };
    expect(measurementText({ kind: "area", region }, "in")).toBe("area 2in²  perimeter 6in");
  });

  it("says how many entities a total covers", () => {
    expect(measurementText({ kind: "length", ids: ["a", "b"], total: 5 }, "mm")).toBe("total length 5mm (2 entities)");
  });

  it("wraps the angle to the reference edge into (-180, 180]", () => {
    const at = (deg: number, ref: number) => {
      const r = (deg * Math.PI) / 180;
      return measurementText({ kind: "distance", a: origin, b: { x: Math.cos(r), y: Math.sin(r) } }, "mm", ref).split("∠ edge ")[1];
    };
    expect(at(170, -170)).toBe("-20.00°");
    expect(at(-170, 170)).toBe("20.00°");
    expect(at(-90, 90)).toBe("180.00°");
    expect(at(30, 0)).toBe("30.00°");
  });
});

describe("entityMeasurement", () => {
  it("measures a line and a closed polyline including its closing side", () => {
    expect(text({ id: "l", type: "line", a: origin, b: { x: 3, y: 4 } })).toBe("length 5mm");
    expect(text({ id: "p", type: "polyline", closed: true, points: [origin, { x: 3, y: 0 }, { x: 3, y: 4 }] })).toBe("length 12mm");
  });

  it("gives a circle no arc length, and an arc the length of the way it turns", () => {
    expect(text({ id: "c", type: "circle", center: origin, radius: 5 })).toBe("radius 5mm  diameter 10mm");
    const arc = { id: "a", type: "arc", center: origin, radius: 2, startAngle: 0, endAngle: Math.PI / 2 } as const;
    expect(entityMeasurement({ ...arc, ccw: true })).toMatchObject({ arcLength: Math.PI });
    expect(entityMeasurement({ ...arc, ccw: false })).toMatchObject({ arcLength: 3 * Math.PI });
  });

  it("has nothing to say about a point", () => {
    expect(entityMeasurement({ id: "p", type: "point", position: origin } as unknown as Entity)).toBeNull();
  });
});
