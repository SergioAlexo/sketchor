/**
 * D-05: the style of a colleague's callouts (MLEADERSTYLE). If this regresses, opening and saving their drawing resets
 * every callout to a default look in their CAD, or writes an arrow size where the text height belongs.
 */
import { describe, expect, it } from "vitest";
import "../kinds/builtin";
import { parseDxf } from "../dxf";
import { entitiesToDxf2018 } from "../dxfw";
import type { DimensionEntity } from "../entities";
import type { TableRecord } from "../tables";
import type { TextStyle } from "../textStyle";
import { withDimHost, type DimHost } from "./context";
import { addLeaderLine, buildLeader } from "./leaderOps";
import { layoutOf } from "./resolve";
import { newStyleCommand, withStyleField } from "./styleOps";
import type { LeaderStyleExtras } from "./dxfLeaderStyle";

type V = string | number;
const pairs = (...p: V[]) => p.join("\n") + "\n";
const RED = (0xc2ff0000 | 0) as number;
const BYLAYER = (0xc0000000 | 0) as number;

const STYLE = (h: string, over: Record<number, V> = {}) => {
  const base: [number, V][] = [
    [179, 2], [170, 2], [171, 1], [172, 0], [90, 3], [40, 0.5], [41, 0], [173, 1], [91, RED], [92, 35], [290, 1], [42, 1], [291, 1], [43, 5], [3, "a description"],
    [341, "B1"], [44, 3], [300, ""], [342, "F1"], [174, 6], [175, 0], [176, 0], [178, 6], [93, BYLAYER], [45, 4], [292, 0], [297, 1], [46, 7], [94, BYLAYER],
    [47, 1], [49, 1], [140, 1], [294, 1], [141, 0], [177, 0], [142, 1], [295, 0], [296, 0], [143, 2], [271, 0], [272, 9], [273, 10],
  ];
  return pairs(0, "MLEADERSTYLE", 5, h, 330, "D1", 100, "AcDbMLeaderStyle") + base.map(([c, v]) => pairs(c, over[c] ?? v)).join("");
};

/** A MULTILEADER drawn with the given sizes, pointing at style `h`. */
const ML = (h: string, text = 4, arrow = 3, arrowHandle = "B1") =>
  pairs(0, "MULTILEADER", 5, "E1", 8, "0", 100, "AcDbMLeader", 270, 2, 300, "CONTEXT_DATA{", 40, 1, 10, 20, 20, 10, 30, 0, 41, text, 140, arrow, 290, 1, 304, "NOTE", 340, "F1") +
  pairs(302, "LEADER{", 290, 1, 291, 1, 10, 15, 20, 10, 30, 0, 11, 1, 21, 0, 31, 0, 90, 0, 40, 5, 304, "LEADER_LINE{", 10, 0, 20, 0, 30, 0, 91, 0, 305, "}", 303, "}", 301, "}") +
  pairs(340, h, 90, 0, 170, 1, 291, 1, 41, 5, 42, arrow, 342, arrowHandle, 172, 2);

