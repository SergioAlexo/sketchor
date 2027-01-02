import type { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { evaluateExpr, PARAMS_TABLE, type ParamEnv } from "../expr";
import { spaceOf } from "../layouts/types";
import { pointInPolygon } from "../regions";
import { registerRecordRefRewriter, type TableRecord } from "../tables";
import { typedNumber } from "../typedNumber";
import { renameInExpression } from "../paramRename";
import { EXTRUDE_MESSAGES, sketchPiece, type SketchPiece } from "./extrude";
import { featureScript } from "./library";
import { activeInputs, type FeatureScript, type ScriptValue } from "./script";
import { isFaceRef, isVertexRef, planeFrame, scalar, type FaceRef, type PlaneFrame, type PartTopology, type SketchPlane, type VertexRef } from "./planes";
import { profileRegions, solidByDefault, type ProfileRegion } from "./profile";
import { FIRST_SKETCH_ID, sketchIdOf } from "./sketchOf";

/**
 * MD-04b: the feature list (docs/modelling-plan.md, sections 1 to 5). A feature is a record of the `features` table; the solid is
 * never saved but worked out again from the records. This file says what the records mean and what has to be built; the
 * modelling worker builds it. Changes go through the macros in `ops.ts`.
 */

export const SKETCHES_TABLE = "sketches";
export const FEATURES_TABLE = "features";

/** A closed region as a feature remembers it: the curves around it and a point inside. Never a number, which changes when a line is added. */
export interface RegionRef {
  curves: string[];
  at: { x: number; y: number };
}

/** What a feature is made of: every closed shape of a sketch (`"all"`: of the first one), or the regions listed, which may lie in several sketches. */
export type RegionsInput = "all" | { sketch: string } | RegionRef[];

/** A number (mm, degrees), text, regions, a face or corner, or an expression kept as its text - marked as one, so that renaming a variable finds it in any feature. */
export type FeatureValue = number | boolean | string | { expr: string } | RegionsInput | FaceRef | VertexRef;

export interface FeatureRecord extends TableRecord {
  /** The table key, and what the user sees ("Extrude 1"). */
  name: string;
  /** Never changes and is never used again: the names of the part's faces are made of it. */
  id: string;
  order: number;
  type: string;
  inputs: Record<string, FeatureValue>;
  suppressed?: boolean;
}

export interface SketchRecord extends TableRecord {
  name: string;
  /** What its shapes name in `sketch`. Never changes. */
  id: string;
  /** Sketches and features stand in one list and share these numbers. */
  order: number;
  /** Absent = the XY plane. */
  plane?: SketchPlane;
  hidden?: boolean;
}

/** What a drawing without any record of its own has. */
export const FIRST_SKETCH: SketchRecord = { name: "Sketch 1", id: FIRST_SKETCH_ID, order: 0 };

export function sketchList(doc: SketchDocument): SketchRecord[] {
  const records = doc.records(SKETCHES_TABLE).filter((r): r is SketchRecord => typeof r.id === "string");
  return records.length > 0 ? inOrder(records) : [FIRST_SKETCH];
}

/** The features, in the order they are built. What a file holds is not to be trusted, so a record with parts missing gets empty ones. */
export function featureList(doc: SketchDocument): FeatureRecord[] {
  return inOrder(
    doc.records(FEATURES_TABLE).map((r) => ({
      ...r,
      id: typeof r.id === "string" ? r.id : "",
      type: typeof r.type === "string" ? r.type : "",
      order: typeof r.order === "number" ? r.order : NaN,
      inputs: isObject(r.inputs) ? (r.inputs as Record<string, FeatureValue>) : {},
      suppressed: r.suppressed === true,
    })),
  );
}

function inOrder<T extends { order: number }>(records: T[]): T[] {
  const at = (r: T): number => (Number.isFinite(r.order) ? r.order : Infinity);
  // Two without an order would subtract to NaN.
  return [...records].sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const hasFeatures = (doc: SketchDocument): boolean => doc.records(FEATURES_TABLE).length > 0;

/** More than one flat drawing: it has features, several sketches, or a sketch on another plane. */
export const isModelled = (doc: SketchDocument): boolean => hasFeatures(doc) || doc.records(SKETCHES_TABLE).length > 1 || doc.records(SKETCHES_TABLE).some((r) => r.plane !== undefined);

/** One line of the feature list. */
export type ModelItem = { kind: "sketch"; id: string; record: SketchRecord } | { kind: "feature"; id: string; record: FeatureRecord };

/** Sketches and features as one list, in the order they are built. */
export function modelItems(sketches: readonly SketchRecord[], features: readonly FeatureRecord[]): ModelItem[] {
  const items: ModelItem[] = [
    ...sketches.map((record) => ({ kind: "sketch", id: record.id, record }) as const),
    ...features.map((record) => ({ kind: "feature", id: record.id, record }) as const),
  ];
  return inOrder(items.map((item) => ({ item, order: item.record.order }))).map((i) => i.item);
}
export const modelList = (doc: SketchDocument): ModelItem[] => modelItems(sketchList(doc), featureList(doc));

/** The entity a region's curve lies on: a polyline's segments are `<id>.<n>`. */
export const entityOfCurve = (curve: string): string => curve.replace(/\.\d+$/, "");

/** What has to stand above an item: the sketches a feature is made from, and the features whose faces either is built on. */
export function needsOf(item: ModelItem, sketchOfEntity: (id: string) => string | undefined): Set<string> {
  const needs = new Set<string>();
  const ofFace = (name: string): void => void needs.add(name.slice(0, name.indexOf("/")));
  const look = (v: unknown): void => {
    if (!isObject(v)) return;
    if (typeof v.face === "string") ofFace(v.face);
    if (Array.isArray(v.vertex)) v.vertex.forEach((n) => typeof n === "string" && ofFace(n));
  };
  if (item.kind === "sketch") look(item.record.plane?.on);
  else
    for (const value of Object.values(item.record.inputs) as unknown[]) {
      look(value);
      if (value === "all") needs.add(FIRST_SKETCH_ID);
      else if (isObject(value) && typeof value.sketch === "string") needs.add(value.sketch);
      else if (isRegionRefs(value)) for (const ref of value) for (const curve of ref.curves) needs.add(sketchOfEntity(entityOfCurve(curve)) ?? "");
    }
  needs.delete("");
  return needs;
}

/** The first item that stands above something it is made from, or null when the order works. */
export function orderProblem(doc: SketchDocument, items: readonly ModelItem[]): { item: ModelItem; needs: ModelItem } | null {
  const at = new Map(items.map((item, i) => [item.id, i]));
  const sketchOfEntity = (id: string): string | undefined => {
    const e = doc.get(id);
    return e && sketchIdOf(e);
  };
  for (const [i, item] of items.entries())
    for (const id of needsOf(item, sketchOfEntity)) {
      const j = at.get(id);
      if (j !== undefined && j > i) return { item, needs: items[j] };
    }
  return null;
}

let counter = 0;
export function newFeatureId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${counter.toString(36)}`;
}

/** "Extrude 3" after "Extrude 2", also when 1 is gone. */
export function nextFeatureName(doc: SketchDocument, base: string): string {
  let n = 0;
  for (const r of [...sketchList(doc), ...doc.records(FEATURES_TABLE)]) {
    const number = r.name.startsWith(`${base} `) ? Number(r.name.slice(base.length + 1)) : NaN;
    if (Number.isSafeInteger(number)) n = Math.max(n, number);
  }
  return `${base} ${n + 1}`;
}

/** The expressions among `values` with a variable renamed, or null when none names it. */
function renamedIn(values: unknown, from: string, to: string): Record<string, unknown> | null {
  if (!isObject(values)) return null;
  let changed = false;
  const inputs = Object.fromEntries(
    Object.entries(values).map(([key, v]) => {
      if (!isObject(v) || typeof v.expr !== "string") return [key, v];
      const expr = renameInExpression(v.expr, from, to);
      if (expr !== v.expr) changed = true;
      return [key, { ...v, expr }];
    }),
  );
  return changed ? inputs : null;
}

registerRecordRefRewriter(PARAMS_TABLE, FEATURES_TABLE, (record, from, to) => {
  const inputs = renamedIn(record.inputs, from, to);
  return inputs && { ...record, inputs };
});
registerRecordRefRewriter(PARAMS_TABLE, SKETCHES_TABLE, (record, from, to) => {
  const plane = renamedIn(record.plane, from, to);
  return plane && { ...record, plane };
});

/* -------------------------------- lengths -------------------------------- */

/** What a length typed into a feature is saved as: text when it names a variable or a unit, else mm. `unitToMm`: mm in one display unit. */
export function lengthInput(text: string, env: ParamEnv, unitToMm = 1): { ok: true; value: number | { expr: string }; mm: number } | { ok: false; error: string } {
  const typed = typedNumber(text, "length", env, unitToMm);
  if (!typed.ok) return typed;
  const src = text.trim();
  const r = evaluateExpr(src, env);
  return { ok: true, value: r.ok && r.usesUnit ? { expr: src } : typed.value, mm: typed.value };
}

/** The same for an angle in degrees: only a text that means degrees by itself is kept, since a record holds no unit. */
export function angleInput(text: string, env: ParamEnv): { ok: true; value: number | { expr: string } } | { ok: false; error: string } {
  const typed = typedNumber(text, "degrees", env);
  if (!typed.ok) return typed;
  const src = text.trim();
  const r = evaluateExpr(src, env);
  return { ok: true, value: !Number.isFinite(Number(src)) && r.ok && Math.abs(r.value - typed.value) < 1e-9 ? { expr: src } : typed.value };
}

/* -------------------------------- regions -------------------------------- */

export function regionRef(region: ProfileRegion): RegionRef {
  const round = (v: number): number => Math.round(v * 1e6) / 1e6;
  return { curves: curvesOf(region), at: { x: round(region.inside.x), y: round(region.inside.y) } };
}

const curvesOf = (region: ProfileRegion): string[] => [...new Set(region.loops.flat().map((c) => c.name))].filter((n) => n !== "gap").sort();

/**
 * The region `ref` was made from, as it is now: the one around the saved point if it still shares a curve with it, else the one with
 * clearly the most curves in common (the shape was moved). Null rather than a neighbour when neither says.
 */
export function findRegion<R extends ProfileRegion>(regions: readonly R[], ref: RegionRef): R | null {
  const saved = new Set(ref.curves);
  const scored = regions
    .map((region) => {
      const now = curvesOf(region);
      const shared = now.filter((n) => saved.has(n)).length;
      return { region, score: shared / (saved.size + now.length - shared || 1) };
    })
    .filter((r) => r.score > 0);
  const around = scored.find(({ region }) => pointInPolygon(ref.at, region.outline) && !region.holes.some((h) => pointInPolygon(ref.at, h)));
  if (around) return around.region;
  scored.sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  return best && best.score >= 0.5 && (!next || next.score < best.score - 1e-9) ? best.region : null;
}

/** A region and the sketch it lies in. */
export interface SketchRegion extends ProfileRegion {
  sketch: string;
}

/** The `regions` input for a choice of regions: the whole sketch when it is what that gives, which goes on fitting after any edit. */
export function regionsInput(regions: readonly SketchRegion[], chosen: readonly SketchRegion[]): RegionsInput {
  const on = new Set(chosen);
  const sketch = chosen[0]?.sketch;
  if (chosen.length > 0 && regions.every((r) => on.has(r) === (r.sketch === sketch && solidByDefault(r)))) return sketch === FIRST_SKETCH_ID ? "all" : { sketch };
  return chosen.map(regionRef);
}

/** The regions an input means now, or why it means none. `regions`: of every sketch. */
export function regionsOfInput(input: unknown, regions: readonly SketchRegion[]): { regions: SketchRegion[] } | { error: string } {
  const whole = input === "all" ? FIRST_SKETCH_ID : isObject(input) && typeof input.sketch === "string" ? input.sketch : null;
  if (whole !== null) {
    const all = regions.filter((r) => r.sketch === whole);
    return all.length > 0 ? { regions: all.filter(solidByDefault) } : { error: FEATURE_MESSAGES.nothingClosed };
  }
  if (!isRegionRefs(input)) return { error: FEATURE_MESSAGES.damaged };
  const found = input.map((ref) => findRegion(regions, ref));
  if (found.includes(null)) return { error: FEATURE_MESSAGES.regionGone };
  return { regions: [...new Set(found as SketchRegion[])] };
}

export function isRegionRefs(v: unknown): v is RegionRef[] {
  return Array.isArray(v) && v.every((r) => isObject(r) && Array.isArray(r.curves) && r.curves.every((c) => typeof c === "string") && isObject(r.at) && Number.isFinite(r.at.x) && Number.isFinite(r.at.y));
}

/* -------------------------------- planning ------------------------------- */

export const FEATURE_MESSAGES = {
  unsupported: "This version of Sketchor does not know this feature. Nothing after it is built.",
  damaged: "This feature is damaged in the file and cannot be built.",
  nothingClosed: "The sketch has no closed shape to extrude.",
  tooLarge: "The sketch is too large to search for closed shapes.",
  sketchLater: "The sketch this is made from stands below it in the list.",
  sketchFailed: "The sketch this is made from has no place: see the reason there.",
  regionGone: "A region this was made from is gone. Edit the feature and choose the regions again.",
  noPart: "There is no part yet to change. Choose Add or New.",
  nothingLeft: "Nothing of the part would be left.",
  nothingStops: "Part of the shape meets nothing that stops it. Choose another end.",
  engineStopped: "The modelling engine stopped while building this. Change the feature or its sketch to try again.",
} as const;

/** `reason` is the engine's own, in English. */
export const engineRefused = (reason: string): { error: string } => ({ error: `The shape could not be built (${reason}).` });

/** `waiting`: below the rollback bar, or after a feature this version does not know. */
export type FeatureStatus = "built" | "suppressed" | "failed" | "unsupported" | "waiting";

export interface FeaturePlan {
  kind: "feature";
  id: string;
  name: string;
  status: FeatureStatus;
  error?: string;
  /** What the feature's script is run with, for a feature to build. */
  values?: FeatureValues;
  /** Which script. */
  type?: string;
  /** Stands for the part up to and with this feature: the same key is the same solid. */
  key?: string;
}
export interface SketchPlan {
  kind: "sketch";
  id: string;
  name: string;
  status: FeatureStatus;
  error?: string;
  /** Where its plane is; also there when it waits below the rollback bar, unless it lies on a face. */
  frame?: PlaneFrame;
}
export type ItemPlan = FeaturePlan | SketchPlan;

/** All that a rebuild reads from the document. Plain data, so it can be sent to the worker. */
export interface PartInput {
  entities: Entity[];
  sketches: SketchRecord[];
  features: FeatureRecord[];
  env: Map<string, number>;
}

const SKETCHED = new Set<Entity["type"]>(["line", "arc", "circle", "ellipse", "spline", "polyline"]);

/** The shapes of all sketches. Hidden and locked layers count: looking at a drawing differently must not change the part. */
export function sketchShapes(doc: SketchDocument): Entity[] {
  return doc.all().filter((e) => SKETCHED.has(e.type) && spaceOf(e) === undefined);
}

export type RegionSearch = (entities: Entity[]) => ProfileRegion[] | null;

/** The closed regions of each sketch; null for one too large to search. */
export function regionsBySketch(entities: readonly Entity[], regionsOf: RegionSearch = profileRegions): Map<string, SketchRegion[] | null> {
  const shapes = new Map<string, Entity[]>();
  for (const e of entities) {
    const id = sketchIdOf(e);
    const list = shapes.get(id);
    if (list) list.push(e);
    else shapes.set(id, [e]);
  }
  return new Map([...shapes].map(([sketch, list]) => [sketch, regionsOf(list)?.map((r) => ({ ...r, sketch })) ?? null]));
}

/**
 * Says what has to be built, item by item down the list. One at a time, because a sketch may lie on a face of the part built above it:
 * `next` gets that part's topology when it asks for it. A feature the engine then refuses is told with `skip`.
 */
export class PartPlanner {
  readonly items: ModelItem[];
  private at = 0;
  private key = "";
  private stopped = false;
  private readonly ids = new Set<string>();
  private readonly frames = new Map<string, PlaneFrame | null>();
  private regions: Map<string, SketchRegion[] | null> | undefined;

  /** `rollback`: the id of the first item not to build, or null for all of them. */
  constructor(
    private readonly input: PartInput,
    private readonly rollback: string | null = null,
    private readonly regionsOf: RegionSearch = profileRegions,
  ) {
    this.items = modelItems(input.sketches, input.features);
  }

  next(part: () => PartTopology | null = () => null): ItemPlan | null {
    const item = this.items[this.at++];
    if (!item) return null;
    if (this.rollback !== null && item.id === this.rollback) this.stopped = true;
    return item.kind === "sketch" ? this.sketch(item.record, part) : this.feature(item.record);
  }

  private sketch(record: SketchRecord, part: () => PartTopology | null): SketchPlan {
    const plan: SketchPlan = { kind: "sketch", id: record.id, name: record.name, status: this.stopped ? "waiting" : "built" };
    const onFace = typeof record.plane?.on === "object";
    if (this.stopped && onFace) return plan;
    const made = planeFrame(record.plane, this.input.env, onFace ? part() : null);
    if ("frame" in made) plan.frame = made.frame;
    else if (!this.stopped) {
      plan.status = "failed";
      plan.error = made.error;
    }
    if (!this.stopped) this.frames.set(record.id, plan.frame ?? null);
    return plan;
  }

  private feature(feature: FeatureRecord): FeaturePlan {
    const plan: FeaturePlan = { kind: "feature", id: feature.id, name: feature.name, status: "waiting" };
    if (this.stopped) return plan;
    if (feature.suppressed) return { ...plan, status: "suppressed" };
    if (!feature.id || this.ids.has(feature.id)) return { ...plan, status: "failed", error: FEATURE_MESSAGES.damaged };
    this.ids.add(feature.id);
    const script = featureScript(feature.type);
    if (!script || !isKnown(feature, script)) {
      this.stopped = true;
      return { ...plan, status: "unsupported", error: FEATURE_MESSAGES.unsupported };
    }
    const made = this.values(feature, script);
    if ("error" in made) return { ...plan, status: "failed", error: made.error };
    this.key = hash(`${this.key}|${feature.id}|${feature.type}|${JSON.stringify(made.values)}`);
    return { ...plan, status: "built", type: feature.type, values: made.values, key: this.key };
  }

  /** The inputs as the script takes them: numbers worked out, regions found. One that does not matter now is as if it were not given. */
  private values({ inputs }: FeatureRecord, script: FeatureScript): { values: FeatureValues } | { error: string } {
    const values: FeatureValues = Object.fromEntries(script.inputs.map((i) => [i.name, i.default ?? null]));
    for (const { name, type, default: start } of activeInputs(script, inputs)) {
      const given: unknown = inputs[name] ?? start;
      if (type === "regions") {
        const pieces = this.pieces(given);
        if ("error" in pieces) return pieces;
        values[name] = pieces;
      } else if (type === "length" || type === "angle" || type === "number") {
        if (given === undefined) return { error: FEATURE_MESSAGES.damaged };
        const n = scalar(given, this.input.env);
        if (typeof n !== "number") return n;
        // Saved in degrees; the script counts in radians, like expressions.
        values[name] = type === "angle" ? (n * Math.PI) / 180 : n;
      } else {
        const right = type === "yesno" ? typeof given === "boolean" : type === "choice" ? typeof given === "string" : type === "face" ? isFaceRef(given) : isVertexRef(given);
        if (!right) return { error: FEATURE_MESSAGES.damaged };
        values[name] = given as ScriptValue;
      }
    }
    return { values };
  }

  private pieces(input: unknown): SketchPiece[] | { error: string } {
    this.regions ??= regionsBySketch(this.input.entities, this.regionsOf);
    const all = [...this.regions.values()];
    const chosen = regionsOfInput(input, all.flatMap((r) => r ?? []));
    // Only now: a sketch too large to search matters to a feature that finds nothing without it.
    if ("error" in chosen) return all.includes(null) ? { error: FEATURE_MESSAGES.tooLarge } : chosen;
    if (chosen.regions.length === 0) return { error: EXTRUDE_MESSAGES.regions };
    const pieces: SketchPiece[] = [];
    for (const sketch of new Set(chosen.regions.map((r) => r.sketch))) {
      const frame = this.frames.get(sketch);
      if (!frame) return { error: frame === null ? FEATURE_MESSAGES.sketchFailed : FEATURE_MESSAGES.sketchLater };
      pieces.push(sketchPiece(chosen.regions.filter((r) => r.sketch === sketch), frame));
    }
    return pieces;
  }
}

export type FeatureValues = Record<string, ScriptValue>;

/** An input or a choice added by a later version may change everything, so it is not skipped over. */
const isKnown = (feature: FeatureRecord, script: FeatureScript): boolean =>
  Object.entries(feature.inputs).every(([key, value]) => script.inputs.some((i) => i.name === key && (!i.choices || typeof value !== "string" || i.choices.includes(value))));

/** 106 bits of cyrb53: far too many for two parts to meet by chance, and quick on a megabyte of numbers. */
function hash(text: string): string {
  const half = (seed: number): string => {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  };
  return `${half(0)}.${half(1)}`;
}
