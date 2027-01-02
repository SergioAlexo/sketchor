import {
  engineRefused, extrudeSpecs, featureScript, FEATURE_MESSAGES, findFace, findVertex, ontoPlane, PartPlanner, runScript, ScriptFail,
  type ExtrudeSpec, type FaceRef, type FeaturePlan, type FeatureStatus, type FeatureValues, type PartInput, type PartTopology, type PlaneFrame, type RegionSearch, type ScriptFunction, type ScriptValue, type SketchPiece, type Vec3,
  type VertexRef,
} from "@sketchor/core";
import type { OcctResult } from "../model3d/types";

/**
 * Builds the part of a feature list with the modelling engine and keeps the solid after every feature, so that an edit starts
 * again at the first feature that changed and undo is usually instant (docs/modelling-plan.md, section 5). Runs in the
 * worker; apart from it so that it can be tested with the real engine.
 */

/** The functions of native/occt-import-js-build/modeller. None throws on purpose: a failure comes back as `error`. */
export interface Engine {
  ModelExtrude(spec: ExtrudeSpec): { id: number; error?: string };
  ModelCombine(operation: "join" | "cut" | "intersect" | "new", first: number, second: number): { id: number; error?: string };
  /** What is left of `tool` up to where it meets `target`; `frame` is that of the sketch, its normal along the way. */
  ModelUpTo(tool: number, target: number, stop: { frame: number[]; mode: "next" | "part" | "face"; inside: boolean; face: number; cap: string }): { id: number; error?: string };
  /** From where to where a solid reaches, along the normal of `frame`. */
  ModelReach(id: number, frame: number[]): { from: number; to: number; error?: string };
  ModelTopology(id: number): { faces: PartTopology["faces"]; vertices: PartTopology["vertices"]; error?: string };
  ModelFaceDistance(id: number, face: number, x: number, y: number, z: number): { distance: number; error?: string };
  ModelDescribe(id: number): { valid: boolean; box: number[]; error?: string };
  ModelMesh(id: number, linear: number, angular: number): { meshes: NonNullable<OcctResult["meshes"]>; error?: string };
  ModelStep(id: number): { step: string; error?: string };
  ModelRelease(id: number): void;
}

/** The engine said no. Anything else thrown means its memory can no longer be trusted. */
export class EngineRefusal extends Error {}

export function checked<T extends { error?: string }>(result: T): T {
  if (result.error) throw new EngineRefusal(result.error);
  return result;
}

/** How a sketch or a feature came out. */
export interface FeatureState {
  id: string;
  status: FeatureStatus;
  error?: string;
}

export interface BuiltPart {
  states: FeatureState[];
  /** Where each sketch lies, by id; one without a place is missing. */
  frames: Record<string, PlaneFrame>;
  /** The last feature that gave a solid; null when there is no part. */
  solid: { key: string; id: number; box: number[] } | null;
}

interface Kept {
  solid?: { id: number; box: number[] };
  error?: string;
}

/** What the engine says that the user can do something about. */
const REASONS: Record<string, string> = {
  "there is nothing that stops it": FEATURE_MESSAGES.nothingStops,
  "part of the shape meets nothing that stops it": FEATURE_MESSAGES.nothingStops,
  "nothing is left": FEATURE_MESSAGES.nothingLeft,
};

/** Solids kept beyond those of the part just built: what undo, the rollback bar and the other tabs come back to. */
const SPARE = 40;

export class PartBuilder {
  /** By feature key, least recently used first. */
  private kept = new Map<string, Kept>();

  constructor(private readonly engine: Engine) {}

  get count(): number {
    return [...this.kept.values()].filter((k) => k.solid).length;
  }

  /**
   * `starting` hears the key of each feature before the engine is asked to build it; `broken` holds keys that stopped the engine
   * before. Null when `overtaken` says, between two features, that a newer request is waiting.
   */
  async build(
    input: PartInput,
    rollback: string | null,
    { starting = () => undefined, broken = [], overtaken = () => Promise.resolve(false), regionsOf }: { starting?: (key: string) => void; broken?: readonly string[]; overtaken?: () => Promise<boolean>; regionsOf?: RegionSearch } = {},
  ): Promise<BuiltPart | null> {
    const planner = new PartPlanner(input, rollback, regionsOf);
    const states: FeatureState[] = [];
    const frames: BuiltPart["frames"] = {};
    const used = new Set<string>();
    let solid: BuiltPart["solid"] = null;
    const part = (): PartTopology | null => solid && this.topology(solid.id);
    for (let plan = planner.next(part); plan; plan = planner.next(part)) {
      const state: FeatureState = { id: plan.id, status: plan.status, ...(plan.error ? { error: plan.error } : {}) };
      states.push(state);
      if (plan.kind === "sketch") {
        if (plan.frame) frames[plan.id] = plan.frame;
        continue;
      }
      const { key, values } = plan;
      if (!key || !values) continue;
      let result = this.kept.get(key);
      if (!result) {
        if (await overtaken()) return null;
        if (broken.includes(key)) result = { error: FEATURE_MESSAGES.engineStopped };
        else {
          starting(key);
          result = this.make({ ...plan, values }, solid);
        }
      }
      // Back in at the end: the most recently used.
      this.kept.delete(key);
      this.kept.set(key, result);
      used.add(key);
      if (result.solid) solid = { key, ...result.solid };
      else {
        state.status = "failed";
        state.error = result.error;
      }
    }
    this.forget(used);
    return { states, frames, solid };
  }

