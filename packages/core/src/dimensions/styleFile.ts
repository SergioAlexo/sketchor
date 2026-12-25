import { referencedBlocks } from "../blocks/evaluate";
import type { BlockDefinition } from "../blocks/types";
import type { Command } from "../commands";
import { SketchDocument } from "../document";
import { parseDxf } from "../dxf";
import { decodeDxfBytes } from "../dxfText";
import type { TableRecord } from "../tables";
import { importStylesCommand } from "./styleOps";
import type { DimStyle } from "./style";

/** What a drawing file offers the dimension style manager. */
export interface StyleFile {
  dimStyles: TableRecord[];
  textStyles: TableRecord[];
  blocks: BlockDefinition[];
}

/** D-03: the styles in a `.sketchor` or DXF file. Throws on a file that is neither. */
export function stylesFromFile(name: string, bytes: Uint8Array): StyleFile {
  if (/\.sketchor$/i.test(name)) {
    const doc = SketchDocument.fromJSON(JSON.parse(new TextDecoder().decode(bytes)));
    return { dimStyles: doc.records("dimStyles"), textStyles: doc.records("textStyles"), blocks: doc.records("blocks") as BlockDefinition[] };
  }
  const r = parseDxf(decodeDxfBytes(bytes));
  return { dimStyles: r.dimStyles, textStyles: r.textStyles as unknown as TableRecord[], blocks: r.blocks };
}

/**
 * Brings the file's dimension styles into `doc` as one undo step ({@link importStylesCommand} decides which), with the
 * text styles and arrow blocks they name. A text style or block already here under that name stays as it is.
 */
export function importStylesFromFile(doc: SketchDocument, file: StyleFile): { command: Command | null; added: string[]; skipped: string[] } {
  const r = importStylesCommand(doc.records("dimStyles"), file.dimStyles);
  if (!r.command) return r;
  const looks = file.dimStyles.filter((s) => r.added.includes(s.name)).flatMap((s) => [s, ...Object.values((s.children as DimStyle["children"]) ?? {})] as Partial<DimStyle>[]);
  const byName = new Map(file.blocks.map((b) => [b.name, b]));
  const host = { getRecord: (_: string, name: string) => byName.get(name), tablesRevision: 0 };
  const heads = new Set(looks.flatMap((s) => s.arrowBlock || []));
  for (const name of [...heads]) for (const nested of referencedBlocks(host, byName.get(name)?.entities ?? [])) heads.add(nested);
  const fonts = new Set(looks.flatMap((s) => s.textStyle || []));
  const needed: Command[] = [
    ...file.textStyles.filter((s) => fonts.has(s.name) && !doc.hasRecord("textStyles", s.name)).map((record): Command => ({ type: "put-table-record", table: "textStyles", record })),
    ...file.blocks.filter((b) => heads.has(b.name) && !doc.hasRecord("blocks", b.name)).map((record): Command => ({ type: "put-table-record", table: "blocks", record })),
  ];
  return needed.length ? { ...r, command: { type: "batch", commands: [...needed, ...(r.command.type === "batch" ? r.command.commands : [r.command])] } } : r;
}
