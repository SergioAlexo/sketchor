/**
 * T-45 constraint values. A constraint whose value cannot be changed has to be
 * deleted and redrawn, and one that forgets its parameter stops following the
 * drawing's `width` when it changes - the whole point of parameters.
 */
import { describe, expect, it } from "vitest";
import { CommandBus } from "./commands";
import type { Constraint } from "./constraints";
import { constraintValueCommand, constraintValueKind, constraintValueText, withConstraintValue } from "./constraintValue";
import { SketchDocument } from "./document";
import type { LineEntity } from "./entities";
import { paramEnv } from "./expr";
import "./kinds/builtin";

const dist: Constraint = { id: "c1", type: "distance", a: { entityId: "l", point: "a" }, b: { entityId: "l", point: "b" }, value: 10 } as Constraint;
const ang: Constraint = { id: "c2", type: "angle", a: "l", b: "m", value: Math.PI / 4 } as Constraint;

describe("constraint value editing", () => {
  it("knows which constraints carry a value and shows it in the display unit / degrees or as its expression", () => {
    expect(constraintValueKind(dist)).toBe("length");
    expect(constraintValueKind(ang)).toBe("angle");
    expect(constraintValueKind({ id: "p", type: "parallel", a: "l", b: "m" } as Constraint)).toBeNull();
    expect(constraintValueText(dist)).toBe("10");
    expect(constraintValueText(dist, 25.4)).toBe(String(Math.round((10 / 25.4) * 1e6) / 1e6));
    expect(constraintValueText(ang)).toBe("45");
    expect(constraintValueText({ ...dist, expression: "w / 2" } as Constraint)).toBe("w / 2");
  });

  it("reads numbers, units and parameters; keeps the expression only when a parameter is named", () => {
    const env = new Map([["w", 40]]);
    expect(withConstraintValue(dist, "2", env, 25.4)).toEqual({ constraint: { ...dist, value: 50.8 } });
    expect(withConstraintValue(dist, "5mm", env, 25.4)).toEqual({ constraint: { ...dist, value: 5 } });
    expect(withConstraintValue(dist, "w/2 + 1", env)).toEqual({ constraint: { ...dist, value: 21, expression: "w/2 + 1" } });
    // Typing a plain number again drops the old expression.
    expect(withConstraintValue({ ...dist, expression: "w" } as Constraint, "7", env)).toEqual({ constraint: { ...dist, value: 7 } });
    const a = withConstraintValue(ang, "30", env);
    expect("constraint" in a && "value" in a.constraint && a.constraint.value).toBeCloseTo(Math.PI / 6, 12);
    expect(withConstraintValue(dist, "nope + 1", env)).toHaveProperty("error");
    expect(withConstraintValue(dist, "-3", env)).toHaveProperty("error");
    expect(withConstraintValue(dist, "", env)).toHaveProperty("error");
  });

  it("turns a held text to a typed direction, half a turn and negative ones included, and follows a variable", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    bus.execute({ type: "put-param", name: "tilt", expression: "45deg" });
    bus.execute({ type: "add-entity", entity: { id: "t", type: "text", at: { x: 0, y: 0 }, text: "A", height: 3, rotation: 0 } });
    bus.execute({ type: "add-constraint", constraint: { id: "r", type: "rotation", entityId: "t", value: 0 } });
    const turn = (text: string) => {
      const r = constraintValueCommand(doc.getConstraint("r")!, text, paramEnv(doc.records("params")));
      if ("error" in r) throw new Error(r.error);
      bus.execute(r.command);
      const deg = ((doc.get("t") as { rotation: number }).rotation * 180) / Math.PI;
      return (Math.round((deg + 720) * 1e6) / 1e6) % 360;
    };
    expect([turn("30"), turn("180"), turn("-90"), turn("0"), turn("tilt * 2")]).toEqual([30, 180, 270, 0, 90]);
    bus.execute({ type: "put-param", name: "tilt", expression: "10deg" });
    expect(Math.cos((doc.get("t") as { rotation: number }).rotation - Math.PI / 9)).toBeCloseTo(1, 12); // any whole turns apart
    expect(withConstraintValue(doc.getConstraint("r")!, "nope")).toHaveProperty("error");
  });

  it("is one undo step that moves the geometry and comes back", () => {
    const doc = new SketchDocument();
    const bus = new CommandBus(doc);
    const line: LineEntity = { id: "l", type: "line", a: { x: 0, y: 0 }, b: { x: 10, y: 0 } };
    bus.execute({ type: "add-entity", entity: line });
    bus.execute({ type: "add-constraint", constraint: dist });
    const r = constraintValueCommand(dist, "25");
    if ("error" in r) throw new Error(r.error);
    bus.execute(r.command);
    const len = () => {
      const l = doc.get("l") as LineEntity;
      return Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
    };
    expect(len()).toBeCloseTo(25, 6);
    expect(doc.constraints().map((c) => c.id)).toEqual(["c1"]);
    bus.undo();
    expect(len()).toBeCloseTo(10, 6);
    expect((doc.constraints()[0] as { value: number }).value).toBe(10);
  });
});
