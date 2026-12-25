// @vitest-environment jsdom
/**
 * Why this matters: the rich editor must hand back exactly the MTEXT codes it
 * was given (or the ones the browser's editing commands imply); a lossy bridge
 * would strip formatting from a drawing every time someone fixes a typo.
 */
import { describe, expect, it } from "vitest";
import { mtextPlain, parseMtext } from "@sketchor/core";
import { htmlToMtext, htmlToParagraphs, mtextToHtml } from "./domCodec";

const root = (html: string): HTMLElement => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

describe("mtext editor DOM codec", () => {
  it("round-trips codes through the DOM", () => {
    const src = "{\\fArial|b1|i0|c0|p0;Bold} plain\\P{\\c255;red}\\P\\S1/2; and {\\Lunder\\l}";
    const back = htmlToMtext(root(mtextToHtml(src)));
    expect(parseMtext(back)).toEqual(parseMtext(src));
  });

  it("keeps what the surface cannot edit: lists, tab stops, alignment, columns, fonts, heights, index colours", () => {
    for (const src of [
      "\\pi-3,l4,t4;1.^Ione\\P2.^Itwo\\P\\pi*,l*,t;after",
      "\\pxqc,sm1.5;title\\P\\pxqj;body\\Nsecond column\\N\\P",
      "{\\fSimplex|b0|i1|c0|p0;\\H2x;\\C3;\\W0.8;\\Q15;\\T1.2;big^Itab \\S1/2;} plain",
      "a^I^Ib\\P^I",
    ]) {
      expect(parseMtext(htmlToMtext(root(mtextToHtml(src))))).toEqual(parseMtext(src));
    }
  });

  it("a line split by Enter keeps its list properties, a recoloured span its font", () => {
    const el = root(mtextToHtml("\\pi-3,l4,t4;1.^Ione"));
    el.appendChild(el.firstChild!.cloneNode(true));
    expect(htmlToParagraphs(el).map((p) => p.props)).toEqual([1, 2].map(() => ({ indent: -3, left: 4, tabs: [{ at: 4 }] })));
    const span = root(mtextToHtml("{\\fSimplex|b0|i0|c0|p0;\\C3;x}"));
    (span.querySelector("span") as HTMLElement).style.color = "#00ff00";
    expect(htmlToParagraphs(span)[0].runs[0].fmt).toEqual({ font: "Simplex", color: "#00ff00" });
  });

  it("reads what execCommand produces (b, font color, div lines, br)", () => {
    const p = htmlToParagraphs(root('<div>a<b>b</b></div><div><br></div><div><font color="#ff0000">c</font></div>'));
    expect(p).toHaveLength(3);
    expect(p[0].runs).toMatchObject([{ text: "a" }, { text: "b", fmt: { bold: true } }]);
    expect(p[1].runs).toHaveLength(0);
    expect(p[2].runs[0]).toMatchObject({ text: "c", fmt: { color: "#ff0000" } });
    expect(mtextPlain(htmlToMtext(root("one<br>two")))).toBe("one\ntwo");
  });

  it("handles empty and hostile markup", () => {
    expect(htmlToMtext(root(""))).toBe("");
    expect(mtextPlain(htmlToMtext(root('<div>{\\x}</div><script>1</script>')))).toContain("{\\x}");
  });
});
