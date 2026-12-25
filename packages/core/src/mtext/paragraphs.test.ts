/**
 * D-04 (paragraphs, tabs, columns): what breaks in a user's drawing if this regresses - numbered notes from another
 * CAD program losing their hanging indents and tab columns, a centred title jumping to the left, or a multi-column
 * general-notes block drawn as one endless column (or losing the text of every column but the first on save).
 */
import { describe, expect, it } from "vitest";
import { parseDxf } from "../dxf";
import { entitiesToDxf } from "../dxfExport";
import { entitiesToDxf2018 } from "../dxfw/index";
import { kindTransform } from "../kinds/registry";
import type { MTextEntity } from "../entities";
import "../kinds/builtin";
import { layoutMText } from "./layout";
import { mtextForDxf, mtextPlain, parseMtext, serializeMtext } from "./parse";

const M = (text: string, over: Partial<MTextEntity> = {}): MTextEntity => ({
  id: "m", type: "mtext", at: { x: 0, y: 0 }, width: 100, attachment: 1, text, height: 2, rotation: 0, ...over,
});
const startOf = (e: MTextEntity, word: string) => layoutMText(e).runs.find((r) => r.text === word)!.at;

describe("MTEXT paragraph codes", () => {
  it("reads indents, alignment and tab stops, inherits them and resets them", () => {
    const p = parseMtext("\\pi-2,l2,r1,qc,t2,c8,r12.5;a\\Pb\\P\\pi*,l*,r*,q*,t;c");
    expect(p[0].props).toEqual({ indent: -2, left: 2, right: 1, align: "c", tabs: [{ at: 2 }, { at: 8, type: "c" }, { at: 12.5, type: "r" }] });
    expect(p[1].props).toEqual(p[0].props);
    expect(p[2].props).toBeUndefined();
    expect(parseMtext("\\pxi-3,l4,t4;x")[0].props).toEqual({ indent: -3, left: 4, tabs: [{ at: 4 }] });
    expect(parseMtext("\\pxqr;x")[0].props).toEqual({ align: "r" });
  });

  it("a scope ends its paragraph properties, but not for the paragraph already set", () => {
    const p = parseMtext("{\\pqc;Title}\\PBody");
    expect(p[0].props).toEqual({ align: "c" });
    expect(p[1].props).toBeUndefined();
    expect(parseMtext("{\\pl4;item\\P}after")[1].props).toBeUndefined();
  });

  it("keeps properties it has no model for", () => {
    const code = "\\pxsm1.5,b2;a\\Pb";
    expect(parseMtext(code)[1].props).toEqual({ extra: ["sm1.5", "b2"] });
    expect(parseMtext(serializeMtext(parseMtext(code)))).toEqual(parseMtext(code));
  });

  it("parse(serialize(p)) equals p", () => {
    for (const code of [
      "{\\pi-1.5,l2,t2;1.^Ione\\P2.^Itwo\\P}plain",
      "\\pxqj;long text\\P\\pxqd;x\\P\\pxq*;y",
      "a\\Nb\\N\\pl1;c",
      "\\pt4,c8,r12,16;a^Ib^Ic\\P\\pt;d^Ie",
      "2 ^ 3 and x^ Iy, \\S+0.1^ -0.2;",
      "", "\\P", "\\N",
    ]) {
      const once = parseMtext(code);
      expect(parseMtext(serializeMtext(once))).toEqual(once);
    }
  });

  it("terminates and never throws on malformed properties", () => {
    for (const code of ["\\p", "\\p;", "\\pt,,,;x", "\\pi,l,q;x", "\\pt[5,20];x", "\\pqz,i1e999;x", "}}}\\pl2;x", "^", "\\S^;"]) {
      expect(() => layoutMText(M(code))).not.toThrow();
      for (const r of layoutMText(M(code)).runs) expect(Number.isFinite(r.at.x + r.at.y)).toBe(true);
    }
  });

  it("caret notation: ^I is a tab, a caret and a space is a caret", () => {
    expect(mtextPlain("a^Ib")).toBe("a\tb");
    expect(mtextPlain("x^ 2")).toBe("x^2");
    expect(mtextPlain("x^2")).toBe("x^2");
    expect(mtextForDxf("a\tb\nc \\S1^2;")).toBe("a^Ib\\Pc \\S1^ 2;");
    expect(mtextForDxf(mtextForDxf("\\S1^2;"))).toBe("\\S1^ 2;");
  });
});

