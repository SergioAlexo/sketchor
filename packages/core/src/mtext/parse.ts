/**
 * D-04: MTEXT inline codes <-> a small run model.
 *
 * `parseMtext` reads the DXF MTEXT grammar (`\P`, `\L..\l`, `\O..\o`, `\K..\k`,
 * `\C`/`\c` colour, `\H` height, `\W` width factor, `\Q` oblique, `\T` tracking,
 * `\f`/`\F` font + bold/italic, `\S` stacked fractions, `\~`, `\U+XXXX`,
 * `%%c %%d %%p`, `{...}` scopes, `\\ \{ \}` escapes). Anything unknown is
 * dropped, never thrown. `serializeMtext` writes the model back so that
 * `parse(serialize(p))` equals `p`.
 *
 * Paragraph properties (`\pxi-2,l2,qc,t2,c8,r12;`) are read into
 * {@link MParaProps}: indents and tab stops as multiples of the entity height,
 * inherited by the following paragraphs until changed or until the `{...}`
 * scope that set them closes. `\N` starts a new column. `^I` is a tab, `^J` a
 * line break and `^ ` a literal caret (DXF's caret notation).
 */

export interface MFmt {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  overline?: boolean;
  strike?: boolean;
  /** CSS colour (`#rrggbb`), or `aci:N` for an AutoCAD index colour. */
  color?: string;
  /** Height as a multiple of the entity height (`\H2x;`) or absolute (`\H2.5;`). */
  heightScale?: number;
  heightAbs?: number;
  widthFactor?: number;
  /** Oblique angle in degrees. */
  oblique?: number;
  tracking?: number;
  font?: string;
}

export type MRun =
  | { kind: "text"; text: string; fmt: MFmt }
  | { kind: "stack"; top: string; bottom: string; bar: "/" | "#" | "^"; fmt: MFmt }
  | { kind: "tab"; fmt: MFmt };

/** One tab stop: `at` in multiples of the entity height, from the left edge of the text box. */
export interface MTabStop {
  at: number;
  /** Absent = left-adjusted. */
  type?: "c" | "r";
}

/** What `\p...;` says about a paragraph. Defaults are left out, so a plain paragraph has no `props` at all. */
export interface MParaProps {
  /** First line, relative to `left` (negative = hanging, as lists use). */
  indent?: number;
  left?: number;
  right?: number;
  /** Left, centre, right, justified, distributed. Absent = follow the entity's attachment. */
  align?: "l" | "c" | "r" | "j" | "d";
  tabs?: MTabStop[];
  /** Properties Sketchor has no model for (paragraph spacing, ...), written back as they were. */
  extra?: string[];
}

export interface MParagraph {
  runs: MRun[];
  props?: MParaProps;
  /** The paragraph starts a new column (`\N` instead of `\P`). */
  column?: true;
}

const SYMBOLS: Record<string, string> = { c: "\u00d8", d: "\u00b0", p: "\u00b1" };

function sameFmt(a: MFmt, b: MFmt): boolean {
  const ka = Object.keys(a) as (keyof MFmt)[];
  const kb = Object.keys(b) as (keyof MFmt)[];
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
}

const LENGTHS = { i: "indent", l: "left", r: "right" } as const;

