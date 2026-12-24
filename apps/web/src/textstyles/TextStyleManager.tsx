import { useState } from "react";
import {
  STANDARD_TEXT_STYLE,
  TEXT_STYLE_PRESETS,
  canvasFontFamily,
  deleteTextStyleCommand,
  editTextStyleCommand,
  newTextStyleCommand,
  renameTextStyleCommand,
  textStyleList,
  textStyleUsage,
  ttfFontFor,
  shxFontFor,
  type Command,
  type TextStyle,
} from "@sketchor/core";
import { bus, doc, useApp } from "../state/store";
import { useTextStyleUi } from "./textStyleUi";
import { addFontFile } from "./fontStore";
import { useEscape } from "../useEscape";
import { t } from "../i18n";

/**
 * D-01: the text style manager - the drawing's styles, the properties of the selected one with a sample, and
 * which one new text takes. Every change is one undo step and restyles all text using the style. The decisions
 * (what may be renamed or deleted) are core's `textStyleOps.ts`.
 */

const SHX = ["txt", "simplex", "romans", "isocp", "gost"];

export function TextStyleManager() {
  const open = useTextStyleUi((s) => s.open);
  const setOpen = useTextStyleUi((s) => s.setOpen);
  useApp((s) => s.revision);
  const [selected, setSelected] = useState("");
  const [newName, setNewName] = useState("");
  const [note, setNote] = useState("");
  useEscape(open, () => setOpen(false));
  if (!open) return null;

  const styles = textStyleList(doc);
  const current = styles.some((s) => s.name === doc.settings.currentTextStyle) ? doc.settings.currentTextStyle! : STANDARD_TEXT_STYLE.name;
  const style = styles.find((s) => s.name === selected) ?? styles.find((s) => s.name === current)!;
  const used = textStyleUsage(doc, style.name);
  const builtin = style.name === STANDARD_TEXT_STYLE.name;
  const missingPresets = TEXT_STYLE_PRESETS.filter((p) => !styles.some((s) => s.name === p.name));

  const run = (command: Command | null, done: string, refused: string): boolean => {
    if (command) bus.execute(command);
    setNote(command ? done : refused);
    return !!command;
  };
  const edit = (patch: Partial<Omit<TextStyle, "name">>) => {
    const command = editTextStyleCommand(doc, style.name, patch);
    if (command) bus.execute(command);
  };
  const create = (name: string, base: string) => {
    if (run(newTextStyleCommand(doc, name, base), t("textstyles.added", { name: name.trim() }), t("textstyles.nameTaken"))) {
      setSelected(name.trim());
      setNewName("");
    }
  };

  const number = (label: string, key: "height" | "widthFactor" | "oblique", hint: string) => (
    <label className="textstyle-field">
      <span>{label}</span>
      <input
        type="number"
        step="any"
        data-testid={`textstyle-${key}`}
        key={`${style.name}:${style[key]}`}
        defaultValue={style[key]}
        onBlur={(e) => {
          const n = Number(e.target.value);
          if (e.target.value !== "" && Number.isFinite(n)) edit({ [key]: n });
        }}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      />
      <span className="dimstyle-current">{hint}</span>
    </label>
  );

  const ttf = style.font.startsWith("ttf:");
  const fontLoaded = ttf ? !!ttfFontFor(style.font) : !!shxFontFor(style.font);
  return (
    <div className="cmdpalette-backdrop" onMouseDown={() => setOpen(false)} data-testid="textstyle-manager">
      <div className="shortcuts-panel dimstyle-panel textstyle-panel" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="shortcuts-panel-head">
          <h2>{t("textstyles.heading")}</h2>
          <button className="shortcuts-panel-close" onClick={() => setOpen(false)} aria-label={t("common.close")}>
            &#10005;
          </button>
        </div>
        <div className="dimstyle-body">
          <div className="dimstyle-list">
            {styles.map((s) => (
              <button key={s.name} className={`dimstyle-item ${s.name === style.name ? "on" : ""}`} data-testid={`textstyle-item-${s.name}`} onClick={() => setSelected(s.name)}>
                {s.name}
                {s.name === current && <span className="dimstyle-current">{" "}{t("styles.current")}</span>}
              </button>
            ))}
            <div className="dimstyle-actions">
              <input type="text" placeholder={t("styles.newName")} value={newName} data-testid="textstyle-new-name" onChange={(e) => setNewName(e.target.value)} />
              <button className="btn ghost sm" data-testid="textstyle-new" onClick={() => create(newName, style.name)}>
                {t("styles.newFrom")}
              </button>
              <button
                className="btn ghost sm"
                data-testid="textstyle-rename"
                disabled={builtin}
                onClick={() => {
                  if (run(renameTextStyleCommand(doc, style.name, newName), t("textstyles.renamed"), t("textstyles.needName"))) {
                    setSelected(newName.trim());
                    setNewName("");
                  }
                }}
              >
                {t("textstyles.rename")}
              </button>
              {missingPresets.map((p) => (
                <button key={p.name} className="btn ghost sm" data-testid={`textstyle-preset-${p.name}`} onClick={() => create(p.name, p.name)}>
                  {t("textstyles.add", { name: p.name })}
                </button>
              ))}
            </div>
          </div>
          <div className="dimstyle-main">
            <div
              className="textstyle-sample"
              data-testid="textstyle-sample"
              style={{
                fontFamily: canvasFontFamily(style.font),
                transform: `scale(${style.backwards ? -style.widthFactor : style.widthFactor}, ${style.upsideDown ? -1 : 1}) skewX(${-style.oblique}deg)`,
              }}
            >
              {"AaBb 123 Ø±°"}
            </div>
            <label className="textstyle-field">
              <span>{t("textstyles.font")}</span>
              <select data-testid="textstyle-font" value={ttf ? "ttf" : style.font} onChange={(e) => edit({ font: e.target.value === "ttf" ? "ttf:Arial" : e.target.value })}>
                <option value="sketchor-stroke">{t("textstyles.stroke")}</option>
                {[...new Set([...SHX.map((n) => `shx:${n}`), ...(style.font.startsWith("shx:") ? [style.font] : [])])].map((f) => (
                  <option key={f} value={f}>
                    {f.slice(4)}.shx
                  </option>
                ))}
                <option value="ttf">{t("textstyles.system")}</option>
              </select>
              {ttf && (
                <input
                  type="text"
                  data-testid="textstyle-family"
                  key={style.font}
                  defaultValue={style.font.slice(4)}
                  onBlur={(e) => e.target.value.trim() && edit({ font: `ttf:${e.target.value.trim()}` })}
                  onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                />
              )}
              {(ttf || style.font.startsWith("shx:")) && (
                // D-01: a loaded .ttf / .otf gives the canvas the real face and laser SVG / TXTEXP the real letter outlines; a loaded .shx its strokes.
                <button
                  className="btn ghost sm"
                  data-testid="textstyle-load-font"
                  title={fontLoaded ? t("textstyles.loadedTitle") : t("textstyles.loadTitle")}
                  onClick={() => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = ttf ? ".ttf,.ttc,.otf,.otc,font/ttf,font/otf" : ".shx";
                    input.onchange = async () => {
                      const file = input.files?.[0];
                      if (!file) return;
                      const got = await addFontFile(file);
                      if ("error" in got) window.alert(got.error);
                      else edit({ font: got.font });
                    };
                    input.click();
                  }}
                >
                  {fontLoaded ? t("textstyles.loaded") : ttf ? t("textstyles.loadTtf") : t("textstyles.loadShx")}
                </button>
              )}
            </label>
            {number(t("common.height"), "height", t("textstyles.heightHint"))}
            {number(t("textstyles.widthFactor"), "widthFactor", "")}
            {number(t("textstyles.oblique"), "oblique", t("textstyles.degrees"))}
            <label className="textstyle-field">
              <span>{t("textstyles.backwards")}</span>
              <input type="checkbox" data-testid="textstyle-backwards" checked={style.backwards} onChange={(e) => edit({ backwards: e.target.checked })} />
            </label>
            <label className="textstyle-field">
              <span>{t("textstyles.upsideDown")}</span>
              <input type="checkbox" data-testid="textstyle-upsidedown" checked={style.upsideDown} onChange={(e) => edit({ upsideDown: e.target.checked })} />
            </label>
            <div className="dimstyle-scope">
              <button className="btn sm" data-testid="textstyle-current" disabled={style.name === current} onClick={() => run({ type: "set-settings", patch: { currentTextStyle: style.name } }, t("textstyles.nowUses", { name: style.name }), "")}>
                {t("styles.setCurrent")}
              </button>
              <button
                className="btn ghost sm"
                data-testid="textstyle-delete"
                disabled={builtin || used > 0}
                onClick={() => run(deleteTextStyleCommand(doc, style.name), t("textstyles.deleted"), t("textstyles.notDeleted"))}
              >
                {t("common.delete")}
              </button>
              <span className="dimstyle-current">
                {t("textstyles.usedBy", { count: used })}
              </span>
            </div>
            {note && <div className="shortcuts-desc" data-testid="textstyle-note">{note}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
