import type { SketchDocument } from "../document";
import type { Entity } from "../entities";
import { evaluateExpr, PARAMS_TABLE, type ParamEnv } from "../expr";
import { spaceOf } from "../layouts/types";
import { pointInPolygon } from "../regions";
import { registerRecordRefRewriter, type TableRecord } from "../tables";
import { typedNumber } from "../typedNumber";
import { renameInExpression } from "../paramRename";
import { extrudeSpec, type ExtrudeSpec } from "./extrude";
import { profileRegions, solidByDefault, type ProfileRegion } from "./profile";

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

/** A number (lengths in mm), text, a list of regions, or an expression kept as its text - marked as one, so that renaming a variable finds it in any feature. */
export type FeatureValue = number | boolean | string | { expr: string } | RegionRef[];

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
  id: string;
  order: number;
}

/** The sketch every shape without a `sketch` belongs to, on the XY plane. It has a record only once it was renamed. */
export const FIRST_SKETCH: SketchRecord = { name: "Sketch 1", id: "s1", order: 0 };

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

let counter = 0;
export function newFeatureId(): string {
  counter += 1;
  return `f${Date.now().toString(36)}${counter.toString(36)}`;
}

/** "Extrude 3" after "Extrude 2", also when 1 is gone. */
export function nextFeatureName(doc: SketchDocument, base: string): string {
  let n = 0;
  for (const r of doc.records(FEATURES_TABLE)) {
    const number = r.name.startsWith(`${base} `) ? Number(r.name.slice(base.length + 1)) : NaN;
    if (Number.isSafeInteger(number)) n = Math.max(n, number);
  }
  return `${base} ${n + 1}`;
}

