import { useEffect, useRef, useState } from "react";
import { currentTextStyleFields, newEntityId, type MParaProps } from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { nextEntityName } from "@sketchor/core";
import { htmlToMtext, mtextToHtml, paragraphCss, propsFromCode, propsToCode, TAB_HTML } from "./domCodec";
import { useMTextUi } from "./mtextUi";
import { t } from "../i18n";

/**
 * The MTEXT rich editor (D-04): a contentEditable surface with a toolbar
 * (bold/italic/underline/strike, colour, stacked fractions, bullets, numbered
 * lines, symbols) over the MTEXT codes - `domCodec.ts` converts both ways, so
 * what you edit is what `parseMtext` lays out. OK is one `add-entity` /
 * `update-entity` (one undo step). Ctrl+Enter confirms, Esc cancels.
 */

const SYMBOLS = ["Ø", "±", "°", "≈", "≤", "≥", "△", "⌀", "⌴", "⌵", "⏥", "☐", "²", "³", "α", "β", "μ", "Ω"];

const btn: React.CSSProperties = { minWidth: 28, height: 26, padding: "0 6px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--bg)", color: "var(--text)", cursor: "pointer" };
const field: React.CSSProperties = { width: 64, height: 24, background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: 4, padding: "0 4px" };

export function MTextEditor() {
  const draft = useMTextUi((s) => s.draft);
  const close = useMTextUi((s) => s.close);
  if (!draft) return null;
  return <Editor key={draft.id ?? "new"} draft={draft} close={close} />;
}