/** `cur` changed by the argument of one `\p...;` code. */
function paraProps(cur: MParaProps, arg: string): MParaProps {
  const next: MParaProps = { ...cur };
  let inTabs = false;
  for (const raw of arg.split(",")) {
    let seg = raw.trim();
    // `x` only marks that properties follow; it has no meaning of its own.
    while (!inTabs && /^x/.test(seg)) seg = seg.slice(1);
    if (!inTabs && seg[0] === "t") {
      inTabs = true;
      seg = seg.slice(1);
      delete next.tabs;
    }
    if (seg === "") continue;
    if (inTabs) {
      const m = /^\[?([cr]?)([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\]?$/i.exec(seg);
      if (m) next.tabs = [...(next.tabs ?? []), { at: Number(m[2]), ...(m[1] ? { type: m[1].toLowerCase() as "c" | "r" } : {}) }];
      else if (seg !== "*") next.extra = [...(next.extra ?? []).filter((x) => x !== seg), seg];
      continue;
    }
    const key = LENGTHS[seg[0] as keyof typeof LENGTHS];
    const value = Number(seg.slice(1));
    if (key && (seg[1] === "*" || seg.length === 1 || Number.isFinite(value))) {
      if (seg[1] !== "*" && value) next[key] = value;
      else delete next[key];
    } else if (seg[0] === "q") {
      if (/^q[lcrjd]$/.test(seg)) next.align = seg[1] as MParaProps["align"];
      else delete next.align;
    } else {
      // The later of two values for one unknown property wins.
      const name = /^[a-z]+/i.exec(seg)?.[0] ?? seg;
      const others = (next.extra ?? []).filter((x) => (/^[a-z]+/i.exec(x)?.[0] ?? x) !== name);
      next.extra = [...others, seg];
    }
  }
  return next;
}

const hasProps = (p: MParaProps) => Object.keys(p).length > 0;

const num6 = (v: number) => String(+v.toFixed(6));

/** The `\p...;` code that turns the inherited `from` into `to` ("" when nothing changes). */
function propsCode(from: MParaProps, to: MParaProps): string {
  const parts: string[] = [];
  for (const [letter, key] of Object.entries(LENGTHS) as [string, "indent" | "left" | "right"][]) {
    if ((from[key] ?? 0) !== (to[key] ?? 0)) parts.push(`${letter}${num6(to[key] ?? 0)}`);
  }
  if (from.align !== to.align) parts.push(`q${to.align ?? "*"}`);
  if ((from.extra ?? []).join() !== (to.extra ?? []).join()) parts.push(...(to.extra ?? []));
  const tabs = (p: MParaProps) => (p.tabs ?? []).map((t) => `${t.type ?? ""}${num6(t.at)}`).join();
  // Everything after `t` is read as tab stops, so it goes last.
  if (tabs(from) !== tabs(to)) parts.push(`t${tabs(to)}`);
  return parts.length ? `\\px${parts.join()};` : "";
}

/** Parses MTEXT inline codes into paragraphs of runs. Never throws. */
export function parseMtext(src: string): MParagraph[] {
  const paras: MParagraph[] = [{ runs: [] }];
  const stack: { fmt: MFmt; props: MParaProps }[] = [];
  let fmt: MFmt = {};
  let props: MParaProps = {};
  let buf = "";
  const flush = () => {
    if (!buf) return;
    const runs = paras[paras.length - 1].runs;
    const last = runs[runs.length - 1];
    if (last && last.kind === "text" && sameFmt(last.fmt, fmt)) last.text += buf;
    else runs.push({ kind: "text", text: buf, fmt: { ...fmt } });
    buf = "";
  };
  /** The current paragraph takes the properties in force. */
  const applyProps = () => {
    const p = paras[paras.length - 1];
    if (hasProps(props)) p.props = props;
    else delete p.props;
  };
  const breakTo = (column: boolean) => {
    flush();
    paras.push({ runs: [], ...(column ? { column: true as const } : {}) });
    applyProps();
  };
  const tab = () => {
    flush();
    paras[paras.length - 1].runs.push({ kind: "tab", fmt: { ...fmt } });
  };
  const set = (patch: Partial<MFmt>) => {
    flush();
    fmt = { ...fmt, ...patch };
    for (const k of Object.keys(fmt) as (keyof MFmt)[]) if (fmt[k] === undefined || fmt[k] === false) delete fmt[k];
  };
  const n = src.length;
  for (let i = 0; i < n; i++) {
    const ch = src[i];
    if (ch === "{") {
      flush();
      stack.push({ fmt, props });
    } else if (ch === "}") {
      flush();
      const outer = stack.pop();
      if (outer) {
        fmt = outer.fmt;
        if (outer.props !== props) {
          props = outer.props;
          // Text already in the paragraph keeps what it was set with; an empty one belongs to what follows.
          if (paras[paras.length - 1].runs.length === 0) applyProps();
        }
      }
    } else if (ch === "%" && src[i + 1] === "%" && SYMBOLS[(src[i + 2] ?? "").toLowerCase()]) {
      buf += SYMBOLS[src[i + 2].toLowerCase()];
      i += 2;
    } else if (ch === "\\") {
      const c = src[i + 1];
      if (c === undefined) break;
      i++;
      if (c === "\\" || c === "{" || c === "}") buf += c;
      else if (c === "P") breakTo(false);
      else if (c === "N") breakTo(true);
      else if (c === "~") buf += "\u00a0";
      else if (c === "L") set({ underline: true });
      else if (c === "l") set({ underline: false });
      else if (c === "O") set({ overline: true });
      else if (c === "o") set({ overline: false });
      else if (c === "K") set({ strike: true });
      else if (c === "k") set({ strike: false });
      else if (c === "U" && src[i + 1] === "+") {
        const m = /^\+([0-9a-fA-F]{4})/.exec(src.slice(i + 1));
        if (m) {
          buf += String.fromCharCode(parseInt(m[1], 16));
          i += 5;
        }
      } else if ("CcHWTQAfFSp".includes(c)) {
        const end = src.indexOf(";", i + 1);
        const arg = end < 0 ? src.slice(i + 1) : src.slice(i + 1, end);
        i = end < 0 ? n : end;
        const num = parseFloat(arg);
        if (c === "C" && Number.isFinite(num)) set({ color: `aci:${Math.round(num)}` });
        else if (c === "c" && Number.isFinite(num)) {
          const v = Math.round(num) >>> 0; // 0xBBGGRR
          const hex = (x: number) => x.toString(16).padStart(2, "0");
          set({ color: `#${hex(v & 255)}${hex((v >> 8) & 255)}${hex((v >> 16) & 255)}` });
        } else if (c === "H" && Number.isFinite(num) && num > 0) {
          if (/x$/i.test(arg.trim())) set({ heightScale: num, heightAbs: undefined });
          else set({ heightAbs: num, heightScale: undefined });
        } else if (c === "W" && Number.isFinite(num) && num > 0) set({ widthFactor: num });
        else if (c === "Q" && Number.isFinite(num)) set({ oblique: num });
        else if (c === "T" && Number.isFinite(num)) set({ tracking: num });
        else if (c === "f" || c === "F") {
          const parts = arg.split("|");
          const flag = (k: string) => parts.some((p) => p === `${k}1`);
          set({ font: parts[0] || undefined, bold: flag("b") || undefined, italic: flag("i") || undefined });
        } else if (c === "p") {
          props = paraProps(props, arg);
          applyProps();
        } else if (c === "S") {
          const m = /^(.*?)([/#^])(.*)$/s.exec(arg.replace(/\^ /g, "^").replace(/\\([/#^])/g, "\u0001$1"));
          flush();
          const run: MRun = m
            ? { kind: "stack", top: m[1].replace(/\u0001/g, ""), bottom: m[3].replace(/\u0001/g, ""), bar: m[2] as "/" | "#" | "^", fmt: { ...fmt } }
            : { kind: "text", text: arg, fmt: { ...fmt } };
          paras[paras.length - 1].runs.push(run);
        }
      }
      // else: unknown code, dropped.
    } else if (ch === "^" && src[i + 1] !== undefined && "IJM ".includes(src[i + 1])) {
      const c = src[++i];
      if (c === "I") tab();
      else if (c === "J") breakTo(false);
      else if (c === " ") buf += "^";
    } else if (ch === "\t") tab();
    else if (ch === "\n") {
      // Raw newlines are not MTEXT; treat as a paragraph break so pasted text still wraps sensibly.
      breakTo(false);
    } else if (ch !== "\r") buf += ch;
  }
  flush();
  return paras;
}

const esc = (s: string) => s.replace(/[\\{}]/g, (c) => `\\${c}`);
/** A caret that would read as caret notation is written as `^ `. */
const escText = (s: string) => esc(s).replace(/\^(?=[IJM ]|$)/g, "^ ").replace(/\u00a0/g, "\\~");

function fmtPrefix(f: MFmt): string {
  let s = "";
  if (f.font !== undefined || f.bold || f.italic) s += `\\f${f.font ?? "Arial"}|b${f.bold ? 1 : 0}|i${f.italic ? 1 : 0}|c0|p0;`;
  if (f.color) {
    if (f.color.startsWith("aci:")) s += `\\C${f.color.slice(4)};`;
    else {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(f.color);
      if (m) s += `\\c${parseInt(m[1], 16) + parseInt(m[2], 16) * 256 + parseInt(m[3], 16) * 65536};`;
    }
  }
  if (f.heightScale !== undefined) s += `\\H${f.heightScale}x;`;
  if (f.heightAbs !== undefined) s += `\\H${f.heightAbs};`;
  if (f.widthFactor !== undefined) s += `\\W${f.widthFactor};`;
  if (f.oblique !== undefined) s += `\\Q${f.oblique};`;
  if (f.tracking !== undefined) s += `\\T${f.tracking};`;
  if (f.underline) s += "\\L";
  if (f.overline) s += "\\O";
  if (f.strike) s += "\\K";
  return s;
}

/** Writes paragraphs of runs back as MTEXT inline codes (one `{...}` scope per formatted run). */
export function serializeMtext(paras: readonly MParagraph[]): string {
  let inherited: MParaProps = {};
  return paras
    .map((p, i) => {
      const props = p.props ?? {};
      const code = propsCode(inherited, props);
      inherited = props;
      const text = p.runs
        .map((r) => {
          const pre = fmtPrefix(r.fmt);
          const body =
            r.kind === "text"
              ? escText(r.text)
              : r.kind === "tab"
                ? "^I"
                : `\\S${esc(r.top).replace(/[/#^]/g, "\\$&")}${r.bar === "^" ? "^ " : r.bar}${esc(r.bottom).replace(/[/#^]/g, "\\$&")};`;
          return pre ? `{${pre}${body}}` : body;
        })
        .join("");
      return (i === 0 ? "" : p.column ? "\\N" : "\\P") + code + text;
    })
    .join("");
}

/**
 * MTEXT codes as they may stand in a DXF group: raw tabs and line breaks become codes (a raw break would end the
 * group), and the bar of a tolerance stack gets the space DXF's caret notation needs (`\\S1^2;` is a control character
 * to other programs).
 */
export function mtextForDxf(src: string): string {
  return src
    .replace(/\r\n?|\n/g, "\\P")
    .replace(/\t/g, "^I")
    .replace(/\\S[^;]*;/g, (m) => m.replace(/([^\\])\^(?! )/, "$1^ "));
}

/** The visible text of MTEXT codes with paragraphs joined by `\n` (stacks as `top/bottom`). */
export function mtextPlain(src: string): string {
  return parseMtext(src)
    .map((p) => p.runs.map((r) => (r.kind === "text" ? r.text : r.kind === "tab" ? "\t" : `${r.top}${r.bar}${r.bottom}`)).join(""))
    .join("\n");
}
