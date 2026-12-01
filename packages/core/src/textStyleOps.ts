import type { Command } from "./commands";
import type { SketchDocument } from "./document";
import type { BlockDefinition } from "./blocks/types";
import type { TableRecord } from "./tables";
import { STANDARD_TEXT_STYLE, TEXT_STYLE_PRESETS, textStyleOf, type TextStyle } from "./textStyle";

/**
 * D-01: the edits behind the text style manager. Each returns ONE command (one undo step) or null when it would
 * be refused. "Standard" always exists, whether or not the drawing stores a record for it, and cannot be renamed
 * or deleted.
 */

const TABLE = "textStyles";

/** Every style the manager lists: Standard first, then the drawing's own records. */
export function textStyleList(doc: SketchDocument): TextStyle[] {
  const own = doc.records(TABLE).map(textStyleOf);
  const standard = own.find((s) => s.name === STANDARD_TEXT_STYLE.name) ?? STANDARD_TEXT_STYLE;
  return [standard, ...own.filter((s) => s.name !== STANDARD_TEXT_STYLE.name)];
}

/** How many things name the style: texts, paragraph texts, block attributes and dimension styles. */
export function textStyleUsage(doc: SketchDocument, name: string): number {
  const standard = name === STANDARD_TEXT_STYLE.name;
  let n = 0;
  const count = (entities: readonly { type: string; style?: string }[]) => {
    for (const e of entities) if ((e.type === "text" || e.type === "mtext") && (e.style === name || (standard && !e.style))) n++;
  };
  count(doc.all() as readonly { type: string; style?: string }[]);
  for (const block of doc.records("blocks") as BlockDefinition[]) {
    count((block.entities ?? []) as readonly { type: string; style?: string }[]);
    for (const a of block.attributeDefs ?? []) if (a.textStyle === name) n++;
  }
  for (const r of doc.records("dimStyles")) if ((r as TableRecord).textStyle === name) n++;
  return n;
}

const validName = (doc: SketchDocument, name: string): boolean => {
  const t = name.trim();
  return !!t && !/[<>/\\":;?*|=,]/.test(t) && !textStyleList(doc).some((s) => s.name.toLowerCase() === t.toLowerCase());
};

/** A new style copied from `base` (a preset name picks the preset when the drawing has no style of that name). */
export function newTextStyleCommand(doc: SketchDocument, name: string, base: string = STANDARD_TEXT_STYLE.name): Command | null {
  if (!validName(doc, name)) return null;
  const from = textStyleList(doc).find((s) => s.name === base) ?? TEXT_STYLE_PRESETS.find((s) => s.name === base) ?? STANDARD_TEXT_STYLE;
  return { type: "put-table-record", table: TABLE, record: { ...from, name: name.trim() } };
}

/** One property of one style; every text using it follows. Null when the value changes nothing. */
export function editTextStyleCommand(doc: SketchDocument, name: string, patch: Partial<Omit<TextStyle, "name">>): Command | null {
  const style = textStyleList(doc).find((s) => s.name === name);
  if (!style) return null;
  const next = textStyleOf({ ...style, ...patch });
  const same = (Object.keys(next) as (keyof TextStyle)[]).every((k) => next[k] === style[k]);
  return same ? null : { type: "put-table-record", table: TABLE, record: next };
}

/** Renames a style and everything that names it, the current-style setting included. */
export function renameTextStyleCommand(doc: SketchDocument, from: string, to: string): Command | null {
  if (from === STANDARD_TEXT_STYLE.name || !doc.hasRecord(TABLE, from) || !validName(doc, to)) return null;
  const rename: Command = { type: "rename-table-record", table: TABLE, from, to: to.trim() };
  return doc.settings.currentTextStyle === from ? { type: "batch", commands: [rename, { type: "set-settings", patch: { currentTextStyle: to.trim() } }] } : rename;
}

/** Deletes an unused style (the current one falls back to Standard). */
export function deleteTextStyleCommand(doc: SketchDocument, name: string): Command | null {
  if (name === STANDARD_TEXT_STYLE.name || !doc.hasRecord(TABLE, name) || textStyleUsage(doc, name) > 0) return null;
  const remove: Command = { type: "delete-table-record", table: TABLE, name };
  return doc.settings.currentTextStyle === name ? { type: "batch", commands: [remove, { type: "set-settings", patch: { currentTextStyle: STANDARD_TEXT_STYLE.name } }] } : remove;
}

/** What new text takes from the current style: its name (omitted for Standard) and its fixed height, if it has one. */
export function currentTextStyleFields(doc: SketchDocument, height: number): { height: number; style?: string } {
  const name = doc.settings.currentTextStyle;
  const record = name ? doc.getRecord(TABLE, name) : undefined;
  if (!name || name === STANDARD_TEXT_STYLE.name || !record) {
    const standard = doc.getRecord(TABLE, STANDARD_TEXT_STYLE.name);
    const fixed = standard ? textStyleOf(standard).height : 0;
    return { height: fixed > 0 ? fixed : height };
  }
  const fixed = textStyleOf(record).height;
  return { height: fixed > 0 ? fixed : height, style: name };
}
