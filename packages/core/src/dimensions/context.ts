import type { Entity, EntityId } from "../entities";
import type { TableRecord } from "../tables";

/**
 * What a dimension needs from its document to lay itself out: entities (to
 * follow the geometry it references) and the `dimStyles` table. Like block
 * definitions (blocks/context.ts) the kind registry hands methods only the
 * entity, so `CommandBus` activates its document on construction and on every
 * execute/undo/redo; code on a bare `SketchDocument` uses {@link withDimHost}.
 */
export interface DimHost {
  get(id: EntityId): Entity | undefined;
  getRecord(table: string, name: string): TableRecord | undefined;
  readonly tablesRevision: number;
}

/** A host that serves styles but no entities: for dimensions inside block definitions, whose references mean nothing in the drawing. */
export function styleOnlyHost(host: DimHost | null): DimHost | null {
  return host ? { get: () => undefined, getRecord: (t, n) => host.getRecord(t, n), tablesRevision: host.tablesRevision } : null;
}

let active: DimHost | null = null;

let textResolver: (text: string) => string = (text) => text;

/** DR-02: registered by `objectFields.ts`; kept here so low-level text code needs no import of it. */
export function setTextResolver(fn: (text: string) => string): void {
  textResolver = fn;
}

/** A TEXT / MTEXT string as it is shown: object fields filled in from the active document. */
export function shownText(text: string): string {
  return textResolver(text);
}

let itemNumberSource: (host: DimHost, id: EntityId) => string | null = () => null;

/** D-05: registered by `blocks/itemNumber.ts`, which needs block code this module must not import. */
export function setItemNumberSource(fn: (host: DimHost, id: EntityId) => string | null): void {
  itemNumberSource = fn;
}

/** A block instance's number on the parts list, or null. */
export function itemNumberIn(host: DimHost | null, id: EntityId): string | null {
  return host ? itemNumberSource(host, id) : null;
}

export function setActiveDimHost(host: DimHost | null): void {
  active = host;
}

export function activeDimHost(): DimHost | null {
  return active;
}

export function withDimHost<T>(host: DimHost, fn: () => T): T {
  const prev = active;
  active = host;
  try {
    return fn();
  } finally {
    active = prev;
  }
}
