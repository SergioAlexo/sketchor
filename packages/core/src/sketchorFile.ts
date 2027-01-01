import { SketchDocument } from "./document";
import { boundsOf } from "./dxf";
import type { Entity } from "./entities";
import { withBlocks } from "./blocks/context";
import { getKind } from "./kinds/registry";
import { DOCUMENT_VERSION, type DocumentJson } from "./tables";

/**
 * The `.sketchor` drawing file (docs/modelling-plan.md, section 3): the whole document as JSON, so nothing is lost the way it is
 * in DXF or SVG, and two versions of a file can be compared line by line.
 */
export const SKETCHOR_FORMAT = "sketchor";

export interface SketchorFileOptions {
  /** The version of the app that writes it, for a file that later turns out to be odd. */
  app?: string;
  /** `$INSUNITS` code of the unit the user works in; coordinates are always mm. */
  insUnits?: number;
}

export function writeSketchorFile(doc: SketchDocument, opts: SketchorFileOptions = {}): string {
  const json = doc.toJSON();
  const settings = { ...json.settings, ...(opts.insUnits !== undefined ? { insUnits: opts.insUnits } : {}) };
  return `${JSON.stringify({ format: SKETCHOR_FORMAT, ...(opts.app ? { app: opts.app } : {}), ...json, settings }, null, 1)}\n`;
}

export const SKETCHOR_MESSAGES = {
  unreadable: "This .sketchor file cannot be read. It may be damaged or incomplete.",
  newer: "This file was saved by a newer Sketchor. What this version does not know may be missing; saving keeps only what it can read.",
  dropped: "Some shapes in this file are damaged or of an unknown kind and were left out.",
  linked: "Pictures linked from the internet were left out; only pictures stored in the file are shown.",
} as const;

export type SketchorFileResult = { doc: SketchDocument; warnings: string[] } | { error: string };

/** Never throws. Files without the header (crash recovery, older block files) are read too. */
export function readSketchorFile(text: string): SketchorFileResult {
  let json: DocumentJson & { format?: unknown; version?: unknown };
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, "")) as typeof json;
  } catch {
    return { error: SKETCHOR_MESSAGES.unreadable };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { error: SKETCHOR_MESSAGES.unreadable };
  if (json.format !== undefined && json.format !== SKETCHOR_FORMAT) return { error: SKETCHOR_MESSAGES.unreadable };
  if (!Array.isArray(json.entities)) return { error: SKETCHOR_MESSAGES.unreadable };

  const warnings: string[] = [];
  if (typeof json.version === "number" && json.version > DOCUMENT_VERSION) warnings.push(SKETCHOR_MESSAGES.newer);
  const count = { dropped: 0, linked: 0 };
  const sound = (list: unknown): Entity[] => (Array.isArray(list) ? list.filter((e): e is Entity => isSound(e, count)) : []);
  try {
    const tables: Record<string, unknown> = json.tables && typeof json.tables === "object" ? { ...json.tables } : {};
    if (Array.isArray(tables.blocks)) tables.blocks = tables.blocks.map((b: { entities?: unknown }) => (b && typeof b === "object" ? { ...b, entities: sound(b.entities) } : b));
    const objects = (v: unknown): { id: string }[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && typeof x.id === "string") : []);
    const doc = SketchDocument.fromJSON({ ...json, entities: sound(json.entities), groups: objects(json.groups), constraints: objects(json.constraints), tables } as DocumentJson);
    // One shape that cannot be measured would take the whole canvas down with it.
    const bad = withBlocks(doc, () => doc.all().filter((e) => !measurable(e)).map((e) => e.id));
    for (const id of bad) doc._remove(id);
    if (count.dropped + bad.length > 0) warnings.push(SKETCHOR_MESSAGES.dropped);
    if (count.linked > 0) warnings.push(SKETCHOR_MESSAGES.linked);
    return { doc, warnings };
  } catch {
    return { error: SKETCHOR_MESSAGES.unreadable };
  }
}

function isSound(e: unknown, count: { dropped: number; linked: number }): boolean {
  const entity = e as Partial<Entity> | null;
  // An insert or a dimension can only be measured inside its document; those are checked at the end.
  const alone = (x: Entity): boolean => x.type === "insert" || x.type === "dimension" || measurable(x);
  if (!entity || typeof entity !== "object" || typeof entity.id !== "string" || typeof entity.type !== "string" || !getKind(entity.type) || !alone(entity as Entity)) {
    count.dropped++;
    return false;
  }
  // Opening a file must not make the app fetch an address somebody wrote into it.
  if (entity.type === "image" && !/^data:image\//i.test(String((entity as { dataUrl?: unknown }).dataUrl ?? ""))) {
    count.linked++;
    return false;
  }
  return true;
}

function measurable(e: Entity): boolean {
  try {
    const b = boundsOf([e]);
    return !b || [b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite);
  } catch {
    return false;
  }
}
