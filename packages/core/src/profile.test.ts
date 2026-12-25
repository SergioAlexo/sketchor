/**
 * QA-04: a profiler that changes results or records while off would be worse
 * than none.
 */
import { describe, expect, it } from "vitest";
import { parseDxf } from "./dxf";
import { span, startProfiling, stopProfiling } from "./profile";

describe("profiler", () => {
  it("records nothing while off", () => {
    expect(span("a", () => 1)).toBe(1);
    expect(stopProfiling()).toBeNull();
  });

  it("records nested spans, including one that throws, and the instrumented readers", () => {
    startProfiling();
    expect(() =>
      span("outer", () => {
        parseDxf("");
        throw new Error("x");
      }),
    ).toThrow("x");
    const names = stopProfiling()!.traceEvents.map((e) => e.name);
    expect(names).toEqual(["dxf.parse", "outer"]);
  });
});
