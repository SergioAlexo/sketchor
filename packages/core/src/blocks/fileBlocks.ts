import { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { boundsOf, parseDxf } from "../dxf";
import { modelEntities, spaceOf } from "../layouts/types";
import { evaluateInsert, flattenInserts, referencedBlocks } from "./evaluate";
import { blockFromEntities, libraryEntry, sanitizeBlockName, type LibraryEntry } from "./library";
import { makeInsert } from "./ops";
import type { BlockDefinition, BlocksHost } from "./types";

/**
 * B-06: what a DXF or .sketchor file offers the block library: the whole drawing as one block named after the file
 * (absent when its model space is empty), and every block it defines.
 */
export interface FileBlocks {
  whole?: LibraryEntry;
  blocks: LibraryEntry[];
}

export const isBlockFile = (name: string): boolean => /\.(dxf|sketchor)$/i.test(name);

/** What one placement of a library entry draws, without a drawing to hold it (thumbnails). */
export function entryPreview(entry: LibraryEntry): Entity[] {
  const defs = new Map([entry.def, ...entry.deps].map((d) => [d.name, d]));
  return evaluateInsert({ getRecord: (_t, n) => defs.get(n), tablesRevision: 0 }, makeInsert("preview", entry.def.name, entry.def.basePoint));
}

/** A hand-edited or half-written file can parse and still hold an object that throws when drawn, which would take the canvas down after an insert. */
export function drawable(entry: LibraryEntry): boolean {
  try {
    const b = boundsOf(entryPreview(entry));
    return !!b && [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite);
  } catch {
    return false;
  }
}

/** Reads a file's blocks. Never throws: an unreadable file gives `error` and no blocks. */
export function blocksFromFile(fileName: string, text: string): FileBlocks & { error?: string } {
  try {
    const name = sanitizeBlockName(fileName);
    let host: BlocksHost;
    let defs: BlockDefinition[];
    let whole: LibraryEntry;
    if (/\.sketchor$/i.test(fileName)) {
      const doc = SketchDocument.fromJSON(JSON.parse(text));
      host = doc;
      defs = doc.records("blocks") as BlockDefinition[];
      const entities = modelEntities(doc);
      const needed = referencedBlocks(doc, entities);
      // A part saved as M8.sketchor often holds the block M8: as nested blocks that would be a block inside itself.
      whole = needed.has(name)
        ? { def: blockFromEntities(name, flattenInserts(doc, entities)), deps: [] }
        : { def: blockFromEntities(name, entities), deps: defs.filter((d) => needed.has(d.name)).map((d) => structuredClone(d)) };
    } else {
      const kept = parseDxf(text);
      defs = kept.blocks;
      const byName = new Map(defs.map((d) => [d.name, d]));
      host = { getRecord: (_t, n) => byName.get(n), tablesRevision: 0 };
      whole = { def: blockFromEntities(name, parseDxf(text, { blocks: "explode" }).entities.filter((e) => !spaceOf(e))), deps: [] };
    }
    // `*U1`, `*D3`... are generated bodies, not parts anybody would insert by name.
    const blocks = defs
      .filter((d) => !d.name.startsWith("*") && d.entities.length > 0)
      .map((d) => libraryEntry(host, d.name))
      .filter((e): e is LibraryEntry => !!e && drawable(e))
      .sort((a, b) => a.def.name.localeCompare(b.def.name));
    if (whole.def.entities.length === 0) return { blocks };
    return drawable(whole) ? { whole, blocks } : { blocks, error: "holds objects that cannot be drawn" };
  } catch {
    return { blocks: [], error: "could not be read" };
  }
}
