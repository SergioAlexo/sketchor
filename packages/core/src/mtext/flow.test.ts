import { describe, expect, it } from "vitest";
import type { MTextEntity } from "../entities";
import { explodeMText } from "./explode";
import { flowSegment, type MTextPart } from "./flow";
import { layoutMText } from "./layout";

/**
 * The canvas draws a font the layout never measured. Put word by word at the estimated positions, a paragraph shows a
 * different gap after every word; flowed carelessly, right-aligned and justified edges fray and underlines miss their text.
 */
const M = (text: string, over: Partial<MTextEntity> = {}): MTextEntity => ({ id: "m", type: "mtext", at: { x: 0, y: 0 }, text, height: 5, width: 80, rotation: 0, attachment: 1, ...over });
/** A proportional font unlike the estimate: narrow i/l/t/., wide M/W. */
const font = (part: MTextPart, text: string, height: number) => [...text].reduce((w, c) => w + (/[ilt.,]/.test(c) ? 0.25 : c === " " ? 0.28 : /[MW]/.test(c) ? 0.83 : 0.55), 0) * height * (part.bold ? 1.1 : 1);
const placed = (e: MTextEntity) =>
  layoutMText(e).segments.map((seg) => {
    const flow = flowSegment(seg, font);
    const words = flow.texts.map((w) => ({ ...w, x: seg.at.x + w.x, end: seg.at.x + w.x + font(w.part, w.text, w.height) * w.scaleX }));
    return { seg, words, rules: flow.rules };
  });
const gaps = (words: { x: number; end: number }[]) => words.slice(1).map((w, i) => w.x - words[i].end);
const SAMPLE = "Bolt M8 grade 8.8 torque 25 Nm";

describe("MTEXT drawn in a real font", () => {
  it("a line of one look is one text, wrapped where the layout wraps it", () => {
    const lay = layoutMText(M(SAMPLE));
    const texts = placed(M(SAMPLE)).map((p) => p.words.map((w) => w.text));
    expect(texts.flat().join(" ")).toBe(SAMPLE);
    expect(texts.every((t) => t.length === 1)).toBe(true);
    expect(texts).toHaveLength(new Set(lay.runs.map((r) => r.at.y)).size);
  });

  it("a change of look inside a line leaves no odd gap", () => {
    const [{ seg, words }] = placed(M("Bolt \\C1;M8\\C256; grade", { width: 0 }));
    expect(seg.parts.map((p) => p.text)).toEqual(["Bolt ", "M8", " grade"]);
    expect(words[1].x).toBeCloseTo(words[0].end, 9);
    expect(words[2].x).toBeCloseTo(words[1].end, 9);
  });

  it("right-aligned and centred lines keep that edge", () => {
    for (const [att, share] of [[3, 0], [2, 0]] as const) {
      const ps = placed(M(SAMPLE, { attachment: att }));
      expect(ps.length).toBeGreaterThan(1);
      for (const { words } of ps) expect(att === 3 ? words[0].end : (words[0].x + words[0].end) / 2).toBeCloseTo(share, 9);
    }
  });

  it("a justified line reaches both edges with equal gaps", () => {
    const [{ seg, words }] = placed(M(`\\pxqj;${SAMPLE}`));
    expect(seg.fit).toBe(true);
    expect(words[0].x).toBeCloseTo(0, 9);
    expect(words[words.length - 1].end).toBeCloseTo(80, 9);
    const g = gaps(words);
    for (const x of g) expect(x).toBeCloseTo(g[0], 9);
  });

  it("an underline is as long as its text, and a fraction stands right in it with an equally long bar", () => {
    const [under] = placed(M("a \\Ltwo three\\l b", { width: 0 }));
    expect(under.words.map((w) => w.text)).toEqual(["a ", "two three", " b"]);
    expect(under.rules).toHaveLength(1);
    expect([under.rules[0].x0, under.rules[0].x1]).toEqual([under.words[1].x, under.words[1].end]);
    const [frac] = placed(M("Drill \\S1/16; inch", { width: 0 }));
    const [text, top, bottom, after] = frac.words;
    expect([text.text, top.text, bottom.text, after.text]).toEqual(["Drill ", "1", "16", " inch"]);
    expect(top.y).toBeGreaterThan(0);
    expect(bottom.y).toBeLessThan(0);
    expect(frac.rules[0].x0).toBeCloseTo(text.end, 9);
    expect(frac.rules[0].x1).toBeCloseTo(after.x, 9);
    expect((top.x + top.end) / 2).toBeCloseTo((bottom.x + bottom.end) / 2, 9);
    expect(placed(M("\\S1^2;", { width: 0 }))[0].rules).toEqual([]);
  });

  it("after a tab the text sits on its stop: start, middle or end", () => {
    const at = (type: string) => placed(M(`\\pxt${type}10;Item\tten bolts`, { width: 0 }))[1].words[0];
    expect(at("").x).toBeCloseTo(50, 6);
    expect((at("c").x + at("c").end) / 2).toBeCloseTo(50, 6);
    expect(at("r").end).toBeCloseTo(50, 6);
  });

  it("a justified line in a font wider than the estimate squeezes rather than overlapping", () => {
    const [seg] = layoutMText(M(`\\pxqj;${SAMPLE}`)).segments;
    const wide = (p: MTextPart, t: string, h: number) => font(p, t, h) * 3;
    const w = flowSegment(seg, wide).texts.map((q) => ({ x: q.x, end: q.x + wide(q.part, q.text, q.height) * q.scaleX }));
    for (const g of gaps(w)) expect(g).toBeGreaterThan(0);
    expect(w[w.length - 1].end).toBeCloseTo(seg.width, 9);
  });

  it("the exported texts still stand word by word at the layout's positions", () => {
    const e = M(SAMPLE);
    const texts = explodeMText(e).flatMap((t) => (t.type === "text" ? [{ text: t.text, at: t.at }] : []));
    expect(texts).toEqual(layoutMText(e).runs.map((r) => ({ text: r.text, at: r.at })));
    expect(texts.map((t) => t.text)).toEqual(SAMPLE.split(" "));
  });
});
