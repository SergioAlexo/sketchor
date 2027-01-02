import { activeBlocks, setActiveBlocks } from "../blocks/context";
import { CommandBus, type Command } from "../commands";
import { SketchDocument } from "../document";
import { activeDimHost, setActiveDimHost } from "../dimensions/context";
import { activeLinetypes, setActiveLinetypes } from "../linetypes";
import { openSketchOf, setOpenSketch } from "../modelling/sketchOf";

/**
 * Runs `fn` with `doc` as the document that blocks, dimension styles and linetypes resolve against, then puts the
 * previous one back. A `CommandBus` claims those slots for its own document as soon as it is built, so a scratch copy
 * that skipped this would leave the app drawing its canvas from the scratch copy's tables.
 */
export function withActiveDocument<T>(doc: SketchDocument | null, fn: () => T): T {
  const blocks = activeBlocks();
  const dims = activeDimHost();
  const linetypes = activeLinetypes();
  if (doc) {
    setActiveBlocks(doc);
    setActiveDimHost(doc);
    setActiveLinetypes(doc);
  }
  try {
    return fn();
  } finally {
    setActiveBlocks(blocks);
    setActiveDimHost(dims);
    setActiveLinetypes(linetypes);
  }
}

/** A deep copy: nothing done to it can reach the original. */
export function copyDocument(doc: SketchDocument): SketchDocument {
  return SketchDocument.fromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
}

/**
 * A copy of `doc` after `commands` ran on it as one batch - exactly how they run when a proposal is accepted, so the
 * solver has its say once, at the end, in both places. `space` is the sheet new entities land on (null = model space).
 */
export function replay(doc: SketchDocument, commands: readonly Command[], space: string | null): SketchDocument {
  return withActiveDocument(null, () => {
    const copy = copyDocument(doc);
    const bus = new CommandBus(copy);
    bus.activeSpace = space;
    setOpenSketch(copy, openSketchOf(doc));
    // The bus keeps what it is given, so it gets its own copy of the commands.
    if (commands.length) bus.execute({ type: "batch", commands: JSON.parse(JSON.stringify(commands)) });
    return copy;
  });
}
