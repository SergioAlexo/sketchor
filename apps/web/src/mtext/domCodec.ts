import { parseMtext, serializeMtext, type MFmt, type MParagraph, type MParaProps, type MRun } from "@sketchor/core";

/**
 * D-04: the rich editor's contentEditable <-> MTEXT codes bridge. The DOM is
 * only a view: `mtextToHtml` renders the parsed runs, `htmlToMtext` reads
 * whatever the browser's editing commands produced (`<b>`, `<span style>`,
 * `<font color>`, `<div>` lines, `<br>`) back into runs and codes.
 *
 * What a browser has no editing command for travels as MTEXT codes in data attributes, so an edit cannot lose it:
 * `data-mtp` on a line (indents, tab stops, alignment; a line split by Enter keeps it, as list items need) and
 * `data-mtf` on a span (font, height, width factor, index colour...). A tab and a column break are uneditable marks.
 */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `#rrggbb` for a stored colour; ACI index colours get no CSS (they follow the entity colour). */
const cssColor = (c?: string) => (c && c.startsWith("#") ? c : undefined);

/** Paragraph properties as the code `data-mtp` holds ("" for none). */
export const propsToCode = (props: MParaProps | undefined): string => (props ? serializeMtext([{ runs: [], props }]) : "");
/** And back; anything unreadable is no properties. */
export const propsFromCode = (code: string | undefined): MParaProps | undefined => (code ? parseMtext(code)[0].props : undefined);

/** The part of a run's format the DOM cannot show or edit, as codes. */
function hiddenFmt(f: MFmt): string {
  const { bold: _b, italic: _i, underline: _u, overline: _o, strike: _s, color, ...rest } = f;
  const fmt: MFmt = { ...rest, ...(color && !cssColor(color) ? { color } : {}) };
  return Object.keys(fmt).length ? serializeMtext([{ runs: [{ kind: "text", text: "x", fmt }] }]) : "";
}

function readHiddenFmt(code: string | undefined): MFmt {
  if (!code) return {};
  const { bold: _b, italic: _i, underline: _u, overline: _o, strike: _s, ...rest } = parseMtext(code)[0].runs[0]?.fmt ?? {};
  return rest;
}

/** The look of a line with these properties: what the layout will do, in units of the surface's font size. */
export function paragraphCss(p: MParaProps | undefined): string {
  if (!p) return "";
  const align = { l: "left", c: "center", r: "right", j: "justify", d: "justify" };
  return [
    p.align ? `text-align:${align[p.align]}` : "",
    p.left ? `padding-left:${p.left}em` : "",
    p.right ? `padding-right:${p.right}em` : "",
    p.indent ? `text-indent:${p.indent}em` : "",
  ]
    .filter(Boolean)
    .join(";");
}

/** A tab, as the uneditable mark the surface shows it by. */
export const TAB_HTML = '<span class="mt-tab" contenteditable="false">\u21e5&#8195;</span>';
const COLUMN_HTML = '<span class="mt-col" contenteditable="false">\u25a5</span>';

export function mtextToHtml(code: string): string {
  return parseMtext(code)
    .map((p) => {
      const inner = p.runs
        .map((r) => {
          const hidden = hiddenFmt(r.fmt);
          const data = hidden ? ` data-mtf="${esc(hidden)}"` : "";
          const style = [
            r.fmt.bold ? "font-weight:bold" : "",
            r.fmt.italic ? "font-style:italic" : "",
            [r.fmt.underline ? "underline" : "", r.fmt.overline ? "overline" : "", r.fmt.strike ? "line-through" : ""].filter(Boolean).join(" ")
              ? `text-decoration:${[r.fmt.underline ? "underline" : "", r.fmt.overline ? "overline" : "", r.fmt.strike ? "line-through" : ""].filter(Boolean).join(" ")}`
              : "",
            cssColor(r.fmt.color) ? `color:${cssColor(r.fmt.color)}` : "",
          ]
            .filter(Boolean)
            .join(";");
          if (r.kind === "tab") return style || data ? `<span${data}${style ? ` style="${style}"` : ""}>${TAB_HTML}</span>` : TAB_HTML;
          if (r.kind === "stack") {
            return `<span class="mt-stack" contenteditable="false" data-top="${esc(r.top)}" data-bottom="${esc(r.bottom)}" data-bar="${r.bar}"${data}${style ? ` style="${style}"` : ""}>${esc(r.top)}${r.bar}${esc(r.bottom)}</span>`;
          }
          const t = esc(r.text);
          return style || data ? `<span${data}${style ? ` style="${style}"` : ""}>${t}</span>` : t;
        })
        .join("");
      const code = propsToCode(p.props);
      const css = paragraphCss(p.props);
      return `<div${code ? ` data-mtp="${esc(code)}"` : ""}${css ? ` style="${css}"` : ""}>${p.column ? COLUMN_HTML : ""}${inner || "<br>"}</div>`;
    })
    .join("");
}