function Editor({ draft, close }: { draft: NonNullable<ReturnType<typeof useMTextUi.getState>["draft"]>; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(draft.width);
  const [height, setHeight] = useState(draft.height);
  const [attachment, setAttachment] = useState(draft.attachment);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = draft.text ? mtextToHtml(draft.text) : "<div><br></div>";
    try {
      document.execCommand("styleWithCSS", false, "true");
    } catch {
      /* not supported: the codec reads <b>/<font> too */
    }
    el.focus();
  }, [draft]);

  const cmd = (name: string, value?: string) => {
    ref.current?.focus();
    document.execCommand(name, false, value);
  };

  /** The block (direct child of the editor) holding the caret. */
  const caretBlock = (): HTMLElement | null => {
    const sel = window.getSelection();
    let n: Node | null = sel?.anchorNode ?? null;
    while (n && n.parentNode !== ref.current) n = n.parentNode;
    return n instanceof HTMLElement ? n : null;
  };

  /** The lines the selection touches (the caret's one when nothing is selected). */
  const selectedBlocks = (): HTMLElement[] => {
    const sel = window.getSelection();
    const root = ref.current;
    if (!root || !sel || sel.rangeCount === 0) return [];
    const range = sel.getRangeAt(0);
    const hit = Array.from(root.children).filter((c): c is HTMLElement => c instanceof HTMLElement && range.intersectsNode(c));
    const caret = caretBlock();
    return hit.length ? hit : caret ? [caret] : [];
  };

  const setProps = (b: HTMLElement, change: (p: MParaProps) => MParaProps) => {
    const next = change(propsFromCode(b.dataset.mtp) ?? {});
    const code = propsToCode(next);
    if (code) b.dataset.mtp = code;
    else delete b.dataset.mtp;
    b.style.cssText = paragraphCss(next);
  };

  /** Makes the line a list item: the mark, a tab, and a hanging indent the wrapped lines follow. */
  const listItem = (make: (index: number) => string) => {
    const root = ref.current;
    for (const b of selectedBlocks()) {
      const index = Array.prototype.indexOf.call(root!.children, b) + 1;
      setProps(b, (p) => ({ ...p, indent: -2, left: 2, tabs: [{ at: 2 }] }));
      b.insertAdjacentHTML("afterbegin", TAB_HTML);
      b.insertBefore(document.createTextNode(make(index)), b.firstChild);
    }
  };

  const align = (value: string) => {
    for (const b of selectedBlocks()) setProps(b, ({ align: _, ...p }) => (value ? { ...p, align: value as MParaProps["align"] } : p));
  };

  const stack = () => {
    const sel = window.getSelection();
    const text = sel?.toString() ?? "";
    const m = /^(.*?)([/#^])(.*)$/.exec(text);
    if (!m || !sel || sel.rangeCount === 0) return;
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
    cmd("insertHTML", `<span class="mt-stack" contenteditable="false" data-top="${esc(m[1])}" data-bottom="${esc(m[3])}" data-bar="${m[2]}">${esc(m[1])}${m[2]}${esc(m[3])}</span>`);
  };

  const ok = () => {
    const el = ref.current;
    if (!el) return;
    const code = htmlToMtext(el);
    const isBlank = code.replace(/\\P/g, "").trim() === "";
    const w = Math.max(0, width);
    const h = height > 0 ? height : draft.height;
    if (draft.id) {
      const cur = doc.get(draft.id);
      if (cur && cur.type === "mtext") {
        if (isBlank) bus.execute({ type: "delete-entities", ids: [draft.id] });
        else bus.execute({ type: "update-entity", entity: { ...cur, text: code, width: w, height: h, attachment } });
      }
    } else if (!isBlank) {
      bus.execute({
        type: "add-entity",
        entity: {
          id: newEntityId(),
          type: "mtext",
          name: nextEntityName(doc, "mtext"),
          layer: useApp.getState().activeLayer,
          at: draft.at,
          width: w,
          attachment,
          text: code,
          rotation: draft.rotation,
          ...currentTextStyleFields(doc, h),
        },
      });
    }
    close();
  };

  return (
    // A click outside keeps the text, as in AutoCAD: only Esc and the cross throw it away.
    <div className="cmdpalette-backdrop" onMouseDown={ok} data-testid="mtext-editor">
      <div
        className="shortcuts-panel"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") close();
          else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ok();
        }}
        style={{ width: "min(640px, 94vw)" }}
      >
        <div className="shortcuts-panel-head">
          <h2>{draft.id ? t("mtext.edit") : t("mtext.heading")}</h2>
          <button className="shortcuts-panel-close" onClick={close} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: "8px 12px", alignItems: "center" }}>
          <button style={{ ...btn, fontWeight: "bold" }} title={t("mtext.bold")} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("bold")} data-testid="mtext-bold">B</button>
          <button style={{ ...btn, fontStyle: "italic" }} title={t("mtext.italic")} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("italic")} data-testid="mtext-italic">I</button>
          <button style={{ ...btn, textDecoration: "underline" }} title={t("mtext.underline")} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("underline")} data-testid="mtext-underline">U</button>
          <button style={{ ...btn, textDecoration: "line-through" }} title={t("mtext.strike")} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd("strikeThrough")} data-testid="mtext-strike">S</button>
          <input type="color" title={t("mtext.colour")} defaultValue="#ff0000" style={{ width: 30, height: 26, padding: 0 }} onChange={(e) => cmd("foreColor", e.target.value)} />
          <button style={btn} title={t("mtext.stack")} onMouseDown={(e) => e.preventDefault()} onClick={stack} data-testid="mtext-stack">a/b</button>
          <button style={btn} title={t("mtext.bullet")} onMouseDown={(e) => e.preventDefault()} onClick={() => listItem(() => "•")} data-testid="mtext-bullet">&bull;</button>
          <button style={btn} title={t("mtext.number")} onMouseDown={(e) => e.preventDefault()} onClick={() => listItem((i) => `${i}.`)} data-testid="mtext-number">1.</button>
          <select style={{ ...field, width: 110 }} value="" title={t("mtext.align")} onChange={(e) => align(e.target.value === "auto" ? "" : e.target.value)} data-testid="mtext-align">
            <option value="" disabled>{t("mtext.align")}</option>
            <option value="auto">{t("mtext.alignAuto")}</option>
            <option value="l">{t("mtext.alignLeft")}</option>
            <option value="c">{t("mtext.alignCenter")}</option>
            <option value="r">{t("mtext.alignRight")}</option>
            <option value="j">{t("mtext.alignJustify")}</option>
          </select>
          <select
            style={{ ...field, width: 64 }}
            value=""
            title={t("mtext.symbols")}
            onChange={(e) => e.target.value && cmd("insertText", e.target.value)}
            data-testid="mtext-symbols"
          >
            <option value="">{t("mtext.symbol")}</option>
            {SYMBOLS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div
          ref={ref}
          contentEditable
          suppressContentEditableWarning
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey) return;
            e.preventDefault();
            cmd("insertHTML", TAB_HTML);
          }}
          data-testid="mtext-surface"
          style={{ minHeight: 140, maxHeight: "40vh", overflow: "auto", margin: "0 12px", padding: 8, border: "1px solid var(--border)", borderRadius: 4, background: "var(--canvas-bg)", color: "var(--text)", userSelect: "text", outline: "none" }}
        />
        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, padding: "10px 12px", alignItems: "center" }}>
          <label>
            {t("common.height")}{" "}<input style={field} type="number" min={0} step="any" value={height} onChange={(e) => setHeight(Number(e.target.value))} data-testid="mtext-height" />
          </label>
          <label>
            {t("mtext.width")}{" "}<input style={field} type="number" min={0} step="any" value={width} onChange={(e) => setWidth(Number(e.target.value))} data-testid="mtext-width" />
          </label>
          <label>
            {t("mtext.attach")}{" "}
            <select style={{ ...field, width: 110 }} value={attachment} onChange={(e) => setAttachment(Number(e.target.value))} data-testid="mtext-attachment">
              {[t("mtext.topLeft"), t("mtext.topCenter"), t("mtext.topRight"), t("mtext.middleLeft"), t("mtext.middleCenter"), t("mtext.middleRight"), t("mtext.bottomLeft"), t("mtext.bottomCenter"), t("mtext.bottomRight")].map((n, i) => (
                <option key={n} value={i + 1}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <span style={{ flex: 1 }} />
          <button style={btn} onClick={close}>{t("common.cancel")}</button>
          <button style={{ ...btn, background: "var(--accent)", color: "#fff" }} onClick={ok} data-testid="mtext-ok">{t("common.ok")}</button>
        </div>
      </div>
    </div>
  );
}