describe("MTEXT paragraph layout", () => {
  it("a list item hangs: the text after the tab lines up with the wrapped lines", () => {
    const e = M("\\pi-3,l4,t4;1.^Ialpha beta gamma delta epsilon zeta", { width: 30 });
    const lay = layoutMText(e);
    expect(startOf(e, "1.").x).toBeCloseTo(2, 9); // (4 - 3) x height
    expect(startOf(e, "alpha").x).toBeCloseTo(8, 9);
    const firstOfLine = new Map<number, number>();
    for (const r of lay.runs) firstOfLine.set(r.at.y, Math.min(firstOfLine.get(r.at.y) ?? Infinity, r.at.x));
    expect(firstOfLine.size).toBeGreaterThan(1);
    [...firstOfLine.values()].slice(1).forEach((x) => expect(x).toBeCloseTo(8, 9));
  });

  it("centre and right tab stops place what follows them; default stops are every four heights", () => {
    const e = M("\\pt,c20,r40;^Imid^Iend", { width: 0 });
    const lay = layoutMText(e);
    const w = (word: string) => layoutMText(M(word, { width: 0 })).width;
    expect(startOf(e, "mid").x + w("mid") / 2).toBeCloseTo(40, 6);
    expect(startOf(e, "end").x + w("end")).toBeCloseTo(80, 6);
    expect(lay.width).toBeCloseTo(80, 6);
    expect(startOf(M("^Ia"), "a").x).toBeCloseTo(8, 9);
    expect(startOf(M("ab^Ia"), "a").x).toBeCloseTo(8, 9);
  });

  it("alignment overrides the attachment, justified lines reach the right edge except the last", () => {
    const right = (e: MTextEntity) => {
      const by = new Map<number, number>();
      for (const r of layoutMText(e).runs) by.set(r.at.y, Math.max(by.get(r.at.y) ?? -Infinity, r.at.x + layoutMText(M(r.text, { width: 0 })).width));
      return [...by.values()];
    };
    expect(right(M("\\pqr;abc"))[0]).toBeCloseTo(100, 6);
    const r = right(M("\\pqj;one two three four five six seven eight nine ten", { width: 30 }));
    expect(r.length).toBeGreaterThan(1);
    r.slice(0, -1).forEach((x) => expect(x).toBeCloseTo(30, 6));
    expect(r[r.length - 1]).toBeLessThan(29);
  });
});