registerRecordRefRewriter(PARAMS_TABLE, FEATURES_TABLE, (record, from, to) => {
  if (!isObject(record.inputs)) return null;
  let changed = false;
  const inputs = Object.fromEntries(
    Object.entries(record.inputs).map(([key, v]) => {
      if (!isObject(v) || typeof v.expr !== "string") return [key, v];
      const expr = renameInExpression(v.expr, from, to);
      if (expr !== v.expr) changed = true;
      return [key, { ...v, expr }];
    }),
  );
  return changed ? { ...record, inputs } : null;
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
export function findRegion(regions: readonly ProfileRegion[], ref: RegionRef): ProfileRegion | null {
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

/** The `regions` input for a choice of regions: `"all"` when it is what "all" gives, which goes on fitting after any edit. */
export function regionsInput(regions: readonly ProfileRegion[], chosen: readonly ProfileRegion[]): "all" | RegionRef[] {
  const on = new Set(chosen);
  return regions.every((r) => on.has(r) === solidByDefault(r)) ? "all" : chosen.map(regionRef);
}

function isRegionRefs(v: unknown): v is RegionRef[] {
  return Array.isArray(v) && v.every((r) => isObject(r) && Array.isArray(r.curves) && r.curves.every((c) => typeof c === "string") && isObject(r.at) && Number.isFinite(r.at.x) && Number.isFinite(r.at.y));
}

/* -------------------------------- planning ------------------------------- */

export const FEATURE_MESSAGES = {
  unsupported: "This version of Sketchor does not know this feature. Nothing after it is built.",
  damaged: "This feature is damaged in the file and cannot be built.",
  nothingClosed: "The sketch has no closed shape to extrude.",
  tooLarge: "The sketch is too large to search for closed shapes.",
  regionGone: "A region this was made from is gone. Edit the feature and choose the regions again.",
  engineStopped: "The modelling engine stopped while building this. Change the feature or its sketch to try again.",
} as const;

/** `reason` is the engine's own, in English. */
export const engineRefused = (reason: string): { error: string } => ({ error: `The shape could not be built (${reason}).` });

/** `waiting`: below the rollback bar, or after a feature this version does not know. */
export type FeatureStatus = "built" | "suppressed" | "failed" | "unsupported" | "waiting";

export interface FeaturePlan {
  id: string;
  name: string;
  status: FeatureStatus;
  error?: string;
  /** What to extrude and join, for a feature to build. */
  specs?: ExtrudeSpec[];
  /** Stands for the part up to and with this feature: the same key is the same solid. */
  key?: string;
}

/** All that a rebuild reads from the document. Plain data, so it can be sent to the worker. */
export interface PartInput {
  entities: Entity[];
  features: FeatureRecord[];
  env: Map<string, number>;
}

const SKETCHED = new Set<Entity["type"]>(["line", "arc", "circle", "ellipse", "spline", "polyline"]);

/** The shapes of the sketch. Hidden and locked layers count: looking at a drawing differently must not change the part. */
export function sketchShapes(doc: SketchDocument): Entity[] {
  return doc.all().filter((e) => SKETCHED.has(e.type) && spaceOf(e) === undefined);
}

/** `rollback`: the id of the first feature not to build, or null for all of them. */
export function planPart(input: PartInput, rollback: string | null = null, regionsOf: (entities: Entity[]) => ProfileRegion[] | null = profileRegions): FeaturePlan[] {
  const plans: FeaturePlan[] = [];
  const ids = new Set<string>();
  let regions: ProfileRegion[] | null | undefined;
  let key = "";
  let stopped = false;
  for (const feature of input.features) {
    const plan: FeaturePlan = { id: feature.id, name: feature.name, status: "waiting" };
    plans.push(plan);
    if (rollback !== null && feature.id === rollback) stopped = true;
    if (stopped) continue;
    if (feature.suppressed) {
      plan.status = "suppressed";
      continue;
    }
    const fail = (error: string): void => {
      plan.status = "failed";
      plan.error = error;
    };
    if (!feature.id || ids.has(feature.id)) {
      fail(FEATURE_MESSAGES.damaged);
      continue;
    }
    ids.add(feature.id);
    if (!isKnown(feature)) {
      plan.status = "unsupported";
      plan.error = FEATURE_MESSAGES.unsupported;
      stopped = true;
      continue;
    }
    if (regions === undefined) regions = regionsOf(input.entities);
    const made = planExtrude(feature, regions, input.env);
    if ("error" in made) {
      fail(made.error);
      continue;
    }
    plan.status = "built";
    plan.specs = made.specs;
    plan.key = key = hash(`${key}|${JSON.stringify(made.specs)}`);
  }
  return plans;
}

const EXTRUDE_INPUTS = new Set(["regions", "depth", "symmetric", "flip"]);

/** An input added by a later version (a cut, another plane) may change everything, so it is not skipped over. */
function isKnown(feature: FeatureRecord): boolean {
  return feature.type === "extrude" && Object.keys(feature.inputs).every((k) => EXTRUDE_INPUTS.has(k));
}

function planExtrude(feature: FeatureRecord, all: ProfileRegion[] | null, env: ParamEnv): { specs: ExtrudeSpec[] } | { error: string } {
  const { regions, depth, symmetric, flip } = feature.inputs as Record<string, unknown>;
  const flag = (v: unknown): boolean => v === undefined || typeof v === "boolean";
  if (!(regions === "all" || isRegionRefs(regions)) || !flag(symmetric) || !flag(flip)) return { error: FEATURE_MESSAGES.damaged };
  let mm: number;
  if (typeof depth === "number") mm = depth;
  else if (isObject(depth) && typeof depth.expr === "string") {
    const r = evaluateExpr(depth.expr, env);
    if (!r.ok) return { error: r.error };
    mm = r.value;
  } else return { error: FEATURE_MESSAGES.damaged };

  if (all === null) return { error: FEATURE_MESSAGES.tooLarge };
  if (all.length === 0) return { error: FEATURE_MESSAGES.nothingClosed };
  let chosen: ProfileRegion[];
  if (regions === "all") chosen = all.filter(solidByDefault);
  else {
    const found = regions.map((ref) => findRegion(all, ref));
    if (found.includes(null)) return { error: FEATURE_MESSAGES.regionGone };
    chosen = [...new Set(found as ProfileRegion[])];
  }
  return extrudeSpec(chosen, { depth: mm, symmetric: symmetric === true, flip: flip === true }, feature.id);
}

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