  /** The faces and corners of a solid, for looking up what was saved about them. */
  topology(id: number): PartTopology {
    const { faces, vertices } = checked(this.engine.ModelTopology(id));
    return { faces, vertices, distance: (face: number, at: Vec3) => checked(this.engine.ModelFaceDistance(id, face, ...at)).distance };
  }

  /** Runs the feature's script with the engine behind its functions. */
  private make(plan: FeaturePlan & { values: FeatureValues }, before: BuiltPart["solid"]): Kept {
    const made = new Set<number>();
    const keep = (r: { id: number; error?: string }): number => {
      made.add(checked(r).id);
      return r.id;
    };
    let part: number | null = before?.id ?? null;
    let topology: PartTopology | null = null;
    /** References are looked up in the part as it was before this feature. */
    const built = (): PartTopology | null => (topology ??= before && this.topology(before.id));
    const found = <T extends object>(r: T | { error: string }): T => {
      if ("error" in r) throw new ScriptFail(r.error as string);
      return r;
    };
    const reach = (piece: SketchPiece, way: number): number => {
      if (!before) return 0;
      const { from, to } = checked(this.engine.ModelReach(before.id, piece.frame));
      return Math.max(0, way < 0 ? -from : to);
    };
    const join = (a: number | null, b: number): number => (a === null ? b : keep(this.engine.ModelCombine("join", a, b)));
    const extrude = (pieces: SketchPiece[], from: number, to: number): number =>
      pieces.flatMap((p) => extrudeSpecs(p, from, to, plan.id)).map((spec) => keep(this.engine.ModelExtrude(spec))).reduce((a, b) => join(a, b));
    const functions: Record<string, ScriptFunction> = {
      sketches: { params: ["regions"], run: (regions) => (regions as SketchPiece[]).map((p) => [p]) },
      extrude: { params: ["regions", "from", "to"], run: (regions, from, to) => extrude(regions as SketchPiece[], from as number, to as number) },
      reach: { params: ["regions", "way"], run: (regions, way) => reach((regions as SketchPiece[])[0], way as number) },
      distance: { params: ["regions", "corner"], run: (regions, corner) => ontoPlane((regions as SketchPiece[])[0].frame, found(findVertex(built(), corner as VertexRef)).at).height },
      upto: {
        params: ["regions", "way", "stop", "face", "inside"],
        run: (regions, way, stop, ref, inside) => {
          if (!before) throw new ScriptFail(FEATURE_MESSAGES.noPart);
          const face = ref === null ? 0 : found(findFace(built(), ref as FaceRef)).index;
          const b = before.box;
          let body: number | null = null;
          for (const piece of regions as SketchPiece[]) {
            // More than the shape is wide: no number in its curves is further from zero.
            const width = 2 * piece.groups.flat(3).reduce((most, curve) => curve.p.reduce((a, n) => Math.max(a, Math.abs(n)), most), 0);
            // Well past the part, also past a slanted face made larger than it is.
            const far = reach(piece, way as number) + 3 * (Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) + width);
            const [ox, oy, oz, ax, ay, az, nx, ny, nz] = piece.frame;
            const frame = (way as number) < 0 ? [ox, oy, oz, ax, ay, az, -nx, -ny, -nz] : piece.frame;
            const tool = extrude([piece], 0, far * (way as number));
            body = join(body, keep(this.engine.ModelUpTo(tool, before.id, { frame, mode: stop as "next", inside: inside as boolean, face, cap: `${plan.id}/${(way as number) < 0 ? "start" : "end"}` })));
          }
          return body;
        },
      },
      join: { params: ["a", "b"], run: (a, b) => join(a as number | null, b as number) },
      combine: {
        params: ["tool", "result"],
        run: (tool, result) => {
          const operation = ({ add: "join", new: "new", remove: "cut", intersect: "intersect" } as const)[result as string];
          if (!operation) throw new TypeError("there is no such result");
          const changes = operation === "cut" || operation === "intersect";
          if (part === null && changes) throw new ScriptFail(FEATURE_MESSAGES.noPart);
          part = part === null ? (tool as number) : keep(this.engine.ModelCombine(operation, part, tool as number));
        },
      },
    };
    try {
      runScript(featureScript(plan.type!)!, plan.values as Record<string, ScriptValue>, functions);
      if (part === null || part === before?.id) throw new EngineRefusal("nothing to build");
      const about = checked(this.engine.ModelDescribe(part));
      if (!about.valid) throw new EngineRefusal("the result is not a valid solid");
      made.delete(part);
      return { solid: { id: part, box: about.box } };
    } catch (err) {
      if (err instanceof ScriptFail) return { error: err.message };
      if (!(err instanceof EngineRefusal)) throw err;
      return { error: REASONS[err.message] ?? engineRefused(err.message).error };
    } finally {
      for (const id of made) this.engine.ModelRelease(id);
    }
  }

  private forget(used: ReadonlySet<string>): void {
    let spare = [...this.kept.keys()].filter((k) => !used.has(k));
    spare = spare.slice(0, Math.max(0, spare.length - SPARE));
    for (const key of spare) {
      const { solid } = this.kept.get(key)!;
      if (solid) this.engine.ModelRelease(solid.id);
      this.kept.delete(key);
    }
  }
}
