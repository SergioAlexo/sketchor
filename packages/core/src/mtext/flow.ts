import type { MTextGlyphRun } from "./layout";
import type { Point } from "../geometry";

/**
 * Drawing MTEXT in a font other than the one it was laid out with. The layout measures with an estimate, so words put
 * one by one at its positions get uneven gaps on a canvas. A segment - a line, or what stands between two tabs - is
 * drawn as one instead: its words, fractions and underlines follow each other as the font has them, and only the
 * segment as a whole is held to the layout.
 */
export interface MTextPart extends Omit<MTextGlyphRun, "at" | "rotation"> {
  /** Heights above the baseline of the lines drawn along the text (underline, overline, strike). */
  rules?: number[];
  /** A fraction or tolerance instead of `text`; `bar` "^" has none drawn. `sh` = the height of its two texts. */
  stack?: { top: string; bottom: string; bar: string; sh: number };
}

export interface MTextSegment {
  /** Baseline start, world space. */
  at: Point;
  rotation: number;
  /** What the layout gave it, in the entity's units. */
  width: number;
  /** Justified: it fills `width` exactly, the blanks take up the difference. */
  fit: boolean;
  /** Otherwise which part of it keeps its place: 0 the start, 0.5 the middle, 1 the end. */
  anchor: number;
  /** One look each, blanks included. */
  parts: MTextPart[];
}

export interface MTextFlow {
  /** Baseline starts, from the segment's own start; `scaleX` is a horizontal squeeze (1 = none). */
  texts: { part: MTextPart; text: string; height: number; x: number; y: number; scaleX: number }[];
  /** Horizontal lines: underlines and fraction bars. */
  rules: { x0: number; x1: number; y: number }[];
}

/** Baselines of a stack's two texts and its bar above the line's baseline, as fractions of the line's and the stack's text heights. */
export function stackOffsets(h: number, sh: number, bar: string): { top: number; bottom: number; bar: number | null } {
  return bar === "^" ? { top: h * 0.3, bottom: -h * 0.3, bar: null } : { top: h * 0.4, bottom: -sh * 0.95 - h * 0.05, bar: h * 0.3 };
}

/** A blank is never drawn narrower than this share of the font's own; past that the letters are squeezed. */
const MIN_BLANK = 0.5;

/** Where everything in `seg` goes; `measure` is the advance width of a text at a height in the font of its part. */
export function flowSegment(seg: MTextSegment, measure: (part: MTextPart, text: string, height: number) => number): MTextFlow {
  const widthOf = (p: MTextPart) => (p.stack ? Math.max(measure(p, p.stack.top, p.stack.sh), measure(p, p.stack.bottom, p.stack.sh)) + p.height * 0.1 : measure(p, p.text, p.height));
  const widths = seg.parts.map(widthOf);
  const total = widths.reduce((a, b) => a + b, 0);
  let blanks = 0;
  let blankWidth = 0;
  for (const p of seg.fit ? seg.parts : []) {
    const n = p.stack ? 0 : p.text.split(" ").length - 1;
    blanks += n;
    if (n > 0) blankWidth += n * measure(p, " ", p.height);
  }
  const extra = blanks > 0 ? Math.max(seg.width - total, -(1 - MIN_BLANK) * blankWidth) / blanks : 0;
  const filled = total + extra * blanks;
  const scaleX = blanks > 0 && filled > seg.width && filled > 0 ? seg.width / filled : 1;
  const out: MTextFlow = { texts: [], rules: [] };
  let x = blanks > 0 ? 0 : (seg.width - total) * seg.anchor;
  seg.parts.forEach((part, i) => {
    const from = x;
    if (part.stack) {
      const { top, bottom, bar, sh } = part.stack;
      const y = stackOffsets(part.height, sh, bar);
      const middle = (text: string) => (x + (widths[i] - measure(part, text, sh)) / 2) * scaleX;
      out.texts.push({ part, text: top, height: sh, x: middle(top), y: y.top, scaleX }, { part, text: bottom, height: sh, x: middle(bottom), y: y.bottom, scaleX });
      x += widths[i];
      if (y.bar !== null) out.rules.push({ x0: from * scaleX, x1: x * scaleX, y: y.bar });
      return;
    }
    if (blanks === 0) {
      if (part.text.trim()) out.texts.push({ part, text: part.text, height: part.height, x, y: 0, scaleX });
      x += widths[i];
    } else {
      const blank = measure(part, " ", part.height) + extra;
      part.text.split(" ").forEach((word, k) => {
        if (k > 0) x += blank;
        if (!word) return;
        out.texts.push({ part, text: word, height: part.height, x: x * scaleX, y: 0, scaleX });
        x += measure(part, word, part.height);
      });
    }
    for (const y of part.rules ?? []) out.rules.push({ x0: from * scaleX, x1: x * scaleX, y });
  });
  return out;
}
