import { makeInsert, newEntityId, planLibraryImport, type Command, type LibraryEntry, type Point, type SketchDocument } from "@sketchor/core";

/**
 * B-06: dragging a block from the library onto the canvas. The panel and the canvas are in one window, so the
 * block itself travels in a module variable; the data-transfer type only marks the drag as one of ours (file
 * drops are handled elsewhere and carry "Files").
 */

export const BLOCK_DRAG_TYPE = "application/x-sketchor-block";

export interface DraggedBlock {
  name: string;
  /** A library or shipped block that may first need importing into the drawing; absent = already in it. */
  entry?: LibraryEntry;
}

let dragged: DraggedBlock | null = null;

export function startBlockDrag(transfer: Pick<DataTransfer, "setData" | "effectAllowed">, block: DraggedBlock): void {
  dragged = block;
  transfer.setData(BLOCK_DRAG_TYPE, block.name);
  transfer.effectAllowed = "copy";
}

export function endBlockDrag(): void {
  dragged = null;
}

export function isBlockDrag(transfer: Pick<DataTransfer, "types"> | null): boolean {
  return !!transfer && Array.from(transfer.types).includes(BLOCK_DRAG_TYPE);
}

/**
 * What dropping at `at` does, as one undo step: import the block if the drawing lacks it (never overwriting one of
 * the same name), then place an instance. Null when nothing is being dragged or the block has gone.
 */
export function dropBlockCommand(doc: SketchDocument, at: Point, layer: { layer?: string }): { command: Command; insertId: string } | null {
  const block = dragged;
  if (!block) return null;
  const imports = block.entry ? planLibraryImport(doc, block.entry, false) : [];
  if (!block.entry && !doc.hasRecord("blocks", block.name)) return null;
  const insertId = newEntityId();
  const add: Command = { type: "add-entity", entity: makeInsert(insertId, block.name, at, layer) };
  return { command: imports.length ? { type: "batch", commands: [...imports, add] } : add, insertId };
}