interface File {
  dimStyle?: V[];
  styles?: [name: string, handle: string, over?: Record<number, V>][];
  entities?: string;
  insUnits?: number;
}
const file = ({ dimStyle, styles = [["Callout", "A1"]], entities = ML("A1"), insUnits = 4 }: File = {}) =>
  pairs(0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, insUnits, 0, "ENDSEC", 0, "SECTION", 2, "TABLES") +
  pairs(0, "TABLE", 2, "STYLE", 70, 1, 0, "STYLE", 5, "F1", 2, "Notes", 70, 0, 40, 0, 41, 1, 3, "arial.ttf", 0, "ENDTAB") +
  (dimStyle ? pairs(0, "TABLE", 2, "DIMSTYLE", 70, 1, 0, "DIMSTYLE", 105, "C1", ...dimStyle, 0, "ENDTAB") : "") +
  pairs(0, "TABLE", 2, "BLOCK_RECORD", 70, 1, 0, "BLOCK_RECORD", 5, "B1", 2, "_Dot", 0, "ENDTAB", 0, "ENDSEC") +
  pairs(0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 8, 0, 2, "_Dot", 70, 0, 10, 0, 20, 0, 0, "CIRCLE", 8, 0, 10, 0, 20, 0, 40, 0.5, 0, "ENDBLK", 0, "ENDSEC") +
  pairs(0, "SECTION", 2, "ENTITIES") + entities + pairs(0, "ENDSEC", 0, "SECTION", 2, "OBJECTS") +
  pairs(0, "DICTIONARY", 5, "D0", 330, 0, 3, "ACAD_MLEADERSTYLE", 350, "D1", 0, "DICTIONARY", 5, "D1", 330, "D0", ...styles.flatMap(([n, h]) => [3, n, 350, h])) +
  styles.map(([, h, over]) => STYLE(h, over)).join("") +
  pairs(0, "ENDSEC", 0, "EOF");

const extras = (r: TableRecord | undefined) => r?.mleader as LeaderStyleExtras;
const leaderOf = (r: ReturnType<typeof parseDxf>) => r.entities.find((e): e is DimensionEntity => e.type === "dimension")!;
/** The drawing a file opens as, for its styles. */
const hostOf = (r: ReturnType<typeof parseDxf>): DimHost => ({ get: () => undefined, getRecord: (t, n) => (t === "dimStyles" ? r.dimStyles.find((s) => s.name === n) : undefined), tablesRevision: 1 });
const save = (r: ReturnType<typeof parseDxf>, insUnits = 4, foreign = true) => {
  const text = withDimHost(hostOf(r), () => entitiesToDxf2018(r.entities, { insUnits, scale: insUnits === 1 ? 1 / 25.4 : 1, blocks: r.blocks, dimStyles: r.dimStyles, textStyles: r.textStyles as TextStyle[] }));
  return foreign ? text.replaceAll("SKETCHOR_DATA", "OTHER_DATA") : text;
};
/** Group values of the MLEADERSTYLE objects in a file, by dictionary name. */
const written = (text: string) => {
  const dict = /3\nACAD_MLEADERSTYLE\n350\n([0-9A-F]+)\n/.exec(text)?.[1];
  const names = [...(text.split(`0\nDICTIONARY\n5\n${dict}\n`)[1]?.split("\n0\n")[0] ?? "").matchAll(/3\n(.+)\n350\n([0-9A-F]+)/g)];
  return Object.fromEntries(
    names.map(([, name, h]) => {
      const lines = text.split(`0\nMLEADERSTYLE\n5\n${h}\n`)[1].split("AcDbMLeaderStyle\n")[1].split("\n");
      const groups: Record<string, string> = { handle: h };
      for (let i = 0; i + 1 < lines.length && lines[i] !== "0"; i += 2) groups[lines[i]] = lines[i + 1];
      return [name, groups] as const;
    }),
  );
};

