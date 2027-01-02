import type { BlockDefinition } from "./blocks/types";
import { rewireReferences } from "./clipboard";
import type { Command } from "./commands";
import type { Constraint } from "./constraints";
import type { SketchDocument } from "./document";
import { newEntityId, type Entity } from "./entities";
import type { Group } from "./groups";
import type { TableRecord } from "./tables";
import type { TextStyle } from "./textStyle";

/** What a parsed file carries besides its model-space entities. */
export interface ImportExtras {
  groups?: Group[];
  constraints?: Constraint[];
  params?: TableRecord[];
  configurations?: TableRecord[];
  patterns?: TableRecord[];
  features?: TableRecord[];
  sketches?: TableRecord[];
  foreign?: TableRecord[];
  dimStyles?: TableRecord[];
  linetypes?: TableRecord[];
  layers?: TableRecord[];
  layouts?: TableRecord[];
  paperEntities?: Entity[];
  sheetSet?: Record<string, string>;
  colorNames?: Record<string, string>;
  annotation?: { scale?: string; scales?: string[]; allVisible?: boolean };
}

/**
 * The commands that bring a parsed file into `doc`, replacing its drawing or
 * adding to it; run them as one batch. Shared by the app and the CLI. `added`
 * holds the ids the entities end up with (an add-import renames clashes).
 */