function hexOf(css: string): string | undefined {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(css.trim());
  if (m) return "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("");
  const h = /^#([0-9a-f]{6})$/i.exec(css.trim());
  if (h) return "#" + h[1].toLowerCase();
  const s = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(css.trim());
  return s ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase() : undefined;
}

/** What an element's own style says about the run format. */
function styleFmt(el: HTMLElement): MFmt {
  const f: MFmt = {};
  const st = el.style;
  if (!st) return f;
  if (st.fontWeight === "bold" || Number(st.fontWeight) >= 600) f.bold = true;
  if (st.fontStyle === "italic") f.italic = true;
  const td = st.textDecorationLine || st.textDecoration || "";
  if (td.includes("underline")) f.underline = true;
  if (td.includes("overline")) f.overline = true;
  if (td.includes("line-through")) f.strike = true;
  const color = st.color ? hexOf(st.color) : undefined;
  if (color) f.color = color;
  return f;
}

const BLOCKS = new Set(["DIV", "P", "LI", "UL", "OL", "H1", "H2", "H3"]);

/** Reads an editor root back into paragraphs of runs. */
export function htmlToParagraphs(root: Node): MParagraph[] {
  const paras: MParagraph[] = [];
  let cur: MRun[] = [];
  let open = false;
  let props: MParaProps | undefined;
  let column = false;
  const endLine = () => {
    paras.push({ runs: cur, ...(props ? { props } : {}), ...(column && paras.length > 0 ? { column: true as const } : {}) });
    cur = [];
    column = false;
    open = false;
  };
  const push = (text: string, fmt: MFmt) => {
    const last = cur[cur.length - 1];
    if (last && last.kind === "text" && JSON.stringify(last.fmt) === JSON.stringify(fmt)) last.text += text;
    else cur.push({ kind: "text", text, fmt: { ...fmt } });
    open = true;
  };
  const visit = (node: Node, fmt: MFmt) => {
    if (node.nodeType === 3) {
      const t = (node.nodeValue ?? "").replace(/​/g, "").replace(/ /g, " ").replace(/\r?\n/g, " ");
      if (t) push(t, fmt);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.tagName;
    if (tag === "BR") {
      endLine();
      return;
    }
    if (el.classList?.contains("mt-stack")) {
      const bar = (el.dataset.bar ?? "/") as "/" | "#" | "^";
      cur.push({ kind: "stack", top: el.dataset.top ?? "", bottom: el.dataset.bottom ?? "", bar, fmt: { ...fmt, ...readHiddenFmt(el.dataset.mtf), ...styleFmt(el) } });
      open = true;
      return;
    }
    if (el.classList?.contains("mt-tab")) {
      cur.push({ kind: "tab", fmt: { ...fmt } });
      open = true;
      return;
    }
    if (el.classList?.contains("mt-col")) {
      column = true;
      open = true;
      return;
    }
    const next: MFmt = { ...fmt, ...readHiddenFmt(el.dataset?.mtf) };
    if (tag === "B" || tag === "STRONG") next.bold = true;
    if (tag === "I" || tag === "EM") next.italic = true;
    if (tag === "U") next.underline = true;
    if (tag === "S" || tag === "STRIKE" || tag === "DEL") next.strike = true;
    if (tag === "FONT" && el.getAttribute("color")) next.color = hexOf(el.getAttribute("color")!) ?? next.color;
    Object.assign(next, styleFmt(el));
    const block = BLOCKS.has(tag);
    if (block && open) endLine();
    const outer = props;
    // Lines the browser nests inside another (pasted markup) follow it; a line of our own says what it has.
    if (block && (el.dataset?.mtp !== undefined || el.parentNode === root)) props = propsFromCode(el.dataset?.mtp);
    el.childNodes.forEach((c) => visit(c, next));
    if (block && open) endLine();
    props = outer;
  };
  root.childNodes.forEach((c) => visit(c, {}));
  if (open || paras.length === 0) endLine();
  return paras;
}

/** The MTEXT codes for an editor root. */
export function htmlToMtext(root: Node): string {
  return serializeMtext(htmlToParagraphs(root));
}