describe("reading", () => {
  it("makes a style record of it, named by its dictionary, and the leader keeps no sizes of its own", () => {
    const r = parseDxf(file());
    const rec = r.dimStyles.find((s) => s.name === "Callout")!;
    expect(rec).toMatchObject({ textHeight: 4, arrowSize: 3, gap: 1, leaderArrow: "dot", textStyle: "Notes", lineColor: "#ff0000", lineWeight: 0.35 });
    expect(rec.textColor).toBeUndefined(); // by layer: the leader's own colour
    expect(extras(rec)).toMatchObject({ landing: 5, alignSpace: 7, breakGap: 2, only: true });
    expect(leaderOf(r)).toMatchObject({ style: "Callout", landing: 5, textOverride: "NOTE" });
    expect(leaderOf(r).overrides).toBeUndefined();
  });

  it("a leader drawn otherwise than its style keeps the difference", () => {
    expect(leaderOf(parseDxf(file({ entities: ML("A1", 6, 3) }))).overrides).toEqual({ textHeight: 6 });
    expect(leaderOf(parseDxf(file({ entities: ML("A1", 4, 3, "0") }))).overrides).toEqual({ leaderArrow: "closed" });
  });

  it("a scaled style in an inch file is drawn at the size the record states", () => {
    const r = parseDxf(file({ insUnits: 1, styles: [["Callout", "A1", { 142: 2 }]], entities: ML("A1", 8, 6) }));
    const d = leaderOf(r);
    expect(d.overrides).toBeUndefined();
    expect(layoutOf(d, hostOf(r)).text!.height).toBeCloseTo(8 * 25.4, 6);
  });

  it("stands beside a different DIMSTYLE of the same name, and shares one that draws the same", () => {
    const beside = parseDxf(file({ dimStyle: [2, "Standard", 140, 0.18, 41, 0.18], styles: [["Standard", "A1"]] }));
    expect(beside.dimStyles.map((s) => s.name)).toEqual(["Standard", "Standard (leader)"]);
    expect(leaderOf(beside).style).toBe("Standard (leader)");
    expect(beside.dimStyles[0].textHeight).toBe(0.18);
    const plain = { 341: "0", 342: "0", 91: BYLAYER, 92: -2 };
    const shared = parseDxf(file({ dimStyle: [2, "Callout", 140, 4, 41, 3, 147, 1], styles: [["Callout", "A1", plain]], entities: ML("A1", 4, 3, "0") }));
    expect(shared.dimStyles.map((s) => s.name)).toEqual(["Callout"]);
    expect(extras(shared.dimStyles[0]).only).toBeUndefined();
  });

  it("brings in an unused style the author made, not the unused defaults every file has", () => {
    const r = parseDxf(file({ entities: "", styles: [["Standard", "A1"], ["Annotative", "A2"], ["Weld notes", "A3"]] }));
    expect(r.dimStyles.map((s) => s.name)).toEqual(["Weld notes"]);
  });

  it("survives damaged records: nonsense numbers, missing names, truncation", () => {
    const r = parseDxf(file({ styles: [["Callout", "A1", { 45: "x", 44: -3, 42: "NaN", 142: 0, 91: "1e999", 43: "", 341: "ZZ" }]] }));
    const rec = r.dimStyles.find((s) => s.name === "Callout")!;
    expect(rec.textHeight).toBeUndefined();
    expect(rec.arrowSize).toBeUndefined();
    expect(rec.scale).toBeUndefined();
    expect(leaderOf(r).textOverride).toBe("NOTE");
    expect(() => save(r)).not.toThrow();
    const text = file();
    for (let i = 0; i < text.length; i += 53) expect(() => parseDxf(text.slice(0, i))).not.toThrow();
    expect(parseDxf(file({ entities: ML("FFFF") })).entities.some((e) => e.type === "dimension")).toBe(true);
  });
});

