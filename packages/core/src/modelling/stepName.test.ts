import { describe, expect, it } from "vitest";
import { nameStepParts, stepString } from "./stepName";

/** The name is what the next person sees in their CAD program; a quote let through unescaped makes the whole file unreadable. */
describe("names in STEP files", () => {
  it("are escaped the way the standard says", () => {
    expect(stepString("Bob's \\ plate")).toBe("Bob''s \\\\ plate");
    expect(stepString("Плита 1")).toBe("\\X2\\041F043B043804420430\\X0\\ 1");
    expect(stepString("a\nb")).toBe("a b");
    expect(stepString("\u{1F527}")).toBe("\\X2\\D83DDD27\\X0\\");
  });

  it("replace OpenCascade's own, numbered when there are several", () => {
    const text = (n: string) => `PRODUCT('Open CASCADE STEP translator 7.6 ${n}',\n  'Open CASCADE STEP translator 7.6 ${n}','',(#8));\n`;
    const out = nameStepParts(`FILE_NAME('Open CASCADE Shape Model','x');\n${text("1")}${text("1.1")}`, "It's $& $1");
    expect(out).toBe("FILE_NAME('It''s $& $1','x');\nPRODUCT('It''s $& $1',\n  'It''s $& $1','',(#8));\nPRODUCT('It''s $& $1 1',\n  'It''s $& $1 1','',(#8));\n");
  });

  it("leave other text alone", () => {
    expect(nameStepParts("#1=LINE('',#2,#3);", "x")).toBe("#1=LINE('',#2,#3);");
  });
});