describe("MTEXT columns", () => {
  const text = Array.from({ length: 12 }, (_, i) => `n${i}`).join("\\P");
  const columnsOf = (e: MTextEntity) => new Set(layoutMText(e).runs.map((r) => Math.round(r.at.x))).size;

  it("flows by height, by explicit break and by given heights", () => {
    const fixed = M(text, { width: 20, columns: { type: "static", count: 2, gutter: 5, height: 20 } });
    expect(columnsOf(fixed)).toBe(2); // the last static column takes the overflow
    expect(layoutMText(fixed).width).toBeCloseTo(45, 9);
    expect(columnsOf(M(text, { width: 20, columns: { type: "dynamic", autoHeight: true, count: 1, gutter: 5, height: 10 } }))).toBe(4);
    const manual = M(text, { width: 20, columns: { type: "dynamic", count: 3, gutter: 5, heights: [6, 12, 0] } });
    expect(columnsOf(manual)).toBe(3);
    const broken = M("a\\Nb", { width: 20, columns: { type: "static", count: 2, gutter: 5, height: 50 } });
    expect(startOf(broken, "b").x).toBeCloseTo(25, 9);
    expect(startOf(broken, "b").y).toBeCloseTo(startOf(broken, "a").y, 9);
    expect(startOf({ ...broken, columns: { ...broken.columns!, reversed: true } }, "a").x).toBeCloseTo(25, 9);
  });

  it("scales with the entity", () => {
    const e = M(text, { width: 20, columns: { type: "dynamic", count: 3, gutter: 5, heights: [6, 12, 0] } });
    const big = kindTransform(e, [3, 0, 0, 3, 0, 0]) as MTextEntity;
    expect(layoutMText(big).width).toBeCloseTo(layoutMText(e).width * 3, 6);
    expect(columnsOf(big)).toBe(3);
  });

  it("round-trips through AC1032 in all three kinds, in another unit too, and turned", () => {
    for (const columns of [
      { type: "static", count: 3, gutter: 5, height: 20 },
      { type: "dynamic", autoHeight: true, count: 4, gutter: 5, height: 10 },
      { type: "dynamic", count: 3, gutter: 5, heights: [6, 12, 0], reversed: true },
    ] as MTextEntity["columns"][]) {
      const e = M(text, { width: 20, rotation: 0.5, attachment: 1, columns });
      const [r] = parseDxf(entitiesToDxf2018([e])).entities as MTextEntity[];
      expect(r).toMatchObject({ width: 20, height: 2, attachment: 1, text, columns });
      expect(r.rotation).toBeCloseTo(0.5, 6);
      const [i] = parseDxf(entitiesToDxf2018([e], { insUnits: 1, scale: 1 / 25.4 })).entities as MTextEntity[];
      expect(i.columns!.gutter).toBeCloseTo(5, 4);
      expect(i.at.x).toBeCloseTo(0, 6);
    }
  });

  it("an unturned MTEXT with an embedded object does not take the object's insertion point for a direction", () => {
    const e = M("a\\Nb", { at: { x: 30, y: 40 }, width: 20, columns: { type: "static", count: 2, gutter: 5, height: 20 } });
    const [r] = parseDxf(entitiesToDxf2018([e])).entities as MTextEntity[];
    expect(r.rotation).toBe(0);
  });

  const linked = (withSecond: boolean) =>
    ["0", "SECTION", "2", "ENTITIES",
      "0", "MTEXT", "5", "A1", "8", "Notes", "10", "0", "20", "0", "40", "2", "41", "20", "71", "1", "1", "first \\P",
      "1001", "ACAD", "1000", "ACAD_MTEXT_COLUMN_INFO_BEGIN", "1070", "75", "1070", "1", "1070", "79", "1070", "0", "1070", "76", "1070", "2",
      "1070", "78", "1070", "0", "1070", "48", "1040", "20", "1070", "49", "1040", "5", "1000", "ACAD_MTEXT_COLUMN_INFO_END",
      "1000", "ACAD_MTEXT_COLUMNS_BEGIN", "1070", "47", "1070", "2", "1005", "A2", "1000", "ACAD_MTEXT_COLUMNS_END",
      "1000", "ACAD_MTEXT_DEFINED_HEIGHT_BEGIN", "1070", "46", "1040", "10", "1000", "ACAD_MTEXT_DEFINED_HEIGHT_END",
      ...(withSecond ? ["0", "MTEXT", "5", "A2", "8", "Notes", "10", "25", "20", "0", "40", "2", "41", "20", "71", "1", "1", "second"] : []),
      "0", "ENDSEC", "0", "EOF", ""].join("\n");

  it("older files: the linked records are the columns of one text, not more entities", () => {
    const r = parseDxf(linked(true));
    expect(r.entities).toHaveLength(1);
    expect(r.entities[0]).toMatchObject({ type: "mtext", text: "first \\Psecond", width: 20, columns: { type: "static", count: 2, gutter: 5, height: 10 } });
    const cut = parseDxf(linked(false));
    expect(cut.entities).toHaveLength(1);
    expect(cut.warnings.join()).toMatch(/column/);
  });

  it("R12 draws every column as plain text", () => {
    const dxf = entitiesToDxf([M("a\\Nb", { width: 20, columns: { type: "static", count: 2, gutter: 5, height: 50 } })]);
    const xs = parseDxf(dxf).entities.map((e) => (e.type === "text" ? e.at.x : NaN));
    expect(xs[1] - xs[0]).toBeCloseTo(25, 5);
  });
});