describe("writing", () => {
  it("another program finds the style it made: same name, same values, and the leader pointing at it", () => {
    const text = save(parseDxf(file()));
    const st = written(text).Callout;
    const num = (c: number) => Number(st[c]);
    expect([45, 44, 42, 43, 46, 143, 142].map(num)).toEqual([4, 3, 1, 5, 7, 2, 1]);
    expect([90, 40, 174, 175, 178, 297, 273, 92, 91, 93, 94].map(num)).toEqual([3, 0.5, 6, 0, 6, 1, 10, 35, RED, BYLAYER, BYLAYER]);
    const handleNamed = (type: string, name: string) => new RegExp(`0\\n${type}\\n5\\n([0-9A-F]+)\\n(?:(?!\\n0\\n)[\\s\\S])*?\\n2\\n${name}\\n`).exec(text)![1];
    expect(st[341]).toBe(handleNamed("BLOCK_RECORD", "_Dot"));
    expect(st[342]).toBe(handleNamed("STYLE", "Notes"));
    expect(text.split("0\nMULTILEADER\n")[1]).toContain(`301\n}\n340\n${st.handle}\n`);
    expect(text).not.toMatch(/AcDbDimStyleTableRecord\n2\nCallout\n/); // leaders only: no DIMSTYLE
  });

  it("survives save and re-open, with and without Sketchor's own record, in mm and in inches", () => {
    for (const units of [4, 1]) {
      const first = parseDxf(file({ dimStyle: [2, "Standard", 140, 0.18, 41, 0.18], styles: [["Standard", "A1"], ["Weld notes", "A3", { 45: 9 }]] }));
      const own = parseDxf(save(first, units, false));
      expect(own.dimStyles).toEqual(first.dimStyles);
      const foreign = parseDxf(save(first, units));
      expect(foreign.dimStyles.map((s) => s.name).sort()).toEqual(first.dimStyles.map((s) => s.name).sort());
      const a = first.dimStyles.find((s) => s.name === "Standard (leader)")!;
      const b = foreign.dimStyles.find((s) => s.name === "Standard (leader)")!;
      expect(b.textHeight).toBeCloseTo(a.textHeight as number, 4);
      expect(extras(b).landing).toBeCloseTo(5, 4);
      expect(extras(b).props).toEqual(extras(a).props);
      expect(leaderOf(foreign).style).toBe("Standard (leader)");
      expect(leaderOf(foreign).overrides).toBeUndefined();
    }
  });

  it("each multileader points at the style it uses; 44 is the arrow and 45 the text", () => {
    const lead = (id: string, style?: string): DimensionEntity => ({ ...addLeaderLine(buildLeader([{ x: 0, y: 0 }, { x: 10, y: 10 }], { text: "A" }, { id })!, { x: 0, y: 25 }), ...(style ? { style } : {}) });
    const dimStyles = [{ name: "Big", textHeight: 7, arrowSize: 5 }] as TableRecord[];
    const text = entitiesToDxf2018([lead("a"), lead("b", "Big")], { dimStyles });
    const st = written(text);
    expect(Object.keys(st)).toEqual(["Standard", "Big"]);
    expect([Number(st.Big[44]), Number(st.Big[45])]).toEqual([5, 7]);
    expect(text.split("0\nMULTILEADER\n").slice(1).map((t) => /301\n\}\n340\n([0-9A-F]+)/.exec(t)![1])).toEqual([st.Standard.handle, st.Big.handle]);
    expect(text).toMatch(/AcDbDimStyleTableRecord\n2\nBig\n/);
    // Re-opening our own file adds no styles.
    expect(parseDxf(text).dimStyles.filter((s) => s.name === "Big")).toEqual(dimStyles);
  });

  it("a leader style that a dimension came to use is written as a DIMSTYLE too", () => {
    const r = parseDxf(file());
    const dim: DimensionEntity = { id: "d1", type: "dimension", kind: "aligned", defPoints: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 0, y: 10 }], driving: false, style: "Callout" };
    expect(entitiesToDxf2018([...r.entities, dim], { dimStyles: r.dimStyles })).toMatch(/AcDbDimStyleTableRecord\n2\nCallout\n/);
  });
});

describe("editing in the style manager", () => {
  const rec = () => parseDxf(file({ dimStyle: [2, "Standard", 140, 0.18], styles: [["Standard", "A1"]] })).dimStyles.find((s) => s.name === "Standard (leader)")!;

  it("changing a field keeps the leader-only values; a copy is written under its own name", () => {
    const edited = withStyleField(rec(), "textHeight", 5);
    expect(edited.textHeight).toBe(5);
    expect(edited.mleader).toEqual(rec().mleader);
    const copy = newStyleCommand([], rec(), "Mine") as { record: TableRecord };
    expect(extras(copy.record)).toMatchObject({ landing: 5 });
    expect(extras(copy.record).name).toBeUndefined();
  });
});
