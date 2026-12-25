/** Text in an R12 file, a thumbnail or an engraving is these strokes: a wrong scale or pivot cuts the label in the wrong place. */
import { expect, it } from "vitest";
import { textToStrokes } from "./font";

const O = { x: 0, y: 0 };
const flat = (text: string, at = O, height = 1, angle = 0) => textToStrokes(text, at, height, angle).flat();

it("scales with the height and starts on the insertion point's baseline", () => {
  const unit = flat("H");
  expect(Math.min(...unit.map((p) => p.y))).toBe(0);
  expect(Math.max(...unit.map((p) => p.y))).toBe(1);
  flat("H", { x: 3, y: 4 }, 10).forEach((p, i) => {
    expect(p.x).toBeCloseTo(3 + 10 * unit[i].x, 9);
    expect(p.y).toBeCloseTo(4 + 10 * unit[i].y, 9);
  });
});

it("advances by the same step per letter, spaces included", () => {
  const first = flat("I");
  const shift = (text: string) => flat(text)[0].x - first[0].x;
  expect(shift(" I")).toBeGreaterThan(0);
  expect(shift("  I")).toBeCloseTo(2 * shift(" I"), 9);
  const two = textToStrokes("II", O, 1, 0);
  const step = two[two.length / 2][0].x - two[0][0].x;
  const four = textToStrokes("IIII", O, 1, 0);
  expect(four[(four.length * 3) / 4][0].x - four[0][0].x).toBeCloseTo(3 * step, 9);
});

it("turns about the insertion point", () => {
  const at = { x: 5, y: -2 };
  const straight = flat("AB", at, 3);
  flat("AB", at, 3, Math.PI / 2).forEach((p, i) => {
    expect(p.x).toBeCloseTo(at.x - (straight[i].y - at.y), 9);
    expect(p.y).toBeCloseTo(at.y + (straight[i].x - at.x), 9);
  });
});

it("draws lowercase as capitals, and leaves a gap for a letter it doesn't have", () => {
  expect(flat("ab")).toEqual(flat("AB"));
  expect(flat("☃")).toEqual([]);
  expect(flat("")).toEqual([]);
  expect(flat("☃A")[0].x).toBeGreaterThan(flat("A")[0].x);
});