export function importCommands(
  doc: SketchDocument,
  entities: Entity[],
  replace: boolean,
  blocks: readonly BlockDefinition[] = [],
  textStyles: readonly TextStyle[] = [],
  extras: ImportExtras = {},
): { commands: Command[]; added: string[] } {
  const commands: Command[] = [];
  if (!replace) {
    // Ids restored from SKETCHOR XDATA may already exist here: an add-import gets fresh ids, and the id-keyed extras are dropped.
    if (entities.some((e) => doc.get(e.id))) {
      // What names another entity (a hatch's boundary, a dimension's geometry) must follow the new ids, not the drawing's own entities.
      const idMap = new Map(entities.map((e) => [e.id, doc.get(e.id) ? newEntityId() : e.id] as const));
      entities = entities.map((e) => rewireReferences({ ...e, id: idMap.get(e.id)! }, idMap));
    }
    // D-12: a table's block name is made up on import (TABLE1...), so a clash is another table, not the same block again.
    const names = new Map<string, string>();
    const taken = new Set(blocks.map((b) => b.name));
    for (const b of blocks) {
      if (!b.table || !doc.hasRecord("blocks", b.name)) continue;
      let i = 1;
      while (doc.hasRecord("blocks", `TABLE${i}`) || taken.has(`TABLE${i}`)) i++;
      names.set(b.name, `TABLE${i}`);
      taken.add(`TABLE${i}`);
    }
    if (names.size > 0) {
      const renamed = (e: Entity): Entity => (e.type === "insert" && names.has(e.block) ? { ...e, block: names.get(e.block)! } : e);
      entities = entities.map(renamed);
      blocks = blocks.map((b) => ({ ...b, name: names.get(b.name) ?? b.name, entities: b.entities.map(renamed) }));
    }
    extras = { dimStyles: extras.dimStyles, linetypes: extras.linetypes, colorNames: extras.colorNames };
  }
  if (replace) {
    const ids = doc.all().map((e) => e.id);
    if (ids.length) commands.push({ type: "delete-entities", ids });
    // A fresh file brings its own layers: what was hidden or locked in the old drawing must not carry over by name.
    for (const r of doc.records("layers")) commands.push({ type: "delete-table-record", table: "layers", name: r.name });
    for (const r of doc.records("blocks")) commands.push({ type: "delete-table-record", table: "blocks", name: r.name });
    for (const r of doc.records("textStyles")) commands.push({ type: "delete-table-record", table: "textStyles", name: r.name });
    for (const r of doc.records("dimStyles")) commands.push({ type: "delete-table-record", table: "dimStyles", name: r.name });
    for (const r of doc.records("linetypes")) commands.push({ type: "delete-table-record", table: "linetypes", name: r.name });
    for (const r of doc.records("params")) commands.push({ type: "delete-table-record", table: "params", name: r.name });
    for (const r of doc.records("configurations")) commands.push({ type: "delete-table-record", table: "configurations", name: r.name });
    for (const r of doc.records("patterns")) commands.push({ type: "delete-table-record", table: "patterns", name: r.name });
    for (const table of ["features", "sketches"]) for (const r of doc.records(table)) commands.push({ type: "delete-table-record", table, name: r.name });
    for (const r of doc.records("foreign")) commands.push({ type: "delete-table-record", table: "foreign", name: r.name });
    for (const r of doc.records("layouts")) commands.push({ type: "delete-table-record", table: "layouts", name: r.name });
    if (doc.settings.sheetSet) commands.push({ type: "set-settings", patch: { sheetSet: null as unknown as undefined } });
    if (doc.settings.colorNames) commands.push({ type: "set-settings", patch: { colorNames: null as unknown as undefined } });
  }
  // D-01: the file's text styles; an add-import never overwrites an existing style of the same name.
  for (const s of textStyles) if (replace || !doc.hasRecord("textStyles", s.name)) commands.push({ type: "put-table-record", table: "textStyles", record: s });
  // X-04: the file's layer table (colour, on/off, locked, defaults) - only when it replaces the drawing.
  if (replace) for (const record of extras.layers ?? []) commands.push({ type: "put-table-record", table: "layers", record });
  // Z-04: the file's custom linetypes (an add-import never overwrites one of the same name).
  for (const r of extras.linetypes ?? []) if (replace || !doc.hasRecord("linetypes", r.name)) commands.push({ type: "put-table-record", table: "linetypes", record: r });
  // D-10: the file's dimension styles, before the dimensions that name them; an add-import never overwrites one of the same name.
  for (const r of extras.dimStyles ?? []) if (replace || !doc.hasRecord("dimStyles", r.name)) commands.push({ type: "put-table-record", table: "dimStyles", record: r });
  // B-07: the file's block definitions come before the inserts that name them; an existing block of the same name is never overwritten by an add-import.
  for (const b of blocks) if (replace || !doc.hasRecord("blocks", b.name)) commands.push({ type: "put-table-record", table: "blocks", record: b });
  for (const entity of entities) commands.push({ type: "add-entity", entity });
  // L-07: the file's layouts, then what is drawn on them (each entity names its layout in `space`); the sheet set's shared attributes.
  for (const record of extras.layouts ?? []) commands.push({ type: "put-table-record", table: "layouts", record });
  for (const entity of extras.paperEntities ?? []) commands.push({ type: "add-entity", entity });
  if (extras.sheetSet) commands.push({ type: "set-settings", patch: { sheetSet: extras.sheetSet } });
  if (extras.colorNames) commands.push({ type: "set-settings", patch: { colorNames: replace ? extras.colorNames : { ...extras.colorNames, ...doc.settings.colorNames } } });
  if (extras.annotation) {
    const a = extras.annotation;
    commands.push({ type: "set-settings", patch: { ...(a.scale ? { annotationScale: a.scale } : {}), ...(a.scales ? { annotationScales: a.scales } : {}), ...(a.allVisible !== undefined ? { annoAllVisible: a.allVisible } : {}) } });
  }
  // X-05/X-08: groups (parents before children), the `params` table and constraints a Sketchor-written DXF carries.
  for (const record of extras.params ?? []) commands.push({ type: "put-table-record", table: "params", record });
  for (const record of extras.configurations ?? []) if (replace || !doc.hasRecord("configurations", record.name)) commands.push({ type: "put-table-record", table: "configurations", record });
  // SK-09: an added file whose pattern name is taken stays ordinary copies.
  for (const record of extras.patterns ?? []) if (replace || !doc.hasRecord("patterns", record.name)) commands.push({ type: "put-table-record", table: "patterns", record });
  // MD-04b: only with a file that replaces the drawing; an added one brings its shapes, not its part.
  for (const table of ["sketches", "features"] as const) for (const record of extras[table] ?? []) commands.push({ type: "put-table-record", table, record });
  for (const record of extras.foreign ?? []) commands.push({ type: "put-table-record", table: "foreign", record });
  for (const g of extras.groups ?? []) commands.push({ type: "group-entities", groupId: g.id, ids: g.members, name: g.name, ...(g.parent ? { parent: g.parent } : {}) });
  for (const constraint of extras.constraints ?? []) commands.push({ type: "add-constraint", constraint });
  return { commands, added: [...entities, ...(extras.paperEntities ?? [])].map((e) => e.id) };
}
